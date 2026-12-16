/**
 * Polling new deliveries (spec #36, ticket #40) through the Worker's `fetch`:
 * `GET /v1/inboxes/:inboxId` (with the current feed cursor),
 * `GET /v1/inboxes/:inboxId/feed`, and the MCP `get_inbox` and
 * `messages_since` tools. Mail is ingested through the real mail handlers.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import * as OpenApi from "effect/http-api/OpenApi";
import { AgentApi } from "../src/agent-api.ts";
import { filtersDigest } from "../src/agent-cursor.ts";
import { inboxStub } from "../src/inbox-do.ts";
import { agent, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";
import { deliverRaw, NOT_FOUND, outward, plainMail, readableInbox, SENDER } from "./agent-mail-helpers.ts";
import { callTool, LANES, mcpFetch, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";

interface FeedPage {
  readonly messages: ReadonlyArray<{ readonly id: string } & Record<string, unknown>>;
  readonly cursor: string;
  readonly has_more: boolean;
  readonly expired_since_cursor: boolean;
}

const get = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));

const feed = (token: string, inboxId: string, query = "") => get(token, `/v1/inboxes/${inboxId}/feed${query}`);

const feedPage = async (response: Response) => {
  expect(response.status).toBe(200);
  return (await response.json()) as FeedPage;
};

const ids = (page: FeedPage) => page.messages.map((message) => message.id);

describe("the delivery feed over HTTP", () => {
  it("starts at the beginning without a cursor and returns summaries oldest first", async () => {
    const { inbox, reader } = await readableInbox();
    const first = await deliverRaw(inbox.address, plainMail(inbox.address, "First", "Body one."));
    const second = await deliverRaw(inbox.address, plainMail(inbox.address, "Second", "Body two."));

    const page = await feedPage(await feed(reader.token, inbox.id));
    expect(ids(page)).toEqual([first, second]);
    expect(page.has_more).toBe(false);
    expect(page.expired_since_cursor).toBe(false);
    expect(page.cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(page.messages[0]).toMatchObject({
      id: first,
      delivery_sequence: 1,
      agent_state: "new",
      version: 0,
      untrusted: { subject: { value: "First", flags: [] } },
    });
    expect(page.messages[0]).not.toHaveProperty("untrusted.text");
  });
});

const inboxDetail = (token: string, inboxId: string) => get(token, `/v1/inboxes/${inboxId}`);

const BAD_CURSOR = { status: 400, type: "application/json", body: '{"_tag":"BadCursor","code":"bad_cursor"}' };

const forged = (json: unknown) => btoa(JSON.stringify(json)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Marks a delivered message's agent state directly, standing in for another agent's act. */
const setAgentState = (inboxId: string, messageId: string, state: string) =>
  runInDurableObject(env.INBOX.getByName(inboxId), (_instance, storage) => {
    storage.storage.sql.exec("UPDATE messages SET agent_state = ?, version = version + 1 WHERE id = ?", state, messageId);
  });

/** Removes delivered messages as retention will: deletes their rows. */
const expire = (inboxId: string, messageIds: ReadonlyArray<string>) =>
  runInDurableObject(env.INBOX.getByName(inboxId), (_instance, storage) => {
    for (const id of messageIds) storage.storage.sql.exec("DELETE FROM messages WHERE id = ?", id);
  });

describe("polling across pages", () => {
  it("continues from the returned cursor, reports has_more, and resumes after new deliveries", async () => {
    const { inbox, reader } = await readableInbox();
    const sent: string[] = [];
    for (const subject of ["One", "Two", "Three"]) sent.push(await deliverRaw(inbox.address, plainMail(inbox.address, subject, "x")));

    const first = await feedPage(await feed(reader.token, inbox.id, "?limit=2"));
    expect(ids(first)).toEqual([sent[0], sent[1]]);
    expect(first.has_more).toBe(true);
    const second = await feedPage(await feed(reader.token, inbox.id, `?limit=2&cursor=${first.cursor}`));
    expect(ids(second)).toEqual([sent[2]]);
    expect(second.has_more).toBe(false);

    // A quiet inbox returns nothing and keeps the position.
    const quiet = await feedPage(await feed(reader.token, inbox.id, `?cursor=${second.cursor}`));
    expect(quiet).toEqual({ messages: [], cursor: second.cursor, has_more: false, expired_since_cursor: false });

    // The cursor never expires: an agent that restarts resumes with the cursor it kept.
    const later = await deliverRaw(inbox.address, plainMail(inbox.address, "Four", "x"));
    expect(ids(await feedPage(await feed(reader.token, inbox.id, `?cursor=${second.cursor}`)))).toEqual([later]);
    expect(ids(await feedPage(await feed(reader.token, inbox.id, `?cursor=${first.cursor}`)))).toEqual([sent[2], later]);
  });

  it("accepts limits from 1 to 100 and refuses others with an empty 400", async () => {
    const { inbox, reader } = await readableInbox();
    for (let i = 0; i < 2; i++) await deliverRaw(inbox.address, plainMail(inbox.address, `M${i}`, "x"));
    expect((await feedPage(await feed(reader.token, inbox.id, "?limit=1"))).messages).toHaveLength(1);
    expect((await feed(reader.token, inbox.id, "?limit=100")).status).toBe(200);
    for (const limit of ["0", "101", "1.5", "x"]) expect((await feed(reader.token, inbox.id, `?limit=${limit}`)).status).toBe(400);
  });
});

describe("starting from now", () => {
  it("returns the inbox with its current feed cursor, which yields only later deliveries", async () => {
    const { inbox, reader } = await readableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "Old", "x"));

    const response = await inboxDetail(reader.token, inbox.id);
    expect(response.status).toBe(200);
    const detail = await response.json() as { inbox: unknown; feed: { cursor: string } };
    expect(detail).toEqual({
      inbox: { id: inbox.id, address: inbox.address, purpose: expect.any(String), status: "active", scopes: ["read"] },
      feed: { cursor: expect.stringMatching(/^[A-Za-z0-9_-]+$/) },
    });
    expect(await feedPage(await feed(reader.token, inbox.id, `?cursor=${detail.feed.cursor}`)))
      .toEqual({ messages: [], cursor: detail.feed.cursor, has_more: false, expired_since_cursor: false });

    const fresh = await deliverRaw(inbox.address, plainMail(inbox.address, "New", "x"));
    expect(ids(await feedPage(await feed(reader.token, inbox.id, `?cursor=${detail.feed.cursor}`)))).toEqual([fresh]);
  });

  it("gives an empty inbox a cursor that yields its first delivery", async () => {
    const { inbox, reader } = await readableInbox();
    const { feed: { cursor } } = await (await inboxDetail(reader.token, inbox.id)).json() as { feed: { cursor: string } };
    const first = await deliverRaw(inbox.address, plainMail(inbox.address, "First", "x"));
    expect(ids(await feedPage(await feed(reader.token, inbox.id, `?cursor=${cursor}`)))).toEqual([first]);
  });
});

describe("what counts as a delivery", () => {
  it("delivers released mail as new mail after the cursor, never quarantined mail", async () => {
    const { org, inbox, reader } = await readableInbox();
    const direct = await deliverRaw(inbox.address, plainMail(inbox.address, "Direct", "x"));
    const held = await deliverRaw(inbox.address, plainMail(inbox.address, "Held", "x", { from: "late@outside.test" }));
    const page = await feedPage(await feed(reader.token, inbox.id));
    expect(ids(page)).toEqual([direct]);

    expect(await org.addAllowlistEntries(inbox.id, ["late@outside.test"])).toEqual({ ok: true });
    const released = await feedPage(await feed(reader.token, inbox.id, `?cursor=${page.cursor}`));
    expect(ids(released)).toEqual([held]);
    expect(released.messages[0]).toMatchObject({ delivery_sequence: 2, agent_state: "new", version: 0 });
  });

  it("keeps mail other agents processed or ignored, with its current state, and agent changes add no delivery", async () => {
    const { inbox, reader } = await readableInbox();
    const { feed: { cursor } } = await (await inboxDetail(reader.token, inbox.id)).json() as { feed: { cursor: string } };
    const done = await deliverRaw(inbox.address, plainMail(inbox.address, "Done", "x"));
    const skipped = await deliverRaw(inbox.address, plainMail(inbox.address, "Skipped", "x"));
    await setAgentState(inbox.id, done, "processed");
    await setAgentState(inbox.id, skipped, "ignored");

    const page = await feedPage(await feed(reader.token, inbox.id, `?cursor=${cursor}`));
    expect(page.messages.map(({ id, agent_state, version }) => ({ id, agent_state, version }))).toEqual([
      { id: done, agent_state: "processed", version: 1 },
      { id: skipped, agent_state: "ignored", version: 1 },
    ]);
    await setAgentState(inbox.id, done, "needs_human");
    expect(await feedPage(await feed(reader.token, inbox.id, `?cursor=${page.cursor}`)))
      .toEqual({ messages: [], cursor: page.cursor, has_more: false, expired_since_cursor: false });
  });

  it("returns every delivery exactly once while ingress, releases and polling interleave", async () => {
    const { org, inbox, reader } = await readableInbox(["read"], [SENDER]);
    const held: Promise<string>[] = [];
    for (let i = 0; i < 4; i++) held.push(deliverRaw(inbox.address, plainMail(inbox.address, `Held ${i}`, "x", { from: `late${i}@outside.test` })));
    const heldIds = await Promise.all(held);

    const seen: string[] = [];
    let cursor: string | undefined;
    const poll = async () => {
      for (;;) {
        const page = await feedPage(await feed(reader.token, inbox.id, `?limit=2${cursor === undefined ? "" : `&cursor=${cursor}`}`));
        seen.push(...ids(page));
        cursor = page.cursor;
        expect(page.expired_since_cursor).toBe(false);
        if (!page.has_more) return;
      }
    };
    const direct: Promise<string>[] = [];
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 3; i++) direct.push(deliverRaw(inbox.address, plainMail(inbox.address, `R${round} M${i}`, "x")));
      if (round === 1) direct.push(org.addAllowlistEntries(inbox.id, ["late0@outside.test", "late1@outside.test"]).then(() => ""));
      if (round === 3) direct.push(org.addAllowlistEntries(inbox.id, ["late2@outside.test", "late3@outside.test"]).then(() => ""));
      await poll();
    }
    const delivered = (await Promise.all(direct)).filter((id) => id !== "");
    await poll();

    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual([...delivered, ...heldIds].sort());
  });
});

describe("retention", () => {
  it("reports expired_since_cursor when retention removed mail after the cursor, then continues", async () => {
    const { inbox, reader } = await readableInbox();
    const sent: string[] = [];
    for (let i = 0; i < 4; i++) sent.push(await deliverRaw(inbox.address, plainMail(inbox.address, `M${i}`, "x")));
    const start = await feedPage(await feed(reader.token, inbox.id, "?limit=1"));
    expect(ids(start)).toEqual([sent[0]]);

    await expire(inbox.id, [sent[0]!, sent[1]!]);
    // Retention below the cursor is no gap for this agent.
    const after = await feedPage(await feed(reader.token, inbox.id, `?limit=1&cursor=${start.cursor}`));
    expect(after).toMatchObject({ has_more: true, expired_since_cursor: true });
    expect(ids(after)).toEqual([sent[2]]);
    expect(await feedPage(await feed(reader.token, inbox.id, `?cursor=${after.cursor}`)))
      .toMatchObject({ messages: [expect.objectContaining({ id: sent[3] })], has_more: false, expired_since_cursor: false });

    // From the beginning the removed mail is a gap too.
    expect(await feedPage(await feed(reader.token, inbox.id))).toMatchObject({ expired_since_cursor: true });
  });

  it("reports a gap with no retained mail after it once, then moves on", async () => {
    const { inbox, reader } = await readableInbox();
    const { feed: { cursor } } = await (await inboxDetail(reader.token, inbox.id)).json() as { feed: { cursor: string } };
    const lost = await deliverRaw(inbox.address, plainMail(inbox.address, "Lost", "x"));
    await expire(inbox.id, [lost]);

    const gap = await feedPage(await feed(reader.token, inbox.id, `?cursor=${cursor}`));
    expect(gap).toMatchObject({ messages: [], has_more: false, expired_since_cursor: true });
    expect(await feedPage(await feed(reader.token, inbox.id, `?cursor=${gap.cursor}`)))
      .toEqual({ messages: [], cursor: gap.cursor, has_more: false, expired_since_cursor: false });
  });

  it("does not report retention of mail the agent already received", async () => {
    const { inbox, reader } = await readableInbox();
    const old = await deliverRaw(inbox.address, plainMail(inbox.address, "Old", "x"));
    const page = await feedPage(await feed(reader.token, inbox.id));
    await expire(inbox.id, [old]);
    expect(await feedPage(await feed(reader.token, inbox.id, `?cursor=${page.cursor}`))).toMatchObject({ expired_since_cursor: false });
  });
});

describe("cursor binding", () => {
  it("refuses malformed cursors and cursors for another inbox or kind with 400 bad_cursor", async () => {
    const { org, inbox, reader } = await readableInbox();
    for (let i = 0; i < 3; i++) await deliverRaw(inbox.address, plainMail(inbox.address, `M${i}`, "x"));
    const other = await newInbox(org);
    ok(await org.setGrant(reader.principalId, other.id, ["read"]));
    const elsewhere = (await feedPage(await feed(reader.token, other.id))).cursor;
    const list = ((await (await get(reader.token, `/v1/inboxes/${inbox.id}/messages?limit=1`)).json()) as { next_cursor: string }).next_cursor;

    const refused = ["not base64!", "AAAA", elsewhere, list,
      forged({ v: 1, i: inbox.id, k: "feed", s: -1, f: filtersDigest({}) }),
      forged({ v: 1, i: inbox.id, k: "feed", s: 1, f: filtersDigest({ state: "new" }) }),
      forged({ v: 2, i: inbox.id, k: "feed", s: 1, f: filtersDigest({}) })];
    for (const cursor of refused) {
      expect({ cursor, ...await outward(await feed(reader.token, inbox.id, `?cursor=${encodeURIComponent(cursor)}`)) })
        .toEqual({ cursor, ...BAD_CURSOR });
    }
    // A feed cursor is no list cursor either.
    const position = (await feedPage(await feed(reader.token, inbox.id, "?limit=1"))).cursor;
    expect(await outward(await get(reader.token, `/v1/inboxes/${inbox.id}/messages?cursor=${position}`))).toEqual(BAD_CURSOR);
    // A forged but well-formed position is accepted: it names nothing the agent could not ask for.
    expect((await feedPage(await feed(reader.token, inbox.id, `?cursor=${forged({ v: 1, i: inbox.id, k: "feed", s: 2, f: filtersDigest({}) })}`)))
      .messages).toHaveLength(1);
  });
});

describe("authorization", () => {
  it("answers the same not_found on both endpoints for no grant, another organization's, an unknown and a deleting inbox", async () => {
    const { org, inbox, reader } = await readableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "Visible", "x"));
    const outsider = await agent(org);
    const elsewhere = await newInbox(org);
    ok(await org.setGrant(outsider.principalId, elsewhere.id, ["read", "act"]));
    const foreign = await newInbox(freshOrganization());

    const answers: Response[] = [];
    for (const call of [feed, inboxDetail]) {
      answers.push(await call(outsider.token, inbox.id), await call(reader.token, foreign.id),
        await call(reader.token, crypto.randomUUID()), await call(reader.token, elsewhere.id));
    }
    await inboxStub(env, inbox.id).markDeleting();
    answers.push(await feed(reader.token, inbox.id), await inboxDetail(reader.token, inbox.id));
    for (const answer of answers) expect(await outward(answer)).toEqual(NOT_FOUND);
  });

  it("keeps a paused inbox pollable", async () => {
    const { org, inbox, reader } = await readableInbox(["read", "act"]);
    const message = await deliverRaw(inbox.address, plainMail(inbox.address, "Before pause", "x"));
    ok(await org.pauseInbox(inbox.id));
    expect(ids(await feedPage(await feed(reader.token, inbox.id)))).toEqual([message]);
    expect(await (await inboxDetail(reader.token, inbox.id)).json()).toMatchObject({ inbox: { status: "paused", scopes: ["read", "act"] } });
  });
});

describe("get_inbox and messages_since over MCP", () => {
  it.each(LANES)("return the same results as HTTP on the %s lane", async (lane) => {
    const { inbox, reader } = await readableInbox();
    for (let i = 0; i < 3; i++) await deliverRaw(inbox.address, plainMail(inbox.address, `M${i}`, "x"));

    expect(await toolResult(await mcpFetch(callTool("get_inbox", { inboxId: inbox.id }, { lane, token: reader.token }))))
      .toEqual(await (await inboxDetail(reader.token, inbox.id)).json());
    const http = await feedPage(await feed(reader.token, inbox.id, "?limit=2"));
    expect(await toolResult(await mcpFetch(callTool("messages_since", { inboxId: inbox.id, limit: 2 }, { lane, token: reader.token }))))
      .toEqual(http);
    expect(await toolResult(await mcpFetch(callTool("messages_since", { inboxId: inbox.id, cursor: http.cursor }, { lane, token: reader.token }))))
      .toEqual(await (await feed(reader.token, inbox.id, `?cursor=${http.cursor}`)).json());
  });

  it.each(LANES)("answer not_found and bad_cursor as tool errors on the %s lane", async (lane) => {
    const { inbox, reader } = await readableInbox();
    const foreign = await newInbox(freshOrganization());
    const error = async (name: string, args: Record<string, unknown>) =>
      (await readRpc(await mcpFetch(callTool(name, args, { lane, token: reader.token })))).result;
    const notFound = { isError: true, content: [{ type: "text", text: '{"error":"not_found"}' }] };
    expect(await error("get_inbox", { inboxId: foreign.id })).toMatchObject(notFound);
    expect(await error("messages_since", { inboxId: foreign.id })).toMatchObject(notFound);
    expect(await error("messages_since", { inboxId: inbox.id, cursor: "AAAA" }))
      .toMatchObject({ isError: true, content: [{ type: "text", text: '{"error":"bad_cursor"}' }] });
  });
});

describe("read accounting", () => {
  it("counts successful inbox detail and feed reads per day, principal and operation on both doors, without body access", async () => {
    const { inbox, reader } = await readableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "One", "x"));
    expect((await inboxDetail(reader.token, inbox.id)).status).toBe(200);
    expect((await feed(reader.token, inbox.id)).status).toBe(200);
    await toolResult(await mcpFetch(callTool("messages_since", { inboxId: inbox.id }, { token: reader.token })));
    await toolResult(await mcpFetch(callTool("get_inbox", { inboxId: inbox.id }, { token: reader.token })));
    // Refused requests are not counted.
    expect((await feed(reader.token, inbox.id, "?cursor=AAAA")).status).toBe(400);

    const persisted = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => ({
      counters: state.storage.sql.exec("SELECT day, principal_id, operation, reads FROM read_counters ORDER BY operation").toArray(),
      access: state.storage.sql.exec("SELECT * FROM message_access").toArray(),
    }));
    const day = new Date().toISOString().slice(0, 10);
    expect(persisted).toEqual({
      counters: [
        { day, principal_id: reader.principalId, operation: "get_inbox", reads: 2 },
        { day, principal_id: reader.principalId, operation: "messages_since", reads: 2 },
      ],
      access: [],
    });
  });
});

describe("published schemas", () => {
  it.each(LANES)("lists get_inbox and messages_since as read-only tools in a fixed order (%s lane)", async (lane) => {
    const { reader } = await readableInbox();
    const { result } = await readRpc(await mcpFetch(rpc("tools/list", {}, { lane, token: reader.token })));
    expect(result.tools.map((tool: { name: string }) => tool.name).slice(0, 5))
      .toEqual(["list_inboxes", "get_inbox", "list_messages", "messages_since", "get_message"]);
    const tool = (name: string) => result.tools.find((candidate: { name: string }) => candidate.name === name);
    for (const name of ["get_inbox", "messages_since"]) {
      expect(tool(name).annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    }
    expect(tool("get_inbox").inputSchema).toMatchObject({ type: "object", required: ["inboxId"] });
    expect(tool("get_inbox").outputSchema).toMatchObject({ type: "object", required: ["inbox", "feed"] });
    expect(tool("messages_since").inputSchema).toMatchObject({
      type: "object",
      required: ["inboxId"],
      properties: { cursor: { type: "string" }, limit: { minimum: 1, maximum: 100 } },
    });
    expect(tool("messages_since").outputSchema)
      .toMatchObject({ type: "object", required: ["messages", "cursor", "has_more", "expired_since_cursor"] });
  });

  it("documents both HTTP endpoints, with the feed's cursor and 400 bad_cursor", () => {
    const spec = OpenApi.fromApi(AgentApi) as unknown as { paths: Record<string, { get: Record<string, any> }> };
    const detail = spec.paths["/v1/inboxes/{inboxId}"]!.get;
    expect(Object.keys(detail["responses"]).sort()).toEqual(["200", "401", "404", "429"]);
    const operation = spec.paths["/v1/inboxes/{inboxId}/feed"]!.get;
    expect(operation["parameters"].map((parameter: { name: string; in: string }) => `${parameter.in}:${parameter.name}`).sort())
      .toEqual(["path:inboxId", "query:cursor", "query:limit", "query:source"]);
    expect(Object.keys(operation["responses"]).sort()).toEqual(["200", "400", "401", "404", "429"]);
    expect(JSON.stringify(operation["responses"]["400"])).toContain("BadCursor");
  });
});
