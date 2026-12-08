/**
 * Reading one delivered message (spec #36, ticket #38) through the Worker's
 * `fetch`: `GET /v1/inboxes/:inboxId/messages/:messageId` and the MCP
 * `get_message` tool. Mail is ingested through the real mail handlers.
 */
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { agent, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";
import { acceptAndConsume, cloudflareAuth } from "./mail-test-helpers.ts";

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
});
