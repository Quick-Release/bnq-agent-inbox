/**
 * Agent deletion of finished messages (ADR 0018, ticket #214) through the
 * Worker's `fetch`: `DELETE /v1/inboxes/:inboxId/messages/:messageId` and the
 * MCP `delete_message` tool. A deleted message is pending deletion: gone from
 * every agent view at once, still counted in the storage quota, not yet erased.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import * as OpenApi from "effect/http-api/OpenApi";
import { describe, expect, it, vi } from "vitest";
import { AgentApi } from "../src/agent-api.ts";
import { contextFor } from "./provisioning-test-helpers.ts";
import {
  actableInbox, deleteHttp, deleteMcp, deleteRequest, labelsHttp, readState, sendWith, setStateHttp, toolErrorOf,
} from "./agent-act-helpers.ts";
import { deliverRaw, mailWithAttachments, readableInbox } from "./agent-mail-helpers.ts";
import { agent, freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { baselineThen, fetchFeedNow, subscribedInbox } from "./feed-test-helpers.ts";
import { RSS_HEADERS, rssFeed } from "./feed-host.ts";
import { onSchema } from "./inbox-schema-helpers.ts";
import { callTool, mcpFetch, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";

const NOT_FOUND = '{"_tag":"NotFound","code":"not_found"}';

const get = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() } }));

const json = async (token: string, path: string) => {
  const response = await get(token, path);
  expect(response.status, path).toBe(200);
  return await response.json() as Record<string, unknown>;
};

const idsOf = (page: Record<string, unknown>) => (page["messages"] as ReadonlyArray<{ id: string }>).map(({ id }) => id);

/** An inbox whose agent may delete, with one delivered message marked `state` (version 1). */
const finishedMessage = async (state = "processed") => {
  const setup = await actableInbox(["read", "act", "delete"]);
  const { token } = setup.actor;
  expect((await setStateHttp({ token, inboxId: setup.inbox.id, messageId: setup.messageId, state })).status).toBe(200);
  return setup;
};

const withDailyActs = (dailyActsPerPrincipal: number) =>
  ({ ...env, AGENT_ACTION_LIMITS: { ...env.AGENT_ACTION_LIMITS, dailyActsPerPrincipal } }) as typeof env;

describe("deleting a finished message over HTTP", () => {
  it.each(["processed", "ignored"])("deletes a %s message at the named version and reports it", async (state) => {
    const { inbox, actor, messageId } = await finishedMessage(state);
    const before = Date.now();

    const response = await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 1 });

    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(body).toEqual({
      id: messageId, agent_state: state, version: 2, deleted_by: actor.principalId, deleted_at: expect.any(String), replayed: false,
    });
    expect(Date.parse(body["deleted_at"] as string)).toBeGreaterThanOrEqual(before - 1000);
    const read = await get(actor.token, `/v1/inboxes/${inbox.id}/messages/${messageId}`);
    expect(read.status).toBe(404);
    expect(await read.text()).toBe(NOT_FOUND);
  });

  it.each(["new", "needs_human"])("refuses a %s message with invalid_state and changes nothing", async (state) => {
    const { inbox, actor, messageId } = await actableInbox(["read", "act", "delete"]);
    const version = state === "new" ? 0 : 1;
    if (state !== "new") expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state })).status).toBe(200);

    const response = await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: version });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ _tag: "InvalidState", code: "invalid_state", agent_state: state, version });
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: state, version });
  });

  it("refuses a stale version with version_mismatch and changes nothing", async () => {
    const { inbox, actor, messageId } = await finishedMessage();

    const response = await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 0 });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "version_mismatch", agent_state: "processed", version: 1 });
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "processed", version: 1 });
  });

  it("requires expected_version and an Idempotency-Key", async () => {
    const { inbox, actor, messageId } = await finishedMessage();

    expect((await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId })).status).toBe(400);
    expect((await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 1, key: null })).status).toBe(400);
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "processed", version: 1 });
  });

  it("refuses a principal without the delete scope with 403 insufficient_scope, and one without read with 404", async () => {
    const { org, inbox, actor, messageId } = await actableInbox(["read", "act"]);
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    const stranger = await agent(org);

    const refused = await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 1 });
    const unknown = await deleteHttp({ token: stranger.token, inboxId: inbox.id, messageId, expectedVersion: 1 });

    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe('{"_tag":"InsufficientScope","code":"insufficient_scope"}');
    expect(unknown.status).toBe(404);
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "processed", version: 1 });
  });

  it("declares the version, the Idempotency-Key and every failure in the published contract", () => {
    const operation = OpenApi.fromApi(AgentApi).paths["/v1/inboxes/{inboxId}/messages/{messageId}"]?.delete;
    expect(operation?.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "idempotency-key", in: "header", required: true }),
      expect.objectContaining({ name: "expected_version", in: "query", required: true }),
    ]));
    expect(Object.keys(operation?.responses ?? {}).sort()).toEqual(["200", "400", "401", "403", "404", "409", "422", "429"]);
  });
});

describe("retries and the daily act budget", () => {
  it("replays the first result under the same key, and treats another key on a deleted message as a free no-op", async () => {
    const { inbox, actor, messageId } = await finishedMessage();
    // One unit for the state change in the setup, one for the deletion: then the budget is spent.
    const small = withDailyActs(2);
    const call = (key: string, expectedVersion = 1) =>
      sendWith(deleteRequest({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion, key }), small);
    const first = await call("first");
    const firstBody = await first.json() as Record<string, unknown>;

    const replay = await call("first");
    const again = await call("second");
    const staleAgain = await call("third", 0);

    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    expect(await replay.json()).toEqual({ ...firstBody, replayed: true });
    for (const response of [again, staleAgain]) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(firstBody);
    }
    // The key stands for that deletion only.
    expect((await sendWith(deleteRequest({ token: actor.token, inboxId: inbox.id, messageId: crypto.randomUUID(), expectedVersion: 1, key: "first" }), small)).status)
      .toBe(404);
  });

  it("spends one unit of the daily act budget and is refused like other acts once it is spent", async () => {
    const { inbox, actor, messageId } = await finishedMessage();
    const small = withDailyActs(1);

    const refused = await sendWith(deleteRequest({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 1 }), small);

    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: "daily_budget_exhausted" });
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "processed", version: 1 });
  });
});

describe("a message pending deletion", () => {
  it("is absent from every read path and every act, for every principal", async () => {
    const { org, inbox, actor } = await actableInbox(["read", "act", "delete"]);
    const kept = await deliverRaw(inbox.address, mailWithAttachments(inbox.address, "Walrus kept", [["kept.pdf", "application/pdf"]]));
    const deleted = await deliverRaw(inbox.address, mailWithAttachments(inbox.address, "Walrus gone", [["gone.pdf", "application/pdf"]]));
    const other = await agent(org);
    ok(await org.setGrant(other.principalId, inbox.id, ["read", "act"]));
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId: deleted, state: "ignored" })).status).toBe(200);
    expect(idsOf(await json(other.token, `/v1/inboxes/${inbox.id}/search?q=walrus&sort=newest`))).toEqual([deleted, kept]);

    expect((await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId: deleted, expectedVersion: 1 })).status).toBe(200);

    for (const token of [actor.token, other.token]) {
      const base = `/v1/inboxes/${inbox.id}`;
      expect(idsOf(await json(token, `${base}/messages`))).not.toContain(deleted);
      expect(idsOf(await json(token, `${base}/messages?changed_since=0`))).toEqual([]);
      expect(idsOf(await json(token, `${base}/messages?state=ignored`))).toEqual([]);
      expect(idsOf(await json(token, `${base}/feed`))).not.toContain(deleted);
      expect(idsOf(await json(token, `${base}/search?q=walrus&sort=newest`))).toEqual([kept]);
      expect(idsOf(await json(token, `${base}/search?q=walrus`))).toEqual([kept]);
      for (const path of [`messages/${deleted}`, `messages/${deleted}/attachments/0`, `messages/${deleted}/decisions`]) {
        const response = await get(token, `${base}/${path}`);
        expect(response.status, path).toBe(404);
        expect(await response.text()).toBe(NOT_FOUND);
      }
      expect(await toolErrorOf(await mcpFetch(callTool("get_attachment_info", { inboxId: inbox.id, messageId: deleted, index: 0 }, { token }))))
        .toEqual({ error: "not_found" });
      const stateAct = await setStateHttp({ token, inboxId: inbox.id, messageId: deleted, state: "new" });
      expect(stateAct.status).toBe(404);
      expect((await labelsHttp({ token, inboxId: inbox.id, messageId: deleted, add: ["x"] })).status).toBe(404);
    }
    expect(await readState(actor.token, inbox.id, kept)).toEqual({ agent_state: "new", version: 0 });
  });

  it("keeps counting toward the storage quota, while the needs_human count leaves it out", async () => {
    const { org, inbox, actor, messageId } = await finishedMessage();
    const before = ok(await org.getInboxStatus(inbox.id));

    expect((await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 1 })).status).toBe(200);

    const after = ok(await org.getInboxStatus(inbox.id));
    expect(after).toEqual(before);
    expect(after).toMatchObject({ delivered: { messages: 1 }, needsHuman: 0 });
  });

  it("is logged once, by ids only", async () => {
    const { inbox, actor, messageId } = await finishedMessage();
    const info = vi.spyOn(console, "info");
    try {
      const key = crypto.randomUUID();
      for (const call of [{ key }, { key }, { key: crypto.randomUUID() }]) {
        expect((await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 1, ...call })).status).toBe(200);
      }

      const events = info.mock.calls.map(([entry]) => entry as Record<string, unknown>)
        .filter((entry) => entry["event"] === "agent_message_deleted" && entry["messageId"] === messageId);
      expect(events).toEqual([{
        event: "agent_message_deleted", inboxId: inbox.id, messageId, principalId: actor.principalId, keyId: actor.keyId,
      }]);
    } finally {
      info.mockRestore();
    }
  });

  it("is in the inbox activity as an act by the deleting principal", async () => {
    const { org, inbox, actor, messageId } = await finishedMessage();
    expect((await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 0 })).status).toBe(409);
    const unfinished = await deliverRaw(inbox.address, mailWithAttachments(inbox.address, "Unread", []));
    expect((await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId: unfinished, expectedVersion: 0 })).status).toBe(409);
    expect((await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 1 })).status).toBe(200);

    const { activity } = ok(await env.PROVISIONING.listInboxActivity(contextFor(org.organizationId), { schemaVersion: 1, inboxId: inbox.id }));
    const deletions = activity.filter((row) => row.operation === "delete_message");
    expect(deletions.map(({ principalId, keyId, messageId: id, outcome, changeSequence, details }) =>
      ({ principalId, keyId, messageId: id, outcome, changeSequence, details }))).toEqual([
      { messageId, outcome: "applied", changeSequence: 2, details: { state: "processed" } },
      { messageId: unfinished, outcome: "invalid_state", changeSequence: null, details: null },
      { messageId, outcome: "version_mismatch", changeSequence: null, details: null },
    ].map((row) => ({ ...row, principalId: actor.principalId, keyId: actor.keyId })));
    const filtered = ok(await env.PROVISIONING.listInboxActivity(contextFor(org.organizationId), {
      schemaVersion: 1, inboxId: inbox.id, outcome: "invalid_state",
    }));
    expect(filtered.activity).toHaveLength(1);
  });
});

describe("delete_message over MCP", () => {
  it("deletes a finished message and refuses an unfinished one with invalid_state", async () => {
    const { inbox, actor, messageId } = await finishedMessage();
    const unfinished = await deliverRaw(inbox.address, mailWithAttachments(inbox.address, "Unread", []));

    const deleted = await toolResult(await deleteMcp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: 1 }));
    const refused = await toolErrorOf(await deleteMcp({ token: actor.token, inboxId: inbox.id, messageId: unfinished, expectedVersion: 0 }));

    expect(deleted).toMatchObject({ id: messageId, agent_state: "processed", version: 2, deleted_by: actor.principalId, replayed: false });
    expect(refused).toEqual({ error: "invalid_state", agent_state: "new", version: 0 });
    expect((await get(actor.token, `/v1/inboxes/${inbox.id}/messages/${messageId}`)).status).toBe(404);
  });

  it("lists delete_message, annotated destructive, only to a principal holding the delete scope", async () => {
    const { org, inbox, actor } = await actableInbox(["read", "act", "delete"]);
    const actOnly = await agent(org);
    ok(await org.setGrant(actOnly.principalId, inbox.id, ["read", "act"]));
    const toolsOf = async (token: string) =>
      (await readRpc(await mcpFetch(rpc("tools/list", {}, { token })))).result.tools as ReadonlyArray<{ name: string; annotations: unknown }>;

    const deleter = (await toolsOf(actor.token)).find((tool) => tool.name === "delete_message");
    const actor2 = await toolsOf(actOnly.token);

    expect(deleter?.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    expect(actor2.map(({ name }) => name)).toContain("set_state");
    expect(actor2.map(({ name }) => name)).not.toContain("delete_message");
    // Called anyway, it answers what HTTP does.
    expect(await toolErrorOf(await mcpFetch(callTool("delete_message", {
      inboxId: inbox.id, messageId: crypto.randomUUID(), expectedVersion: 0, idempotencyKey: crypto.randomUUID(),
    }, { token: actOnly.token })))).toEqual({ error: "insufficient_scope" });
  });
});

describe("feed items", () => {
  it("deletes a feed item, which its subscription does not deliver again", async () => {
    const setup = await subscribedInbox();
    const { org, inbox, reader, subscriptionId } = setup;
    ok(await org.setGrant(reader.principalId, inbox.id, ["read", "act", "delete"]));
    const entry = { guid: "post-9", title: "Walrus weekly", html: "<p>Nine</p>" };
    await baselineThen(setup, RSS_HEADERS["content-type"], rssFeed("Walrus Blog", []), rssFeed("Walrus Blog", [entry]));
    const [item] = idsOf(await json(reader.token, `/v1/inboxes/${inbox.id}/messages`));
    expect((await setStateHttp({ token: reader.token, inboxId: inbox.id, messageId: item!, state: "processed" })).status).toBe(200);

    expect((await deleteHttp({ token: reader.token, inboxId: inbox.id, messageId: item!, expectedVersion: 1 })).status).toBe(200);
    await fetchFeedNow(setup, RSS_HEADERS["content-type"], rssFeed("Walrus Blog", [entry]));

    expect(subscriptionId).toBeTruthy();
    expect(idsOf(await json(reader.token, `/v1/inboxes/${inbox.id}/messages`))).toEqual([]);
    expect(idsOf(await json(reader.token, `/v1/inboxes/${inbox.id}/feed`))).toEqual([]);
  });
});

describe("an inbox created before agent deletion", () => {
  it("supports deletion after it migrates on first use", async () => {
    const before = ["1_init", "2_feed_items", "3_feed_item_details", "4_feed_held_items"];
    const { org, inbox, reader, messageId } = await onSchema(before, async () => {
      const setup = await readableInbox(["read", "act", "delete"]);
      const id = await deliverRaw(setup.inbox.address, mailWithAttachments(setup.inbox.address, "Old", []));
      // An act audited on the old schema; acts themselves run on the current schema only.
      await runInDurableObject(env.INBOX.getByName(setup.inbox.id), (_instance, state) => {
        state.storage.sql.exec(`INSERT INTO act_audit (id, at, principal_id, key_id, operation, message_id, outcome, change_sequence, details)
          VALUES (7, 1, ?, 'k', 'set_state', ?, 'no_op', NULL, '{"from":"new","to":"new"}')`, setup.reader.principalId, id);
      });
      return { ...setup, messageId: id };
    });

    expect((await setStateHttp({ token: reader.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    expect((await deleteHttp({ token: reader.token, inboxId: inbox.id, messageId, expectedVersion: 1 })).status).toBe(200);

    expect(idsOf(await json(reader.token, `/v1/inboxes/${inbox.id}/messages`))).toEqual([]);
    const { activity } = ok(await env.PROVISIONING.listInboxActivity(contextFor(org.organizationId), { schemaVersion: 1, inboxId: inbox.id }));
    expect(activity.map(({ operation, outcome }) => [operation, outcome])).toEqual([
      ["delete_message", "applied"], ["set_state", "applied"], ["set_state", "no_op"],
    ]);
  });
});
