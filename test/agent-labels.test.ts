/**
 * Agent labels on a delivered message (spec #36, ticket #44) through the
 * Worker's `fetch`: `POST /v1/inboxes/:inboxId/messages/:messageId/labels`,
 * the MCP `add_labels` and `remove_labels` tools, labels with provenance on
 * the read paths, and the `label` filter of the message list.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import * as OpenApi from "effect/http-api/OpenApi";
import { describe, expect, it } from "vitest";
import { AgentApi } from "../src/agent-api.ts";
import {
  actableInbox, deliver, labelsHttp, labelsMcp, labelsMcpRequest, labelsRequest, readLabels, readState, sendWith, toolErrorOf,
} from "./agent-act-helpers.ts";
import { agent, freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { callTool, LANES, mcpFetch, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";

const withLimits = (dailyActsPerPrincipal: number) =>
  ({ ...env, AGENT_ACTION_LIMITS: { ...env.AGENT_ACTION_LIMITS, dailyActsPerPrincipal } }) as typeof env;

/** An actable inbox with a second principal that can act on it too. */
const sharedInbox = async () => {
  const setup = await actableInbox();
  const colleague = await agent(setup.org);
  ok(await setup.org.setGrant(colleague.principalId, setup.inbox.id, ["read", "act"]));
  return { ...setup, colleague };
};

describe("adding and removing labels over HTTP", () => {
  it("adds labels with their provenance and advances the version", async () => {
    const { inbox, actor, messageId } = await actableInbox();

    const response = await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, add: ["invoice", "supplier:acme"] });

    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(body).toEqual({
      id: messageId,
      agent_state: "new",
      version: 1,
      labels: [
        { name: "invoice", source: "agent", added_by: actor.principalId, added_at: expect.any(String) },
        { name: "supplier:acme", source: "agent", added_by: actor.principalId, added_at: expect.any(String) },
      ],
      replayed: false,
    });
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 1 });
    expect((await readLabels(actor.token, inbox.id, messageId)).map((label) => label.name)).toEqual(["invoice", "supplier:acme"]);
  });
});

describe("labels from several agents", () => {
  it("keeps labels outside the edit and shows who added each", async () => {
    const { inbox, actor, colleague, messageId } = await sharedInbox();
    const call = { inboxId: inbox.id, messageId };
    expect((await labelsHttp({ ...call, token: actor.token, add: ["invoice", "urgent"] })).status).toBe(200);
    expect((await labelsHttp({ ...call, token: colleague.token, add: ["supplier:acme"], remove: ["urgent"] })).status).toBe(200);

    const labels = await readLabels(actor.token, inbox.id, messageId);

    expect(labels.map(({ name, added_by }) => ({ name, added_by }))).toEqual([
      { name: "invoice", added_by: actor.principalId },
      { name: "supplier:acme", added_by: colleague.principalId },
    ]);
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 2 });
  });

  it("applies independent concurrent edits without losing either", async () => {
    const { inbox, actor, colleague, messageId } = await sharedInbox();
    const call = { inboxId: inbox.id, messageId };
    expect((await labelsHttp({ ...call, token: actor.token, add: ["base"] })).status).toBe(200);

    const responses = await Promise.all([
      labelsHttp({ ...call, token: actor.token, add: ["a1", "a2"] }),
      labelsMcp("add_labels", { ...call, token: colleague.token, labels: ["c1"] }),
      labelsHttp({ ...call, token: colleague.token, add: ["c2"], remove: ["base"] }),
      labelsMcp("add_labels", { ...call, token: actor.token, labels: ["a3"], lane: "legacy" }),
    ]);

    for (const response of responses) expect(response.status).toBe(200);
    expect((await readLabels(actor.token, inbox.id, messageId)).map((label) => label.name)).toEqual(["a1", "a2", "a3", "c1", "c2"]);
    expect((await readState(actor.token, inbox.id, messageId)).version).toBe(5);
  });

  it("keeps the first agent's provenance when another adds the same label", async () => {
    const { inbox, actor, colleague, messageId } = await sharedInbox();
    const call = { inboxId: inbox.id, messageId };
    await labelsHttp({ ...call, token: actor.token, add: ["invoice"] });

    const again = await labelsHttp({ ...call, token: colleague.token, add: ["invoice"] });

    expect(await again.json()).toMatchObject({ version: 1, labels: [{ name: "invoice", added_by: actor.principalId }] });
  });
});

describe("no-ops", () => {
  it("adding present labels or removing absent ones succeeds at the current version without spending the daily budget", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const small = withLimits(1);
    const act = (add: string[], remove: string[] = []) =>
      sendWith(labelsRequest({ token: actor.token, inboxId: inbox.id, messageId, add, remove }), small);
    expect((await act(["invoice"])).status).toBe(200);

    for (const response of [await act(["invoice"]), await act([], ["absent"]), await act(["invoice", "invoice"], ["gone"])]) {
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ version: 1, labels: [{ name: "invoice" }], replayed: false });
    }
    // The budget of one is spent: an effective edit is refused.
    expect((await act(["new-one"])).status).toBe(429);
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 1 });
  });
});

describe("label names and limits", () => {
  it("refuses malformed names and edits with 400, changing nothing", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const names = (n: number, prefix = "l") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    for (const edit of [
      { add: ["Invoice"] },
      { add: ["has space"] },
      { add: ["-leading"] },
      { add: [""] },
      { add: ["x".repeat(65)] },
      { add: ["ünicode"] },
      { add: names(21) },
      { remove: names(21) },
      { add: ["same"], remove: ["same"] },
      {},
      { add: [], remove: [] },
    ]) {
      const response = await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, ...edit });
      expect(response.status, JSON.stringify(edit)).toBe(400);
    }
    expect((await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, add: ["x".repeat(64), "a.b_c:d-9"] })).status).toBe(200);
    expect((await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, add: names(20), remove: names(20, "r") })).status).toBe(200);
  });

  it("refuses an edit that would leave more than 32 labels with 409 label_limit_exceeded, at no cost", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const small = withLimits(3);
    const act = (add: string[], remove: string[] = []) =>
      sendWith(labelsRequest({ token: actor.token, inboxId: inbox.id, messageId, add, remove }), small);
    expect((await act(Array.from({ length: 20 }, (_, i) => `a${i}`))).status).toBe(200);
    expect((await act(Array.from({ length: 12 }, (_, i) => `b${i}`))).status).toBe(200);

    const refused = await act(["one-too-many"]);

    expect(refused.status).toBe(409);
    expect(await refused.text()).toBe('{"_tag":"LabelLimitExceeded","code":"label_limit_exceeded","limit":32}');
    expect((await readLabels(actor.token, inbox.id, messageId))).toHaveLength(32);
    // Swapping one label for another stays within the limit, and the refusal spent nothing.
    expect((await act(["one-too-many"], ["a0"])).status).toBe(200);
  });
});

describe("grants and visibility", () => {
  it("refuses a read-only grant with 403 and no grant, an unknown or another inbox's message with 404", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const readOnly = await actableInbox(["read"]);
    const other = await actableInbox();
    const stranger = await agent(org);

    const forbidden = await labelsHttp({ token: readOnly.actor.token, inboxId: readOnly.inbox.id, messageId: readOnly.messageId, add: ["x"] });
    expect(forbidden.status).toBe(403);
    for (const call of [
      { token: stranger.token, inboxId: inbox.id, messageId },
      { token: actor.token, inboxId: inbox.id, messageId: crypto.randomUUID() },
      { token: actor.token, inboxId: inbox.id, messageId: other.messageId },
    ]) {
      const response = await labelsHttp({ ...call, add: ["x"] });
      expect(response.status).toBe(404);
      expect(await response.text()).toBe('{"_tag":"NotFound","code":"not_found"}');
    }
    expect(await readLabels(other.actor.token, other.inbox.id, other.messageId)).toEqual([]);
  });

  it("deletes labels with their message", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, add: ["invoice"] });

    const remaining = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", messageId);
      return state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM message_labels").one().n;
    });

    expect(remaining).toBe(0);
  });
});

describe("idempotency with set semantics", () => {
  it("replays a retry whatever the order or repeats of its names, and refuses another edit under the key", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, key: "edit-1" };
    const first = await labelsHttp({ ...call, add: ["b", "a"], remove: ["z"] });
    expect(first.status).toBe(200);
    const stored = await first.json() as Record<string, unknown>;

    const retry = await labelsHttp({ ...call, add: ["a", "b", "a"], remove: ["z", "z"] });

    expect(retry.headers.get("idempotency-replayed")).toBe("true");
    expect(await retry.json()).toEqual({ ...stored, replayed: true });
    const reused = await labelsHttp({ ...call, add: ["a"] });
    expect(reused.status).toBe(422);
    expect(await reused.text()).toBe('{"_tag":"IdempotencyKeyReused","code":"idempotency_key_reused"}');
    expect((await readState(actor.token, inbox.id, messageId)).version).toBe(1);
  });

  it("shares keys between HTTP and the MCP tools for the same edit", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId };
    expect((await labelsHttp({ ...call, add: ["invoice", "paid"], key: '"from-http"' })).status).toBe(200);

    const viaMcp = await toolResult(await labelsMcp("add_labels", { ...call, labels: ["paid", "invoice"], key: "from-http" }));
    expect(viaMcp).toMatchObject({ version: 1, replayed: true });
    expect(await toolErrorOf(await labelsMcp("remove_labels", { ...call, labels: ["invoice", "paid"], key: "from-http" })))
      .toEqual({ error: "idempotency_key_reused" });

    await toolResult(await labelsMcp("remove_labels", { ...call, labels: ["paid"], key: "from-mcp" }));
    const viaHttp = await labelsHttp({ ...call, remove: ["paid"], key: "from-mcp" });
    expect(await viaHttp.json()).toMatchObject({ version: 2, labels: [{ name: "invoice" }], replayed: true });
  });

  it("applies simultaneous same-key requests once, across both doors", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, key: "together" };

    const responses = await Promise.all([
      labelsHttp({ ...call, add: ["x"] }),
      labelsHttp({ ...call, add: ["x"] }),
      labelsMcp("add_labels", { ...call, labels: ["x"] }),
    ]);

    const bodies = [await responses[0]!.json(), await responses[1]!.json(), await toolResult(responses[2]!)] as Array<Record<string, unknown>>;
    expect(bodies.filter((body) => body["replayed"] === false)).toHaveLength(1);
    expect((await readState(actor.token, inbox.id, messageId)).version).toBe(1);
  });

  it("refuses a replay once the act grant is gone", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, add: ["x"], key: "then-revoked" };
    expect((await labelsHttp(call)).status).toBe(200);

    ok(await org.setGrant(actor.principalId, inbox.id, ["read"]));
    expect((await labelsHttp(call)).status).toBe(403);
  });
});

describe("the MCP label tools", () => {
  it.each(LANES)("add and remove labels as HTTP does (%s lane)", async (lane) => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, lane };

    const added = await toolResult(await labelsMcp("add_labels", { ...call, labels: ["invoice", "paid"] }));
    const removed = await toolResult(await labelsMcp("remove_labels", { ...call, labels: ["paid"] }));

    expect(added).toMatchObject({ id: messageId, agent_state: "new", version: 1, replayed: false });
    expect(removed).toEqual({
      id: messageId,
      agent_state: "new",
      version: 2,
      labels: [{ name: "invoice", source: "agent", added_by: actor.principalId, added_at: expect.any(String) }],
      replayed: false,
    });
  });

  it("returns fixed tool errors", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId };
    await toolResult(await labelsMcp("add_labels", { ...call, labels: Array.from({ length: 20 }, (_, i) => `a${i}`) }));
    await toolResult(await labelsMcp("add_labels", { ...call, labels: Array.from({ length: 12 }, (_, i) => `b${i}`) }));

    expect(await toolErrorOf(await labelsMcp("add_labels", { ...call, labels: ["more"] }))).toEqual({ error: "label_limit_exceeded", limit: 32 });
    expect(await toolErrorOf(await labelsMcp("remove_labels", { ...call, messageId: crypto.randomUUID(), labels: ["a0"] })))
      .toEqual({ error: "not_found" });
  });

  it("validates label names and counts in the tools' input schema", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    for (const labels of [[], ["Upper"], Array.from({ length: 21 }, (_, i) => `l${i}`)]) {
      const { result, error } = await readRpc(await labelsMcp("add_labels", { token: actor.token, inboxId: inbox.id, messageId, labels }));
      expect(error ?? result?.isError, JSON.stringify(labels)).toBeTruthy();
    }
    expect(await readLabels(actor.token, inbox.id, messageId)).toEqual([]);
  });

  it("are listed after set_state only for a principal with an act grant, with act annotations", async () => {
    const actorInbox = await actableInbox();
    const reader = await actableInbox(["read"]);
    const tools = async (token: string) =>
      ((await readRpc(await mcpFetch(rpc("tools/list", {}, { token })))).result.tools as Array<{ name: string; annotations: unknown }>);

    expect((await tools(reader.actor.token)).map((tool) => tool.name)).not.toContain("add_labels");
    const listed = await tools(actorInbox.actor.token);
    const names = listed.map((tool) => tool.name);
    expect(names.slice(names.indexOf("set_state"), names.indexOf("set_state") + 3)).toEqual(["set_state", "add_labels", "remove_labels"]);
    for (const tool of listed.filter((candidate) => candidate.name.endsWith("_labels"))) {
      expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    }
  });
});

describe("the act audit", () => {
  it("records label edits with what changed, never the key", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId };
    await labelsHttp({ ...call, add: ["b", "a"], remove: ["absent"], key: "audited-key" });
    await labelsHttp({ ...call, add: ["a"] });
    await sendWith(labelsMcpRequest("remove_labels", { ...call, labels: ["b"] }), env);

    const rows = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec("SELECT operation, outcome, change_sequence, details, key_id FROM act_audit ORDER BY id").toArray());

    expect(rows).toEqual([
      { operation: "labels", outcome: "applied", change_sequence: 1, details: '{"labels_added":["a","b"],"labels_removed":[]}', key_id: actor.keyId },
      { operation: "labels", outcome: "no_op", change_sequence: null, details: '{"labels_added":[],"labels_removed":[]}', key_id: actor.keyId },
      { operation: "labels", outcome: "applied", change_sequence: 2, details: '{"labels_added":[],"labels_removed":["b"]}', key_id: actor.keyId },
    ]);
    expect(JSON.stringify(rows)).not.toContain("audited-key");
  });
});

describe("the published HTTP contract", () => {
  it("declares the labels endpoint's header, payload and failures", () => {
    const post = OpenApi.fromApi(AgentApi).paths["/v1/inboxes/{inboxId}/messages/{messageId}/labels"]?.post;
    expect(post?.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: "idempotency-key", in: "header", required: true })]));
    expect(Object.keys(post?.responses ?? {}).sort()).toEqual(["200", "400", "401", "403", "404", "409", "422", "429"]);
  });
});

interface Page {
  readonly messages: ReadonlyArray<{ id: string; labels: ReadonlyArray<{ name: string; added_by: string }> }>;
  readonly next_cursor: string | null;
}

const listMessages = (token: string, inboxId: string, query: string) =>
  exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages${query}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));

describe("the label filter on the message list", () => {
  it("lists only messages carrying the label, newest first, with labels and provenance on each summary", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const second = await deliver(inbox.address, "Second");
    const third = await deliver(inbox.address, "Third");
    const call = { token: actor.token, inboxId: inbox.id };
    await labelsHttp({ ...call, messageId, add: ["invoice"] });
    await labelsHttp({ ...call, messageId: third, add: ["invoice", "paid"] });
    await labelsHttp({ ...call, messageId: second, add: ["paid"] });

    const response = await listMessages(actor.token, inbox.id, "?label=invoice");

    expect(response.status).toBe(200);
    const page = await response.json() as Page;
    expect(page.messages.map((message) => message.id)).toEqual([third, messageId]);
    expect(page.messages[0]!.labels.map(({ name, added_by }) => ({ name, added_by }))).toEqual([
      { name: "invoice", added_by: actor.principalId },
      { name: "paid", added_by: actor.principalId },
    ]);
    expect((await listMessages(actor.token, inbox.id, "?label=Invoice")).status).toBe(400);
  });

  it("pages with a cursor bound to the label", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const ids = [messageId];
    for (let i = 0; i < 4; i++) ids.push(await deliver(inbox.address, `Message ${i}`));
    for (const id of ids.filter((_, i) => i % 2 === 0)) await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId: id, add: ["even"] });

    const first = await (await listMessages(actor.token, inbox.id, "?label=even&limit=2")).json() as Page;
    expect(first.messages.map((message) => message.id)).toEqual([ids[4], ids[2]]);
    const cursor = encodeURIComponent(first.next_cursor!);
    const second = await (await listMessages(actor.token, inbox.id, `?label=even&limit=2&cursor=${cursor}`)).json() as Page;
    expect(second).toMatchObject({ messages: [{ id: ids[0] }], next_cursor: null });

    for (const query of [`?cursor=${cursor}`, `?label=odd&cursor=${cursor}`]) {
      const refused = await listMessages(actor.token, inbox.id, query);
      expect(refused.status, query).toBe(400);
      expect(await refused.text()).toBe('{"_tag":"BadCursor","code":"bad_cursor"}');
    }
  });

  it("filters on MCP too", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    await deliver(inbox.address, "Unlabelled");
    await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, add: ["invoice"] });

    const page = await toolResult(await mcpFetch(callTool("list_messages", { inboxId: inbox.id, label: "invoice" }, { token: actor.token }))) as Page;

    expect(page.messages.map((message) => message.id)).toEqual([messageId]);
  });
});
