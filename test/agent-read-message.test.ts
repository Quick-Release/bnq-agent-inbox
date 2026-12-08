/**
 * Reading one delivered message (spec #36, ticket #38) through the Worker's
 * `fetch`: `GET /v1/inboxes/:inboxId/messages/:messageId` and the MCP
 * `get_message` tool. Mail is ingested through the real mail handlers.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { inboxStub } from "../src/inbox-do.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { agent, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";
import { acceptAndConsume, cloudflareAuth } from "./mail-test-helpers.ts";
import { callTool, LANES, mcpFetch, readRpc, toolResult } from "./mcp-test-helpers.ts";

const SENDER = "sender@outside.test";
const AUTH = cloudflareAuth("mx.cloudflare.net; dkim=pass header.d=outside.test; spf=pass smtp.mailfrom=bounce@outside.test; dmarc=pass header.from=outside.test policy.dmarc=reject");

/** An inbox that delivers mail from `SENDER`, and a principal with the given scopes on it. */
const readableInbox = async (scopes: ReadonlyArray<"read" | "act"> = ["read"]) => {
  const org = freshOrganization();
  const inbox = await newInbox(org);
  expect(await org.addAllowlistEntries(inbox.id, [SENDER])).toEqual({ ok: true });
  const reader = await agent(org);
  ok(await org.setGrant(reader.principalId, inbox.id, scopes));
  return { org, inbox, reader };
};

/** Delivers `raw` to the address through `email()` and `queue()`; returns the message id. */
const deliverRaw = async (address: string, raw: string) => messageIdFromRawKey((await acceptAndConsume(address, raw)).r2Key)!;

/** A plain message from `from` (default `SENDER`), authenticated for outside.test. */
const plainMail = (to: string, subject: string, body: string, from = SENDER) =>
  [AUTH, `From: <${from}>`, `To: <${to}>`, `Subject: ${subject}`, `Message-ID: <${crypto.randomUUID()}@outside.test>`,
    "Content-Type: text/plain; charset=utf-8", "", body, ""].join("\r\n");

/** Status, content type and exact body bytes: what an agent can compare. */
const outward = async (response: Response) => ({
  status: response.status,
  type: response.headers.get("content-type"),
  body: await response.text(),
});

const NOT_FOUND = { status: 404, type: "application/json", body: '{"_tag":"NotFound","code":"not_found"}' };

const getMessage = (token: string, inboxId: string, messageId: string, query = "") =>
  exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages/${messageId}${query}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));

describe("reading one delivered message over HTTP", () => {
  it("returns the allowlisted message with provenance, cleaned headers, the body window and agent state", async () => {
    const { inbox, reader } = await readableInbox();
    const raw = [
      AUTH,
      `From: "Alice Sender" <${SENDER}>`,
      `To: Inbox <${inbox.address}>, other@outside.test`,
      "Cc: copy@outside.test",
      "Reply-To: replies@outside.test",
      "Subject: =?utf-8?q?Quarterly_report?=",
      "Date: Wed, 02 Dec 2026 01:00:00 +0000",
      "Message-ID: <m1@outside.test>",
      "In-Reply-To: <m0@outside.test>",
      "References: <a@outside.test> <m0@outside.test>",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Line one",
      "Line two",
      "",
    ].join("\r\n");
    const id = await deliverRaw(inbox.address, raw);

    const response = await getMessage(reader.token, inbox.id, id);
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(typeof body["delivered_at"]).toBe("string");
    expect(Date.parse(body["delivered_at"] as string)).toBeGreaterThan(Date.now() - 60_000);
    expect(body).toEqual({
      id,
      delivery_sequence: 1,
      delivered_at: body["delivered_at"],
      agent_state: "new",
      version: 0,
      source: "inbound_email",
      trust: "untrusted_sender_content",
      auth: {
        verdict: "dmarc_pass",
        author_address: SENDER,
        author_domain: "outside.test",
        dmarc: { result: "pass", policy: "reject" },
        dkim: [{ result: "pass", domain: "outside.test" }],
        spf: [{ result: "pass", domain: "outside.test" }],
      },
      duplicate_of: null,
      size: new TextEncoder().encode(raw).length,
      unparsed: null,
      headers_truncated: [],
      hidden_nested_message: false,
      untrusted: {
        subject: { value: "Quarterly report", flags: [] },
        from: { name: "Alice Sender", address: SENDER, flags: [] },
        to: [{ name: "Inbox", address: inbox.address, flags: [] }, { name: "", address: "other@outside.test", flags: [] }],
        cc: [{ name: "", address: "copy@outside.test", flags: [] }],
        reply_to: [{ name: "", address: "replies@outside.test", flags: [] }],
        date: { value: "Wed, 02 Dec 2026 01:00:00 +0000", parsed: "2026-12-02T01:00:00.000Z", flags: [] },
        message_id: { value: "<m1@outside.test>", flags: [] },
        in_reply_to: { value: "<m0@outside.test>", flags: [] },
        references: [{ value: "<a@outside.test>", flags: [] }, { value: "<m0@outside.test>", flags: [] }],
        envelope_from: { value: "bounce@outside.test", flags: [] },
        envelope_to: { value: inbox.address, flags: [] },
        list_id: null,
        auto_submitted: null,
        text: {
          value: "Line one\nLine two\n",
          source: "text/plain",
          offset: 0,
          returned_bytes: 18,
          total_bytes: 18,
          truncated: false,
          stored_truncated: false,
          flags: [],
        },
      },
      attachments: [],
    });
  });

  it("answers the same not_found for no grant, unknown, quarantined, deleted and deleting-inbox mail", async () => {
    const { org, inbox, reader } = await readableInbox();
    const delivered = await deliverRaw(inbox.address, plainMail(inbox.address, "Visible", "Hello."));
    const quarantined = await deliverRaw(inbox.address, plainMail(inbox.address, "Held", "Held.", "stranger@outside.test"));
    const retained = await deliverRaw(inbox.address, plainMail(inbox.address, "Retention", "Gone soon."));
    expect((await getMessage(reader.token, inbox.id, delivered)).status).toBe(200);

    // A principal of the same organization without a grant, and one with a grant elsewhere.
    const outsider = await agent(org);
    const elsewhere = await newInbox(org);
    ok(await org.setGrant(outsider.principalId, elsewhere.id, ["read", "act"]));
    // Another organization's inbox, read with this principal's token.
    const foreign = await newInbox(freshOrganization());

    const answers = [
      await getMessage(outsider.token, inbox.id, delivered),
      await getMessage(reader.token, foreign.id, delivered),
      await getMessage(reader.token, crypto.randomUUID(), delivered),
      await getMessage(reader.token, inbox.id, crypto.randomUUID()),
      await getMessage(reader.token, inbox.id, quarantined),
      await getMessage(reader.token, elsewhere.id, delivered),
    ];
    // Retention removes the row (simulated: retention is a later feature).
    await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", retained);
    });
    answers.push(await getMessage(reader.token, inbox.id, retained));
    // The inbox DO is deleting while D1 still shows the inbox and its grant.
    await inboxStub(env, inbox.id).markDeleting();
    answers.push(await getMessage(reader.token, inbox.id, delivered));

    for (const answer of answers) expect(await outward(answer)).toEqual(NOT_FOUND);
  });

  it("keeps a paused inbox readable", async () => {
    const { org, inbox, reader } = await readableInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Before the pause", "Still here."));
    ok(await org.pauseInbox(inbox.id));
    const response = await getMessage(reader.token, inbox.id, id);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id, untrusted: { subject: { value: "Before the pause" } } });
  });

  it("shows released mail as a new delivery: new state, version 0, delivered_at at release", async () => {
    const { org, inbox, reader } = await readableInbox();
    const direct = await deliverRaw(inbox.address, plainMail(inbox.address, "Direct", "First."));
    const held = await deliverRaw(inbox.address, plainMail(inbox.address, "Held", "Second.", "late@outside.test"));
    expect((await getMessage(reader.token, inbox.id, held)).status).toBe(404);

    const beforeRelease = Date.now();
    expect(await org.addAllowlistEntries(inbox.id, ["late@outside.test"])).toEqual({ ok: true });
    const released = await (await getMessage(reader.token, inbox.id, held)).json() as Record<string, unknown>;
    expect(released).toMatchObject({ id: held, delivery_sequence: 2, agent_state: "new", version: 0 });
    expect(Date.parse(released["delivered_at"] as string)).toBeGreaterThanOrEqual(beforeRelease);
    for (const key of ["received_at", "release", "released_at", "quarantine_reason", "r2_key", "dup_key"]) {
      expect(JSON.stringify(released)).not.toContain(key);
    }
    expect(await (await getMessage(reader.token, inbox.id, direct)).json()).toMatchObject({ delivery_sequence: 1 });
  });
});

describe("get_message over MCP", () => {
  it.each(LANES)("returns what HTTP returns, body window included (%s lane)", async (lane) => {
    const { inbox, reader } = await readableInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Same on both doors", "0123456789\nabcdefghij\n"));

    const tool = await toolResult(await mcpFetch(callTool("get_message",
      { inboxId: inbox.id, messageId: id, textOffset: 5, textLimit: 10 }, { lane, token: reader.token })));
    const http = await (await getMessage(reader.token, inbox.id, id, "?text_offset=5&text_limit=10")).json();
    expect(tool).toEqual(http);
    expect(tool.untrusted.text).toMatchObject({ value: "56789\nabcd", offset: 5, returned_bytes: 10, total_bytes: 23, truncated: true });
  });

  it.each(LANES)("answers the same not_found tool error for no grant and an unknown message (%s lane)", async (lane) => {
    const { org, inbox, reader } = await readableInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Private", "Not yours."));
    const outsider = await agent(org);

    const results = [
      await readRpc(await mcpFetch(callTool("get_message", { inboxId: inbox.id, messageId: id }, { lane, token: outsider.token }))),
      await readRpc(await mcpFetch(callTool("get_message", { inboxId: inbox.id, messageId: crypto.randomUUID() }, { lane, token: reader.token }))),
    ];
    expect(results[0]).toEqual(results[1]);
    expect(results[0].result).toMatchObject({ isError: true, content: [{ type: "text", text: '{"error":"not_found"}' }] });
    expect(results[0].result.structuredContent).toBeUndefined();
  });
});
