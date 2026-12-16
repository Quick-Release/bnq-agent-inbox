/**
 * Listing delivered messages (spec #36, ticket #39) through the Worker's
 * `fetch`: `GET /v1/inboxes/:inboxId/messages` and the MCP `list_messages`
 * tool. Mail is ingested through the real mail handlers.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import * as OpenApi from "effect/http-api/OpenApi";
import { AgentApi } from "../src/agent-api.ts";
import { filtersDigest } from "../src/agent-cursor.ts";
import { inboxStub, SUMMARY_PREVIEW_CHARS } from "../src/inbox-do.ts";
import { agent, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";
import { deliverRaw, mailWithAttachments, NOT_FOUND, outward, plainMail, readableInbox, SENDER } from "./agent-mail-helpers.ts";
import { callTool, LANES, mcpFetch, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";
import { labelsHttp } from "./agent-act-helpers.ts";

interface Page {
  readonly messages: ReadonlyArray<{ readonly id: string } & Record<string, unknown>>;
  readonly next_cursor: string | null;
}

const listMessages = (token: string, inboxId: string, query = "") =>
  exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages${query}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));

describe("listing delivered messages over HTTP", () => {
  it("returns body-free summaries with state and version, newest delivery first", async () => {
    const { inbox, reader } = await readableInbox();
    const first = await deliverRaw(inbox.address, plainMail(inbox.address, "First", "Body one."));
    const second = await deliverRaw(inbox.address, [
      plainMail(inbox.address, "Second", "Body two.").replace(`From: <${SENDER}>`, `From: "Alice Sender" <${SENDER}>`),
    ].join(""));

    const response = await listMessages(reader.token, inbox.id);
    expect(response.status).toBe(200);
    const body = await response.json() as { messages: Array<Record<string, unknown>>; next_cursor: unknown };
    expect(body.next_cursor).toBeNull();
    expect(body.messages.map((message) => message["id"])).toEqual([second, first]);
    expect(body.messages[0]).toEqual({
      id: second,
      delivery_sequence: 2,
      delivered_at: body.messages[0]!["delivered_at"],
      agent_state: "new",
      version: 0,
      labels: [],
      source: "inbound_email",
      trust: "untrusted_sender_content",
      auth: {
        verdict: "dmarc_pass",
        author_address: SENDER,
        author_address_flags: [],
        author_domain: "outside.test",
        dmarc: { result: "pass", policy: "reject" },
        dkim: [{ result: "pass", domain: "outside.test" }],
        spf: [{ result: "pass", domain: "outside.test" }],
      },
      duplicate_of: null,
      size: expect.any(Number),
      unparsed: null,
      attachment_count: 0,
      has_risky_attachment: false,
      untrusted: {
        subject: { value: "Second", flags: [] },
        from: { name: "Alice Sender", address: SENDER, flags: [] },
      },
    });
    expect(Date.parse(body.messages[0]!["delivered_at"] as string)).toBeGreaterThan(Date.now() - 60_000);
  });

  it("bounds the subject and sender previews of a huge header, and flags the cut", async () => {
    const { inbox, reader } = await readableInbox(["read"], ["outside.test"]);
    const subject = Array.from({ length: 460 }, () => "a".repeat(900)).join("\r\n ");
    const sender = `"${"n".repeat(5000)}" <${SENDER}>`;
    const raw = plainMail(inbox.address, subject, "x").replace(`From: <${SENDER}>`, `From: ${sender}`);
    await deliverRaw(inbox.address, raw);

    const page = await (await listMessages(reader.token, inbox.id)).json() as {
      messages: Array<{ untrusted: { subject: { value: string; flags: string[] }; from: { name: string; flags: string[] } } }>;
    };

    const { untrusted } = page.messages[0]!;
    expect(untrusted.subject.value).toMatch(/^a{900} a+$/);
    expect(untrusted.subject.value.length).toBeLessThanOrEqual(SUMMARY_PREVIEW_CHARS);
    expect(untrusted.subject.flags).toEqual(["truncated"]);
    expect(untrusted.from.name.length).toBeLessThanOrEqual(SUMMARY_PREVIEW_CHARS);
    expect(untrusted.from.flags).toContain("truncated");
  });

  it("pages by delivery sequence with an opaque cursor; new mail does not shift later pages", async () => {
    const { inbox, reader } = await readableInbox();
    const ids: string[] = [];
    for (const subject of ["One", "Two", "Three"]) ids.push(await deliverRaw(inbox.address, plainMail(inbox.address, subject, "x")));

    const first = await (await listMessages(reader.token, inbox.id, "?limit=2")).json() as Page;
    expect(first.messages.map((message) => message.id)).toEqual([ids[2], ids[1]]);
    expect(first.next_cursor).toEqual(expect.any(String));
    expect(first.next_cursor).toMatch(/^[A-Za-z0-9_-]+$/);

    await deliverRaw(inbox.address, plainMail(inbox.address, "Four", "x"));
    const second = await (await listMessages(reader.token, inbox.id, `?limit=2&cursor=${first.next_cursor}`)).json() as Page;
    expect(second.messages.map((message) => message.id)).toEqual([ids[0]]);
    expect(second.next_cursor).toBeNull();
  });

  it("accepts limits from 1 to 100 and refuses others with an empty 400", async () => {
    const { inbox, reader } = await readableInbox();
    for (let i = 0; i < 2; i++) await deliverRaw(inbox.address, plainMail(inbox.address, `M${i}`, "x"));
    expect(((await (await listMessages(reader.token, inbox.id, "?limit=1")).json()) as Page).messages).toHaveLength(1);
    expect((await listMessages(reader.token, inbox.id, "?limit=100")).status).toBe(200);
    for (const limit of ["0", "101", "1.5", "x"]) {
      const response = await listMessages(reader.token, inbox.id, `?limit=${limit}`);
      expect(response.status).toBe(400);
    }
  });
});

const listedIds = async (response: Response) => {
  expect(response.status).toBe(200);
  return ((await response.json()) as Page).messages.map((message) => message.id);
};

describe("filters", () => {
  it("narrows by authenticated sender address or @domain, case-insensitively", async () => {
    const { inbox, reader } = await readableInbox(["read"], [SENDER, "boss@corp.test", "corp.test"]);
    const outside = await deliverRaw(inbox.address, plainMail(inbox.address, "Outside", "x"));
    const boss = await deliverRaw(inbox.address, plainMail(inbox.address, "Boss", "x", { from: "boss@corp.test" }));
    const colleague = await deliverRaw(inbox.address, plainMail(inbox.address, "Colleague", "x", { from: "pat@corp.test" }));

    expect(await listedIds(await listMessages(reader.token, inbox.id, "?from=Boss@CORP.test"))).toEqual([boss]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, "?from=%40corp.test"))).toEqual([colleague, boss]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, `?from=${SENDER}`))).toEqual([outside]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, "?from=%40nobody.test"))).toEqual([]);
  });

  it("narrows by exact Message-ID, as the message shows it", async () => {
    const { inbox, reader } = await readableInbox();
    const wanted = await deliverRaw(inbox.address, plainMail(inbox.address, "Parent", "x", { messageId: "<parent@outside.test>" }));
    await deliverRaw(inbox.address, plainMail(inbox.address, "Other", "x", { messageId: "<other@outside.test>" }));
    expect(await listedIds(await listMessages(reader.token, inbox.id, `?message_id=${encodeURIComponent("<parent@outside.test>")}`)))
      .toEqual([wanted]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, `?message_id=${encodeURIComponent("<unknown@outside.test>")}`)))
      .toEqual([]);
  });

  it("narrows by a folded Message-ID as the message read shows it", async () => {
    const { inbox, reader } = await readableInbox();
    const wanted = await deliverRaw(inbox.address, plainMail(inbox.address, "Folded", "x", { messageId: "<invoice@outside.test>\r\n (billing)" }));
    const shown = await exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inbox.id}/messages/${wanted}`, {
      headers: { authorization: `Bearer ${reader.token}`, "cf-connecting-ip": freshIp() },
    }));
    const { untrusted } = await shown.json() as { untrusted: { message_id: { value: string } } };

    expect(await listedIds(await listMessages(reader.token, inbox.id, `?message_id=${encodeURIComponent(untrusted.message_id.value)}`)))
      .toEqual([wanted]);
  });

  it("narrows by attachment presence", async () => {
    const { inbox, reader } = await readableInbox();
    const plain = await deliverRaw(inbox.address, plainMail(inbox.address, "Plain", "x"));
    const withFiles = await deliverRaw(inbox.address,
      mailWithAttachments(inbox.address, "Files", [["notes.txt", "text/plain"], ["run.exe", "application/octet-stream"]]));

    expect(await listedIds(await listMessages(reader.token, inbox.id, "?has_attachments=true"))).toEqual([withFiles]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, "?has_attachments=false"))).toEqual([plain]);
    const [summary] = ((await (await listMessages(reader.token, inbox.id, "?has_attachments=true")).json()) as Page).messages;
    expect(summary).toMatchObject({ attachment_count: 2, has_risky_attachment: true });
  });

  it("narrows by delivery time, both bounds exclusive", async () => {
    const { inbox, reader } = await readableInbox();
    const early = await deliverRaw(inbox.address, plainMail(inbox.address, "Early", "x"));
    const late = await deliverRaw(inbox.address, plainMail(inbox.address, "Late", "x"));
    const all = ((await (await listMessages(reader.token, inbox.id)).json()) as Page).messages;
    const at = (id: string) => all.find((message) => message.id === id)!["delivered_at"] as string;
    const q = (name: string, iso: string) => `?${name}=${encodeURIComponent(iso)}`;
    const shift = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

    expect(await listedIds(await listMessages(reader.token, inbox.id, q("delivered_after", shift(at(early), -1))))).toEqual([late, early]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, q("delivered_before", shift(at(late), 1))))).toEqual([late, early]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, q("delivered_after", at(late))))).toEqual([]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, q("delivered_before", at(early))))).toEqual([]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, `${q("delivered_after", shift(at(early), -1))}&delivered_before=${
      encodeURIComponent(shift(at(early), 1))}`))).toEqual([early]);
    // An offset is accepted.
    expect(await listedIds(await listMessages(reader.token, inbox.id, q("delivered_after", "2000-01-01T00:00:00+01:00"))))
      .toEqual([late, early]);
    expect((await listMessages(reader.token, inbox.id, "?delivered_after=yesterday")).status).toBe(400);
  });

  it("narrows by agent state, combined with other filters", async () => {
    const { inbox, reader } = await readableInbox();
    const message = await deliverRaw(inbox.address, plainMail(inbox.address, "Fresh", "x"));
    expect(await listedIds(await listMessages(reader.token, inbox.id, "?state=new"))).toEqual([message]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, "?state=needs_human"))).toEqual([]);
    expect(await listedIds(await listMessages(reader.token, inbox.id, `?state=new&from=${SENDER}&has_attachments=false`))).toEqual([message]);
    expect((await listMessages(reader.token, inbox.id, "?state=archived")).status).toBe(400);
  });

  it("keeps filters across pages", async () => {
    const { inbox, reader } = await readableInbox(["read"], [SENDER, "corp.test"]);
    const corp: string[] = [];
    for (let i = 0; i < 3; i++) {
      corp.push(await deliverRaw(inbox.address, plainMail(inbox.address, `Corp ${i}`, "x", { from: "pat@corp.test" })));
      await deliverRaw(inbox.address, plainMail(inbox.address, `Outside ${i}`, "x"));
    }
    const first = await (await listMessages(reader.token, inbox.id, "?from=%40corp.test&limit=2")).json() as Page;
    expect(first.messages.map((message) => message.id)).toEqual([corp[2], corp[1]]);
    const second = await (await listMessages(reader.token, inbox.id, `?from=%40corp.test&limit=2&cursor=${first.next_cursor}`))
      .json() as Page;
    expect(second).toEqual({ messages: [expect.objectContaining({ id: corp[0] })], next_cursor: null });
  });

  it("accepts back the cursor it issued for every filter at its longest", async () => {
    const domain = [63, 63, 63, 60].map((n) => "d".repeat(n)).join(".");
    const from = `p@${domain}`;
    const messageId = `<${"m".repeat(974)}@mail.test>`;
    const label = "l".repeat(64);
    const { inbox, reader } = await readableInbox(["read", "act"], [domain]);
    for (const subject of ["First copy", "Second copy"]) {
      const id = await deliverRaw(inbox.address, plainMail(inbox.address, subject, "x", { from, messageId }));
      expect((await labelsHttp({ token: reader.token, inboxId: inbox.id, messageId: id, add: [label] })).status).toBe(200);
    }
    const query = "?" + new URLSearchParams({
      from, message_id: messageId, label, changed_since: "0", limit: "1", state: "new", has_attachments: "false",
      delivered_after: "2020-01-01T00:00:00Z", delivered_before: "2100-01-01T00:00:00Z",
    }).toString();

    const first = await (await listMessages(reader.token, inbox.id, query)).json() as Page;

    expect(first.next_cursor).not.toBeNull();
    expect((await listMessages(reader.token, inbox.id, `${query}&cursor=${first.next_cursor}`)).status).toBe(200);
  });

  it("checks a cursor and counts the read even when the sender filter can match no author", async () => {
    const { inbox, reader } = await readableInbox();
    expect(await listedIds(await listMessages(reader.token, inbox.id, "?from=not%20an%20address"))).toEqual([]);
    expect(await outward(await listMessages(reader.token, inbox.id, "?from=not%20an%20address&cursor=AAAA"))).toEqual(BAD_CURSOR);

    const counters = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec("SELECT operation, reads FROM read_counters").toArray());
    expect(counters).toEqual([{ operation: "list_messages", reads: 1 }]);
  });
});

const BAD_CURSOR = { status: 400, type: "application/json", body: '{"_tag":"BadCursor","code":"bad_cursor"}' };

const forged = (json: unknown) => btoa(JSON.stringify(json)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("cursor rejection", () => {
  it("refuses malformed cursors and cursors for another inbox, kind or filters with 400 bad_cursor", async () => {
    const { org, inbox, reader } = await readableInbox();
    for (let i = 0; i < 3; i++) await deliverRaw(inbox.address, plainMail(inbox.address, `M${i}`, "x"));
    const other = await newInbox(org);
    ok(await org.setGrant(reader.principalId, other.id, ["read"]));
    for (let i = 0; i < 2; i++) await deliverRaw(other.address, plainMail(other.address, `O${i}`, "x"));

    const page = async (inboxId: string, query: string) => (await (await listMessages(reader.token, inboxId, query)).json()) as Page;
    const plain = (await page(inbox.id, "?limit=1")).next_cursor!;
    const filtered = (await page(inbox.id, "?limit=1&state=new")).next_cursor!;
    const elsewhere = (await page(other.id, "?limit=1")).next_cursor!;
    // A valid cursor works with the same query.
    expect((await listMessages(reader.token, inbox.id, `?cursor=${plain}`)).status).toBe(200);
    expect((await listMessages(reader.token, inbox.id, `?state=new&cursor=${filtered}`)).status).toBe(200);

    const refused = [
      "not base64!",
      "AAAA",
      forged({ v: 1, i: inbox.id, k: "list", s: "2", f: filtersDigest({}) }),
      forged({ v: 2, i: inbox.id, k: "list", s: 2, f: filtersDigest({}) }),
      forged({ v: 1, i: inbox.id, k: "feed", s: 2, f: filtersDigest({}) }),
      forged({ v: 1, i: inbox.id, k: "list", s: -1, f: filtersDigest({}) }),
      forged([1, 2]),
      elsewhere,
    ].map((cursor) => `?cursor=${encodeURIComponent(cursor)}`);
    // Page 2 of a different query.
    refused.push(`?state=processed&cursor=${filtered}`, `?cursor=${filtered}`, `?state=new&cursor=${plain}`);

    for (const query of refused) expect({ query, ...await outward(await listMessages(reader.token, inbox.id, query)) })
      .toEqual({ query, ...BAD_CURSOR });
  });

  it("accepts a forged but well-formed cursor: it names only a position", async () => {
    const { inbox, reader } = await readableInbox();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await deliverRaw(inbox.address, plainMail(inbox.address, `M${i}`, "x")));
    const cursor = forged({ v: 1, i: inbox.id, k: "list", s: 2, f: filtersDigest({}) });
    expect(await listedIds(await listMessages(reader.token, inbox.id, `?cursor=${cursor}`))).toEqual([ids[0]]);
  });
});

describe("authorization and visibility", () => {
  it("answers the same not_found for no grant, another organization's inbox, an unknown and a deleting inbox", async () => {
    const { org, inbox, reader } = await readableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "Visible", "x"));
    const outsider = await agent(org);
    const elsewhere = await newInbox(org);
    ok(await org.setGrant(outsider.principalId, elsewhere.id, ["read", "act"]));
    const foreign = await newInbox(freshOrganization());

    const answers = [
      await listMessages(outsider.token, inbox.id),
      await listMessages(reader.token, foreign.id),
      await listMessages(reader.token, crypto.randomUUID()),
      await listMessages(reader.token, elsewhere.id),
    ];
    await inboxStub(env, inbox.id).markDeleting();
    answers.push(await listMessages(reader.token, inbox.id));
    for (const answer of answers) expect(await outward(answer)).toEqual(NOT_FOUND);
  });

  it("leaves out quarantined mail, lists released mail as its newest delivery, and keeps a paused inbox listable", async () => {
    const { org, inbox, reader } = await readableInbox();
    const direct = await deliverRaw(inbox.address, plainMail(inbox.address, "Direct", "x"));
    const held = await deliverRaw(inbox.address, plainMail(inbox.address, "Held", "x", { from: "late@outside.test" }));
    const after = await deliverRaw(inbox.address, plainMail(inbox.address, "After", "x"));
    expect(await listedIds(await listMessages(reader.token, inbox.id))).toEqual([after, direct]);

    expect(await org.addAllowlistEntries(inbox.id, ["late@outside.test"])).toEqual({ ok: true });
    ok(await org.pauseInbox(inbox.id));
    expect(await listedIds(await listMessages(reader.token, inbox.id))).toEqual([held, after, direct]);
  });
});

describe("list_messages over MCP", () => {
  it.each(LANES)("returns the same page as HTTP on the %s lane, with filters and cursor in camelCase", async (lane) => {
    const { inbox, reader } = await readableInbox(["read"], [SENDER, "corp.test"]);
    for (let i = 0; i < 3; i++) await deliverRaw(inbox.address, plainMail(inbox.address, `Corp ${i}`, "x", { from: "pat@corp.test" }));
    await deliverRaw(inbox.address, plainMail(inbox.address, "Outside", "x"));

    const http = await (await listMessages(reader.token, inbox.id, "?from=%40corp.test&has_attachments=false&limit=2")).json() as Page;
    const first = await toolResult(await mcpFetch(callTool("list_messages",
      { inboxId: inbox.id, from: "@corp.test", hasAttachments: false, limit: 2 }, { lane, token: reader.token })));
    expect(first).toEqual(http);
    const second = await toolResult(await mcpFetch(callTool("list_messages",
      { inboxId: inbox.id, from: "@corp.test", hasAttachments: false, limit: 2, cursor: http.next_cursor }, { lane, token: reader.token })));
    expect(second).toEqual(await (await listMessages(reader.token, inbox.id,
      `?from=%40corp.test&has_attachments=false&limit=2&cursor=${http.next_cursor}`)).json());
  });

  it.each(LANES)("answers not_found and bad_cursor as tool errors on the %s lane", async (lane) => {
    const { inbox, reader } = await readableInbox();
    const foreign = await newInbox(freshOrganization());
    const error = async (args: Record<string, unknown>) => {
      const { result } = await readRpc(await mcpFetch(callTool("list_messages", args, { lane, token: reader.token })));
      return result;
    };
    expect(await error({ inboxId: foreign.id })).toMatchObject({ isError: true, content: [{ type: "text", text: '{"error":"not_found"}' }] });
    expect(await error({ inboxId: inbox.id, cursor: "AAAA" }))
      .toMatchObject({ isError: true, content: [{ type: "text", text: '{"error":"bad_cursor"}' }] });
  });
});

describe("read accounting", () => {
  it("counts each successful list once per day, principal and operation on both doors, without body access", async () => {
    const { inbox, reader } = await readableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "One", "x"));
    expect((await listMessages(reader.token, inbox.id)).status).toBe(200);
    expect((await listMessages(reader.token, inbox.id, "?state=processed")).status).toBe(200);
    await toolResult(await mcpFetch(callTool("list_messages", { inboxId: inbox.id }, { token: reader.token })));
    // Refused requests are not counted.
    expect((await listMessages(reader.token, inbox.id, "?cursor=AAAA")).status).toBe(400);

    const persisted = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => ({
      counters: state.storage.sql.exec("SELECT day, principal_id, operation, reads FROM read_counters").toArray(),
      access: state.storage.sql.exec("SELECT * FROM message_access").toArray(),
    }));
    expect(persisted).toEqual({
      counters: [{ day: new Date().toISOString().slice(0, 10), principal_id: reader.principalId, operation: "list_messages", reads: 3 }],
      access: [],
    });
  });
});

describe("published schemas", () => {
  it.each(LANES)("lists list_messages as a read-only tool whose input carries the filters and bounds (%s lane)", async (lane) => {
    const { reader } = await readableInbox();
    const { result } = await readRpc(await mcpFetch(rpc("tools/list", {}, { lane, token: reader.token })));
    expect(result.tools.map((tool: { name: string }) => tool.name).filter((name: string) => ["list_inboxes", "list_messages", "get_message"].includes(name))).toEqual(["list_inboxes", "list_messages", "get_message"]);
    const tool = result.tools.find((candidate: { name: string }) => candidate.name === "list_messages");
    expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(tool.inputSchema).toMatchObject({
      type: "object",
      required: ["inboxId"],
      properties: {
        limit: { minimum: 1, maximum: 100 },
        state: { enum: ["new", "processed", "ignored", "needs_human"] },
        hasAttachments: { type: "boolean" },
        cursor: { type: "string" },
        from: { type: "string" },
        messageId: { type: "string" },
        deliveredAfter: { type: "string" },
        deliveredBefore: { type: "string" },
      },
    });
    expect(tool.outputSchema).toMatchObject({ type: "object", required: ["messages", "next_cursor"] });
  });

  it("documents the HTTP endpoint with its filters, cursor and 400 bad_cursor", () => {
    const spec = OpenApi.fromApi(AgentApi) as unknown as { paths: Record<string, { get: Record<string, any> }> };
    const operation = spec.paths["/v1/inboxes/{inboxId}/messages"]!.get;
    expect(operation["parameters"].map((parameter: { name: string; in: string }) => `${parameter.in}:${parameter.name}`).sort())
      .toEqual(["path:inboxId", "query:changed_since", "query:cursor", "query:delivered_after", "query:delivered_before", "query:from",
        "query:has_attachments", "query:label", "query:limit", "query:message_id", "query:source", "query:state"]);
    expect(Object.keys(operation["responses"]).sort()).toEqual(["200", "400", "401", "404", "429"]);
    expect(JSON.stringify(operation["responses"]["400"])).toContain("BadCursor");
  });
});
