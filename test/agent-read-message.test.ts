/**
 * Reading one delivered message (spec #36, ticket #38) through the Worker's
 * `fetch`: `GET /v1/inboxes/:inboxId/messages/:messageId` and the MCP
 * `get_message` tool. Mail is ingested through the real mail handlers.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import * as OpenApi from "effect/http-api/OpenApi";
import { AgentApi } from "../src/agent-api.ts";
import { inboxStub } from "../src/inbox-do.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { agent, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";
import { acceptAndConsume, cloudflareAuth } from "./mail-test-helpers.ts";
import { callTool, LANES, mcpFetch, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";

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

const base64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/.{76}/g, "$&\r\n");
};

const encodedWord = (text: string) => `=?utf-8?b?${base64(text).replace(/\r\n/g, "")}?=`;

/** A multipart message: a base64 text/plain body (exact bytes) and the given extra parts. */
const multipartMail = (to: string, headers: ReadonlyArray<string>, body: string, parts: ReadonlyArray<string> = []) =>
  [AUTH, ...headers, `To: <${to}>`, `Message-ID: <${crypto.randomUUID()}@outside.test>`,
    'Content-Type: multipart/mixed; boundary="b"', "",
    "--b", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", base64(body),
    ...parts, "--b--", ""].join("\r\n");

const attachmentPart = (filename: string, type: string, content: string) =>
  ["--b", `Content-Type: ${type}`, `Content-Disposition: attachment; filename="${encodedWord(filename)}"`,
    "Content-Transfer-Encoding: base64", "", base64(content)].join("\r\n");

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
      labels: [],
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

describe("clean-up on read", () => {
  it("keeps line breaks and joiners in the body, strips controls, bidi and invisible characters, and flags each", async () => {
    const { inbox, reader } = await readableInbox();
    const family = "👨\u200d👩\u200d👧";
    const persian = "می\u200cخواهم";
    const body = `one\rtwo\vthree\fpage\r\nfour \u202Egnp.exe ig\u200Bnore\u{e0041} ${family} ${persian} Cafe\u0301\tend\u0000\u001b[0m`;
    const id = await deliverRaw(inbox.address, multipartMail(inbox.address, [
      `From: "ceo@bank.example" <${SENDER}>`,
      `Subject: ${encodedWord("Pay \u202Eexe.pdf\u200B now")}`,
    ], body, [attachmentPart("../../invoice\u202Etxt.exe", "application/octet-stream", "MZ")]));

    const message = await (await getMessage(reader.token, inbox.id, id)).json() as {
      untrusted: Record<string, unknown> & { text: Record<string, unknown> };
      attachments: unknown[];
    };
    expect(message.untrusted.text).toMatchObject({
      value: `one\ntwo\nthree\npage\nfour gnp.exe ignore ${family} ${persian} Caf\u00e9\tend[0m`,
      source: "text/plain",
      flags: ["line_breaks_normalised", "controls_stripped", "bidi_stripped", "invisible_stripped"],
    });
    expect(message.untrusted["subject"]).toEqual({ value: "Pay exe.pdf now", flags: ["bidi_stripped", "invisible_stripped"] });
    expect(message.untrusted["from"]).toEqual({ name: "ceo@bank.example", address: SENDER, flags: ["at_sign"] });
    expect(message.attachments).toEqual([{
      index: 0,
      size: 2,
      sha256: "9b8db510ef42b8ed54a3712636fda55a4f8cfcd5493e20b74ab00cd4f3979f2d",
      risky: true,
      scan_state: "not_scanned",
      nested_message_hidden: false,
      untrusted: {
        filename: { value: "invoicetxt.exe", flags: ["bidi_stripped", "path_stripped"] },
        declared_type: { value: "application/octet-stream", flags: [] },
      },
    }]);
  });
});

describe("the body window", () => {
  it("cuts at UTF-8 boundaries, reports offsets and pages through the rest", async () => {
    const { inbox, reader } = await readableInbox();
    // 1 + 2 × 50 000 bytes: the 64 KiB default ends inside an "é", so the window stops one byte short.
    const text = "a" + "é".repeat(50_000);
    const id = await deliverRaw(inbox.address, multipartMail(inbox.address, [`From: <${SENDER}>`], text));
    const window = async (query = "") =>
      ((await (await getMessage(reader.token, inbox.id, id, query)).json()) as { untrusted: { text: Record<string, unknown> } }).untrusted.text;

    const first = await window();
    expect(first).toMatchObject({ offset: 0, returned_bytes: 65_535, total_bytes: 100_001, truncated: true, stored_truncated: false });
    expect(first["value"]).toBe(text.slice(0, 1 + 32_767));
    const rest = await window("?text_offset=65535");
    expect(rest).toMatchObject({ offset: 65_535, returned_bytes: 34_466, total_bytes: 100_001, truncated: false });
    expect(`${first["value"]}${rest["value"]}`).toBe(text);

    // An offset inside a code point moves to the next one; one past the end gives an empty window.
    expect(await window("?text_offset=2&text_limit=4")).toMatchObject({ value: "éé", offset: 3, returned_bytes: 4, truncated: true });
    expect(await window("?text_offset=200000")).toMatchObject({ value: "", offset: 100_001, returned_bytes: 0, truncated: false });
  });

  it("refuses an out-of-range window with an empty 400", async () => {
    const { inbox, reader } = await readableInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Window", "Body."));
    for (const query of ["?text_limit=0", "?text_limit=3", `?text_limit=${1024 * 1024 + 1}`, "?text_offset=-1", "?text_offset=1.5", "?text_limit=lots"]) {
      // Effect's schema refusal: an empty body, so no caller text comes back.
      expect(await outward(await getMessage(reader.token, inbox.id, id, query)), query).toEqual({ status: 400, type: null, body: "" });
    }
    expect((await getMessage(reader.token, inbox.id, id, `?text_limit=${1024 * 1024}`)).status).toBe(200);
  });

  it("flags text that ingestion stored cut at 1 MiB, and text derived from HTML", async () => {
    const { inbox, reader } = await readableInbox();
    const long = await deliverRaw(inbox.address, multipartMail(inbox.address, [`From: <${SENDER}>`], "x".repeat(1024 * 1024 + 10)));
    const html = await deliverRaw(inbox.address, plainMail(inbox.address, "HTML", "<p>Ol&aacute;</p>").replace("text/plain", "text/html"));

    expect(((await (await getMessage(reader.token, inbox.id, long, `?text_limit=${1024 * 1024}`)).json()) as { untrusted: { text: unknown } }).untrusted.text)
      .toMatchObject({ returned_bytes: 1024 * 1024, total_bytes: 1024 * 1024, truncated: false, stored_truncated: true });
    expect(((await (await getMessage(reader.token, inbox.id, html)).json()) as { untrusted: { text: unknown } }).untrusted.text)
      .toMatchObject({ value: "\nOlá\n", source: "html_derived" });
  });
});

describe("unparsed mail and attachments", () => {
  it("shows an unparsed message's metadata and authentication with no text or attachments", async () => {
    const { inbox, reader } = await readableInbox();
    const parts = "--b\r\nContent-Type: text/plain\r\n\r\nrawbodysentinel\r\n".repeat(501) + "--b--";
    const raw = plainMail(inbox.address, "Too many parts", parts).replace("Content-Type: text/plain; charset=utf-8", 'Content-Type: multipart/mixed; boundary="b"');
    const id = await deliverRaw(inbox.address, raw);

    const message = await (await getMessage(reader.token, inbox.id, id)).json();
    expect(message).toMatchObject({
      id,
      unparsed: { code: "EMAXPARTCOUNT" },
      auth: { verdict: "dmarc_pass", author_address: SENDER },
      untrusted: { subject: { value: "Too many parts" }, text: null },
      attachments: [],
      hidden_nested_message: false,
    });
    expect(JSON.stringify(message)).not.toContain("rawbodysentinel");
  });

  it("carries the nested-message limit flag and lists attachment metadata with risk labels", async () => {
    const { inbox, reader } = await readableInbox();
    let nested = "Subject: innermost\r\nContent-Type: text/plain\r\n\r\nnestedsentinel\r\n";
    for (let i = 0; i < 5; i++) nested = `Subject: level ${i}\r\nContent-Type: message/rfc822\r\n\r\n${nested}`;
    const id = await deliverRaw(inbox.address, multipartMail(inbox.address, [`From: <${SENDER}>`], "See attached.", [
      attachmentPart("report.pdf", "application/pdf", "%PDF"),
      ["--b", "Content-Type: message/rfc822", "", nested].join("\r\n"),
    ]));

    const message = await (await getMessage(reader.token, inbox.id, id)).json() as {
      hidden_nested_message: boolean;
      attachments: Array<Record<string, unknown>>;
      untrusted: { text: { value: string } };
    };
    expect(message.hidden_nested_message).toBe(true);
    expect(message.untrusted.text.value).not.toContain("nestedsentinel");
    expect(message.attachments[0]).toMatchObject({
      index: 0, size: 4, risky: false, nested_message_hidden: false,
      untrusted: { filename: { value: "report.pdf", flags: [] }, declared_type: { value: "application/pdf", flags: [] } },
    });
    expect(message.attachments.some((attachment) => attachment["nested_message_hidden"] === true)).toBe(true);
    for (const attachment of message.attachments) expect(Object.keys(attachment).sort()).toEqual(
      ["index", "nested_message_hidden", "risky", "scan_state", "sha256", "size", "untrusted"],
    );
  });
});

describe("read accounting", () => {
  type Counter = { readonly day: string; readonly principal_id: string; readonly operation: string; readonly reads: number };
  type Access = { readonly message_id: string; readonly principal_id: string; readonly kind: string; readonly first_at: number; readonly last_at: number };

  /** A narrow persistence check: there is no public reader of the accounting yet. */
  const accounting = (inboxId: string) =>
    runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) => ({
      counters: state.storage.sql.exec<Counter>("SELECT day, principal_id, operation, reads FROM read_counters ORDER BY principal_id").toArray(),
      access: state.storage.sql.exec<Access>(
        "SELECT message_id, principal_id, kind, first_at, last_at FROM message_access ORDER BY message_id, principal_id",
      ).toArray(),
    }));

  it("counts successful reads per day, principal and operation on both doors, and records first and last body access", async () => {
    const { org, inbox, reader } = await readableInbox();
    const other = await agent(org);
    ok(await org.setGrant(other.principalId, inbox.id, ["read"]));
    const first = await deliverRaw(inbox.address, plainMail(inbox.address, "One", "First body."));
    const second = await deliverRaw(inbox.address, plainMail(inbox.address, "Two", "Second body."));
    const today = new Date().toISOString().slice(0, 10);

    const before = Date.now();
    expect((await getMessage(reader.token, inbox.id, first)).status).toBe(200);
    const afterFirst = await accounting(inbox.id);
    expect((await getMessage(reader.token, inbox.id, first, "?text_offset=3")).status).toBe(200);
    await toolResult(await mcpFetch(callTool("get_message", { inboxId: inbox.id, messageId: second }, { token: reader.token })));
    expect((await getMessage(other.token, inbox.id, first)).status).toBe(200);
    // Failed reads are not counted.
    expect((await getMessage(reader.token, inbox.id, crypto.randomUUID())).status).toBe(404);

    const { counters, access } = await accounting(inbox.id);
    expect(counters).toEqual([
      { day: today, principal_id: reader.principalId, operation: "get_message", reads: 3 },
      { day: today, principal_id: other.principalId, operation: "get_message", reads: 1 },
    ].sort((a, b) => a.principal_id.localeCompare(b.principal_id)));
    const firstAccess = afterFirst.access.find((row) => row.message_id === first && row.principal_id === reader.principalId)!;
    expect(firstAccess.first_at).toBeGreaterThanOrEqual(before);
    expect(access.map(({ message_id, principal_id, kind }) => ({ message_id, principal_id, kind })).sort((a, b) =>
      `${a.message_id}${a.principal_id}`.localeCompare(`${b.message_id}${b.principal_id}`))).toEqual([
      { message_id: first, principal_id: reader.principalId, kind: "body" },
      { message_id: first, principal_id: other.principalId, kind: "body" },
      { message_id: second, principal_id: reader.principalId, kind: "body" },
    ].sort((a, b) => `${a.message_id}${a.principal_id}`.localeCompare(`${b.message_id}${b.principal_id}`)));
    const repeated = access.find((row) => row.message_id === first && row.principal_id === reader.principalId)!;
    expect(repeated.first_at).toBe(firstAccess.first_at);
    expect(repeated.last_at).toBeGreaterThanOrEqual(firstAccess.last_at);
  });

  it("drops a message's access records with the message, keeping the daily counters", async () => {
    const { inbox, reader } = await readableInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Retained", "Body."));
    expect((await getMessage(reader.token, inbox.id, id)).status).toBe(200);
    expect((await accounting(inbox.id)).access).toHaveLength(1);

    await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", id);
    });
    expect(await accounting(inbox.id)).toMatchObject({ access: [], counters: [{ principal_id: reader.principalId, reads: 1 }] });
  });
});

describe("published schemas", () => {
  it.each(LANES)("lists get_message as a read-only tool whose schemas carry the window bounds (%s lane)", async (lane) => {
    const { inbox, reader } = await readableInbox();
    const { result } = await readRpc(await mcpFetch(rpc("tools/list", {}, { lane, token: reader.token })));
    const tool = result.tools.find((candidate: { name: string }) => candidate.name === "get_message");
    expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(tool.inputSchema).toMatchObject({
      type: "object",
      required: ["inboxId", "messageId"],
      properties: { textLimit: { minimum: 4, maximum: 1024 * 1024 }, textOffset: { minimum: 0 } },
    });
    expect(tool.outputSchema).toMatchObject({ type: "object", required: expect.arrayContaining(["agent_state", "version", "untrusted"]) });

    const refused = await readRpc(await mcpFetch(callTool("get_message",
      { inboxId: inbox.id, messageId: crypto.randomUUID(), textLimit: 0 }, { lane, token: reader.token })));
    expect(refused.result?.structuredContent).toBeUndefined();
    expect(JSON.stringify(refused)).not.toContain("not_found");
  });

  it("documents the HTTP endpoint with its path parameters, window query and 404", () => {
    const spec = OpenApi.fromApi(AgentApi) as unknown as { paths: Record<string, { get: Record<string, any> }> };
    const operation = spec.paths["/v1/inboxes/{inboxId}/messages/{messageId}"]!.get;
    expect(operation["parameters"].map((parameter: { name: string; in: string }) => `${parameter.in}:${parameter.name}`).sort())
      .toEqual(["path:inboxId", "path:messageId", "query:text_limit", "query:text_offset"]);
    expect(Object.keys(operation["responses"]).sort()).toEqual(["200", "401", "404", "429"]);
  });
});
