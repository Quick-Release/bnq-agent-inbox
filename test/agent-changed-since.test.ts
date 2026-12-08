/**
 * Catching up on agent changes (spec #36, ticket #46): `changed_since` on
 * `GET /v1/inboxes/:inboxId/messages` and the MCP `list_messages` tool,
 * through the Worker's `fetch`. Changes are made through the real act path.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { agent, freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { actableInbox, deliver, setStateHttp, setStateMcp } from "./agent-act-helpers.ts";
import { deliverRaw, NOT_FOUND, outward, plainMail } from "./agent-mail-helpers.ts";
import { callTool, LANES, mcpFetch, readRpc, toolResult } from "./mcp-test-helpers.ts";

const BAD_CURSOR = { status: 400, type: "application/json", body: '{"_tag":"BadCursor","code":"bad_cursor"}' };

interface Summary {
  readonly id: string;
  readonly agent_state: string;
  readonly version: number;
}

interface Page {
  readonly messages: ReadonlyArray<Summary>;
  readonly next_cursor: string | null;
}

const list = (token: string, inboxId: string, query: string) =>
  exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages${query}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));

const page = async (token: string, inboxId: string, query: string) => {
  const response = await list(token, inboxId, query);
  expect(response.status).toBe(200);
  return await response.json() as Page;
};

/** Sets `state` over HTTP and returns the resulting version. */
const setState = async (token: string, inboxId: string, messageId: string, state: string) => {
  const response = await setStateHttp({ token, inboxId, messageId, state });
  expect(response.status).toBe(200);
  return (await response.json() as { version: number }).version;
};

describe("listing messages changed since a version over HTTP", () => {
  it("returns only changed messages, in version order, with their current state", async () => {
    const { inbox, actor, messageId: first } = await actableInbox();
    const second = await deliver(inbox.address, "Second");
    await deliver(inbox.address, "Untouched");

    const v1 = await setState(actor.token, inbox.id, second, "processed");
    const v2 = await setState(actor.token, inbox.id, first, "needs_human");
    expect(v2).toBeGreaterThan(v1);

    const all = await page(actor.token, inbox.id, "?changed_since=0");
    expect(all.messages.map(({ id, agent_state, version }) => ({ id, agent_state, version }))).toEqual([
      { id: second, agent_state: "processed", version: v1 },
      { id: first, agent_state: "needs_human", version: v2 },
    ]);
    expect(all.next_cursor).toBeNull();

    const later = await page(actor.token, inbox.id, `?changed_since=${v1}`);
    expect(later.messages.map(({ id }) => id)).toEqual([first]);
  });

  it("pages by version: an edit between pages moves a message to its latest version once, never twice on a page", async () => {
    const { inbox, actor, messageId: a } = await actableInbox();
    const b = await deliver(inbox.address, "B");
    const c = await deliver(inbox.address, "C");
    const va = await setState(actor.token, inbox.id, a, "processed");
    const vb = await setState(actor.token, inbox.id, b, "processed");
    await setState(actor.token, inbox.id, c, "processed");

    const first = await page(actor.token, inbox.id, "?changed_since=0&limit=2");
    expect(first.messages.map(({ id, version }) => ({ id, version }))).toEqual([{ id: a, version: va }, { id: b, version: vb }]);
    expect(first.next_cursor).toEqual(expect.any(String));

    // Interleaved writes: `a` (already seen) and `c` (not yet) change again; both coalesce to one latest entry.
    const va2 = await setState(actor.token, inbox.id, a, "needs_human");
    const vc2 = await setState(actor.token, inbox.id, c, "ignored");
    await deliver(inbox.address, "New mail is not a change");

    const second = await page(actor.token, inbox.id, `?changed_since=0&limit=2&cursor=${first.next_cursor}`);
    expect(second.messages.map(({ id, agent_state, version }) => ({ id, agent_state, version }))).toEqual([
      { id: a, agent_state: "needs_human", version: va2 },
      { id: c, agent_state: "ignored", version: vc2 },
    ]);
    expect(second.next_cursor).toBeNull();
    // Several edits since 0 coalesce: each message once, at its latest version.
    const all = await page(actor.token, inbox.id, "?changed_since=0");
    expect(all.messages.map(({ id, version }) => ({ id, version }))).toEqual([
      { id: b, version: vb }, { id: a, version: va2 }, { id: c, version: vc2 },
    ]);
  });

  it("leaves out redundant writes, new deliveries and releases: none of them is an agent change", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const version = await setState(actor.token, inbox.id, messageId, "processed");
    expect(await setState(actor.token, inbox.id, messageId, "processed")).toBe(version);
    await deliver(inbox.address, "Fresh");
    await deliverRaw(inbox.address, plainMail(inbox.address, "Held", "x", { from: "late@outside.test" }));
    expect(await org.addAllowlistEntries(inbox.id, ["late@outside.test"])).toEqual({ ok: true });
    expect((await page(actor.token, inbox.id, "?limit=100")).messages).toHaveLength(3);

    expect((await page(actor.token, inbox.id, `?changed_since=${version}`)).messages).toEqual([]);
    expect((await page(actor.token, inbox.id, "?changed_since=0")).messages.map(({ id }) => id)).toEqual([messageId]);
  });

  it("creates no event for retention: a removed message stops appearing and its neighbours still page", async () => {
    const { inbox, actor, messageId: a } = await actableInbox();
    const b = await deliver(inbox.address, "B");
    const c = await deliver(inbox.address, "C");
    for (const id of [a, b, c]) await setState(actor.token, inbox.id, id, "processed");
    const first = await page(actor.token, inbox.id, "?changed_since=0&limit=1");
    await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", b);
    });
    const rest = await page(actor.token, inbox.id, `?changed_since=0&limit=1&cursor=${first.next_cursor}`);
    expect(rest.messages.map(({ id }) => id)).toEqual([c]);
    expect(rest.next_cursor).toBeNull();
  });

  it("applies the other list filters to changed messages", async () => {
    const { inbox, actor, messageId: a } = await actableInbox();
    const b = await deliver(inbox.address, "B");
    await setState(actor.token, inbox.id, a, "processed");
    await setState(actor.token, inbox.id, b, "needs_human");
    const filtered = await page(actor.token, inbox.id, "?changed_since=0&state=needs_human");
    expect(filtered.messages.map(({ id }) => id)).toEqual([b]);
  });

  it("ties the change cursor to its inbox and query, distinct from delivery cursors", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    await deliver(inbox.address, "B");
    await deliver(inbox.address, "C");
    await setState(actor.token, inbox.id, messageId, "processed");
    await setState(actor.token, inbox.id, await deliver(inbox.address, "D"), "processed");
    const changes = (await page(actor.token, inbox.id, "?changed_since=0&limit=1")).next_cursor!;
    const delivery = (await page(actor.token, inbox.id, "?limit=1")).next_cursor!;
    expect(changes).toEqual(expect.any(String));

    expect(await outward(await list(actor.token, inbox.id, `?limit=1&cursor=${changes}`))).toEqual(BAD_CURSOR);
    expect(await outward(await list(actor.token, inbox.id, `?changed_since=0&limit=1&cursor=${delivery}`))).toEqual(BAD_CURSOR);
    expect(await outward(await list(actor.token, inbox.id, `?changed_since=1&limit=1&cursor=${changes}`))).toEqual(BAD_CURSOR);
    expect(await outward(await list(actor.token, inbox.id, `?changed_since=0&state=new&limit=1&cursor=${changes}`)))
      .toEqual(BAD_CURSOR);

    const other = await actableInbox();
    expect(await outward(await list(other.actor.token, other.inbox.id, `?changed_since=0&limit=1&cursor=${changes}`)))
      .toEqual(BAD_CURSOR);
  });

  it("refuses an invalid version", async () => {
    const { inbox, actor } = await actableInbox();
    for (const value of ["-1", "1.5", "x"]) expect((await list(actor.token, inbox.id, `?changed_since=${value}`)).status).toBe(400);
  });

  it("shows changes only to principals with a read grant on the inbox", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    await setState(actor.token, inbox.id, messageId, "processed");
    const other = await actableInbox();
    await setState(other.actor.token, other.inbox.id, other.messageId, "processed");
    expect(await outward(await list(other.actor.token, inbox.id, "?changed_since=0"))).toEqual(NOT_FOUND);

    const reader = await agent(org);
    ok(await org.setGrant(reader.principalId, inbox.id, ["read"]));
    expect((await page(reader.token, inbox.id, "?changed_since=0")).messages.map(({ id }) => id)).toEqual([messageId]);
    expect((await page(other.actor.token, other.inbox.id, "?changed_since=0")).messages.map(({ id }) => id))
      .toEqual([other.messageId]);
    ok(await org.removeGrant(reader.principalId, inbox.id));
    expect(await outward(await list(reader.token, inbox.id, "?changed_since=0"))).toEqual(NOT_FOUND);
  });
});

describe("changed_since over MCP", () => {
  it.each(LANES)("returns the same pages as HTTP on the %s lane, with changes made on either door", async (lane) => {
    const { inbox, actor, messageId: a } = await actableInbox();
    const b = await deliver(inbox.address, "B");
    expect((await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId: b, state: "processed", lane })).status).toBe(200);
    await setState(actor.token, inbox.id, a, "ignored");

    const http = await page(actor.token, inbox.id, "?changed_since=0&limit=1");
    const first = await toolResult(await mcpFetch(callTool("list_messages",
      { inboxId: inbox.id, changedSince: 0, limit: 1 }, { lane, token: actor.token })));
    expect(first).toEqual(http);
    expect(http.messages.map(({ id }) => id)).toEqual([b]);
    const second = await toolResult(await mcpFetch(callTool("list_messages",
      { inboxId: inbox.id, changedSince: 0, limit: 1, cursor: http.next_cursor }, { lane, token: actor.token })));
    expect(second).toEqual(await page(actor.token, inbox.id, `?changed_since=0&limit=1&cursor=${http.next_cursor}`));
    expect((second as Page).messages.map(({ id }) => id)).toEqual([a]);

    const { result } = await readRpc(await mcpFetch(callTool("list_messages",
      { inboxId: inbox.id, changedSince: -1 }, { lane, token: actor.token })));
    expect(result.isError).toBe(true);
  });
});

describe("read accounting for changed_since", () => {
  it("counts each successful catch-up as a list_messages read on both doors", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    await setState(actor.token, inbox.id, messageId, "processed");
    await page(actor.token, inbox.id, "?changed_since=0");
    await toolResult(await mcpFetch(callTool("list_messages", { inboxId: inbox.id, changedSince: 0 }, { token: actor.token })));
    expect((await list(actor.token, inbox.id, "?changed_since=0&cursor=AAAA")).status).toBe(400);

    const counters = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec("SELECT operation, reads FROM read_counters WHERE principal_id = ? ORDER BY operation", actor.principalId)
        .toArray());
    expect(counters).toEqual(expect.arrayContaining([{ operation: "list_messages", reads: 2 }]));
  });

  it("reads changed messages through the version index", async () => {
    const { inbox } = await actableInbox();
    const plan = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec(
        "EXPLAIN QUERY PLAN SELECT id FROM messages m WHERE m.state = 'delivered' AND m.version > 0 AND m.version > 3 ORDER BY m.version ASC LIMIT 5",
      ).toArray().map((row) => String(row["detail"])).join("\n"));
    expect(plan).toContain("messages_delivered_changed");
  });
});
