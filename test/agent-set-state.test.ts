/**
 * Changing a delivered message's shared state (spec #36, ticket #43) through
 * the Worker's `fetch`: `POST /v1/inboxes/:inboxId/messages/:messageId/state`
 * and the MCP `set_state` tool, with idempotency keys, version preconditions,
 * the exact daily act budget and the act audit.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import * as OpenApi from "effect/http-api/OpenApi";
import { AgentApi } from "../src/agent-api.ts";
import { inboxStub } from "../src/inbox-do.ts";
import { describe, expect, it, vi } from "vitest";
import {
  actableInbox, deliver, readState, SENDER, sendWith, setStateHttp, setStateMcp, setStateMcpRequest, type StateCall,
  decisionRequest, labelsRequest, stateRequest, toolErrorOf,
} from "./agent-act-helpers.ts";
import { LANES, mcpFetch, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";
import { agent, newInbox, ok } from "./agent-test-helpers.ts";

describe("setting a message's state over HTTP", () => {
  it("changes the state, advances the version and shows both on the read path", async () => {
    const { inbox, actor, messageId } = await actableInbox();

    const response = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: messageId, agent_state: "processed", version: 1, replayed: false });
    expect(response.headers.get("idempotency-replayed")).toBeNull();
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "processed", version: 1 });
  });
});

describe("grants and visibility", () => {
  it("refuses a read-only grant with 403 insufficient_scope", async () => {
    const { inbox, actor, messageId } = await actableInbox(["read"]);

    const response = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" });

    expect(response.status).toBe(403);
    expect(await response.text()).toBe('{"_tag":"InsufficientScope","code":"insufficient_scope"}');
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 0 });
  });

  it("answers no grant, an unknown message and another inbox's message alike: 404", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const other = await actableInbox();
    const stranger = await agent(org);
    const NOT_FOUND = '{"_tag":"NotFound","code":"not_found"}';

    for (const call of [
      { token: stranger.token, inboxId: inbox.id, messageId },
      { token: actor.token, inboxId: inbox.id, messageId: crypto.randomUUID() },
      { token: actor.token, inboxId: inbox.id, messageId: other.messageId },
      { token: actor.token, inboxId: other.inbox.id, messageId: other.messageId },
    ]) {
      const response = await setStateHttp({ ...call, state: "processed" });
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(NOT_FOUND);
    }
    expect(await readState(other.actor.token, other.inbox.id, other.messageId)).toEqual({ agent_state: "new", version: 0 });
  });

  it("acts on a paused inbox", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    ok(await org.pauseInbox(inbox.id));

    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "ignored" })).status).toBe(200);
  });
});

describe("version preconditions and no-ops", () => {
  it("allows every transition among the four states, each advancing the inbox-wide sequence", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const second = await deliver(inbox.address, "Second");
    const states = ["processed", "ignored", "needs_human", "new", "ignored", "processed", "needs_human", "processed", "new", "needs_human", "ignored", "new"];
    let version = 0;
    for (const state of states) {
      const response = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state, expectedVersion: version });
      expect(response.status, state).toBe(200);
      version = ((await response.json()) as { version: number }).version;
    }
    expect(version).toBe(states.length);

    // The sequence is the inbox's, not the message's.
    const other = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId: second, state: "processed", expectedVersion: 0 });
    expect(await other.json()).toMatchObject({ version: states.length + 1 });
  });

  it("refuses a stale expected_version with 409 and the current state and version", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "needs_human" })).status).toBe(200);

    const stale = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed", expectedVersion: 0, key: "stale" });

    expect(stale.status).toBe(409);
    expect(await stale.text()).toBe('{"_tag":"VersionMismatch","code":"version_mismatch","agent_state":"needs_human","version":1}');
    // After re-reading, the corrected request goes through.
    const retry = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed", expectedVersion: 1 });
    expect(retry.status).toBe(200);
  });

  it("lets a failed request's key be used again", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "needs_human" })).status).toBe(200);
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed", expectedVersion: 1, key: "after-failure" };
    expect((await setStateHttp({ ...call, expectedVersion: 0 })).status).toBe(409);

    expect((await setStateHttp(call)).status).toBe(200);
  });

  it("answers a valid no-op at the current version without advancing the sequence", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);

    const noOp = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed", expectedVersion: 1 });

    expect(noOp.status).toBe(200);
    expect(await noOp.json()).toEqual({ id: messageId, agent_state: "processed", version: 1, replayed: false });
    const next = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "ignored" });
    expect(await next.json()).toMatchObject({ version: 2 });
  });

  it("starts a new message at state new, version 0", async () => {
    const { inbox, actor } = await actableInbox();
    const fresh = await deliver(inbox.address, "Fresh");
    expect(await readState(actor.token, inbox.id, fresh)).toEqual({ agent_state: "new", version: 0 });
    const noOp = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId: fresh, state: "new", expectedVersion: 0 });
    expect(await noOp.json()).toMatchObject({ agent_state: "new", version: 0 });
  });
});

describe("idempotency keys", () => {
  it("replays a retried success once, without applying it again", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "retry-1" };
    expect((await setStateHttp(call)).status).toBe(200);
    // Another agent's change in between must not be undone by the retry.
    expect((await setStateHttp({ ...call, state: "needs_human", key: "other" })).status).toBe(200);

    const retry = await setStateHttp(call);

    expect(retry.status).toBe(200);
    expect(retry.headers.get("idempotency-replayed")).toBe("true");
    expect(await retry.json()).toEqual({ id: messageId, agent_state: "processed", version: 1, replayed: true });
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "needs_human", version: 2 });
  });

  it("refuses the same key for a different request with 422", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "k" };
    expect((await setStateHttp(call)).status).toBe(200);

    for (const different of [{ ...call, state: "ignored" }, { ...call, expectedVersion: 1 }]) {
      const response = await setStateHttp(different);
      expect(response.status).toBe(422);
      expect(await response.text()).toBe('{"_tag":"IdempotencyKeyReused","code":"idempotency_key_reused"}');
    }
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "processed", version: 1 });
  });

  it("treats a bare key and its quoted Structured Field string as the same key", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "ignored" };
    expect((await setStateHttp({ ...call, key: 'a"b\\c' })).status).toBe(200);

    const quoted = await setStateHttp({ ...call, key: '"a\\"b\\\\c"' });

    expect(quoted.status).toBe(200);
    expect(quoted.headers.get("idempotency-replayed")).toBe("true");
  });

  it("refuses a missing or malformed key with 400 and changes nothing", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed" };
    expect((await setStateHttp({ ...call, key: null })).status).toBe(400);
    for (const key of ["x".repeat(256), "has space", '"unterminated', '"bad\\escape\\n"', '""', "tab\tinside"]) {
      const response = await setStateHttp({ ...call, key });
      expect(response.status, key).toBe(400);
      expect(await response.text()).toBe('{"_tag":"InvalidIdempotencyKey","code":"invalid_idempotency_key"}');
    }
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 0 });
  });
});

describe("the order of an act's checks", () => {
  it("answers 404 to a principal without a grant whatever Idempotency-Key it sends, on every act endpoint", async () => {
    const { inbox, messageId, org } = await actableInbox();
    const stranger = await agent(org);
    const call = { token: stranger.token, inboxId: inbox.id, messageId };
    for (const key of ["has space", '"unterminated', "fine-key"]) {
      for (const request of [
        stateRequest({ ...call, state: "processed", key }),
        labelsRequest({ ...call, add: ["x"], key }),
        decisionRequest({ ...call, body: { summary: "s" }, key }),
      ]) {
        const response = await exports.default.fetch(request);
        expect({ key, url: request.url, status: response.status, body: await response.text() })
          .toEqual({ key, url: request.url, status: 404, body: '{"_tag":"NotFound","code":"not_found"}' });
      }
    }
  });

  it("answers 403 to a read-only principal whatever Idempotency-Key it sends, on every act endpoint", async () => {
    const { inbox, actor, messageId } = await actableInbox(["read"]);
    const call = { token: actor.token, inboxId: inbox.id, messageId };
    for (const key of ["has space", '"unterminated', "fine-key"]) {
      for (const request of [
        stateRequest({ ...call, state: "processed", key }),
        labelsRequest({ ...call, add: ["x"], key }),
        decisionRequest({ ...call, body: { summary: "s" }, key }),
      ]) {
        const response = await exports.default.fetch(request);
        expect({ key, url: request.url, status: response.status, body: await response.text() })
          .toEqual({ key, url: request.url, status: 403, body: '{"_tag":"InsufficientScope","code":"insufficient_scope"}' });
      }
    }
  });
});

const withLimits = (dailyActsPerPrincipal: number, overrides: Partial<typeof env> = {}) =>
  ({ ...env, AGENT_ACTION_LIMITS: { ...env.AGENT_ACTION_LIMITS, dailyActsPerPrincipal }, ...overrides }) as typeof env;

describe("the exact daily act budget", () => {
  it.each([
    ["second boundary", "2026-12-11T12:00:00.999Z", 43_200],
    ["UTC midnight", "2026-12-11T23:59:59.999Z", 1],
  ] as const)("refuses an applied act over the budget until UTC midnight (%s)", async (_, at, retryAfterSeconds) => {
    const requestedAt = Date.parse(at);
    vi.setSystemTime(requestedAt);
    try {
      const { inbox, actor, messageId } = await actableInbox();
      const small = withLimits(2);
      const act = (state: string, key?: string) =>
        sendWith(stateRequest({ token: actor.token, inboxId: inbox.id, messageId, state, ...(key === undefined ? {} : { key }) }), small);
      expect((await act("processed", "first")).status).toBe(200);
      expect((await act("ignored")).status).toBe(200);

      const refused = await act("needs_human");
      // Simulate observing the response after a second or UTC-day boundary.
      vi.setSystemTime(requestedAt + 1);

      expect(refused.status).toBe(429);
      const body = await refused.json() as Record<string, unknown>;
      expect(body).toMatchObject({ _tag: "DailyBudgetExhausted", code: "daily_budget_exhausted", retry_after_seconds: retryAfterSeconds });
      expect(refused.headers.get("retry-after")).toBe(String(body["retry_after_seconds"]));
      // Replays and no-ops spend nothing, so they still succeed.
      expect((await act("processed", "first")).headers.get("idempotency-replayed")).toBe("true");
      expect((await act("ignored")).status).toBe(200);
      expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "ignored", version: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not charge failed requests", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const small = withLimits(1);
    const act = (call: Partial<StateCall>) =>
      sendWith(stateRequest({ token: actor.token, inboxId: inbox.id, messageId, state: "processed", ...call }), small);
    expect((await act({ expectedVersion: 7 })).status).toBe(409);
    expect((await act({ messageId: crypto.randomUUID() })).status).toBe(404);

    expect((await act({})).status).toBe(200);
  });

  it("is per principal and per inbox", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const second = await newInbox(org);
    expect(await org.addAllowlistEntries(second.id, [SENDER])).toEqual({ ok: true });
    const secondMessage = await deliver(second.address);
    ok(await org.setGrant(actor.principalId, second.id, ["read", "act"]));
    const colleague = await agent(org);
    ok(await org.setGrant(colleague.principalId, inbox.id, ["read", "act"]));
    const small = withLimits(1);
    const act = (token: string, inboxId: string, id: string, state: string) =>
      sendWith(stateRequest({ token, inboxId, messageId: id, state }), small);
    expect((await act(actor.token, inbox.id, messageId, "processed")).status).toBe(200);
    expect((await act(actor.token, inbox.id, messageId, "ignored")).status).toBe(429);

    expect((await act(colleague.token, inbox.id, messageId, "ignored")).status).toBe(200);
    expect((await act(actor.token, second.id, secondMessage, "ignored")).status).toBe(200);
  });

  it("is shared by the principal's credentials", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const rotated = ok(await org.issueCredential(actor.principalId)).token;
    const small = withLimits(1);
    expect((await sendWith(stateRequest({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" }), small)).status).toBe(200);

    expect((await sendWith(stateRequest({ token: rotated, inboxId: inbox.id, messageId, state: "ignored" }), small)).status).toBe(429);
  });

  it("starts again at UTC midnight", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const small = withLimits(1);
    const act = (state: string) => sendWith(stateRequest({ token: actor.token, inboxId: inbox.id, messageId, state }), small);
    const midnight = Date.now() - (Date.now() % 86_400_000) + 86_400_000;
    vi.setSystemTime(midnight - 10_000);
    try {
      expect((await act("processed")).status).toBe(200);
      const refused = await act("ignored");
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ retry_after_seconds: 10 });

      vi.setSystemTime(midnight);
      expect((await act("ignored")).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the act burst binding", () => {
  it("charges every act request, replays and no-ops too, and answers 429 rate_limited when spent", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const keys: string[] = [];
    let allow = true;
    const limiter: RateLimit = { limit: async ({ key }) => (keys.push(key), { success: allow }) };
    const counted = withLimits(2_000, { AGENT_ACT_LIMIT: limiter });
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "burst" };
    for (let i = 0; i < 3; i++) expect((await sendWith(stateRequest(call), counted)).status).toBe(200);
    expect(keys).toEqual([actor.principalId, actor.principalId, actor.principalId]);

    allow = false;
    const refused = await sendWith(stateRequest({ ...call, state: "ignored", key: "next" }), counted);

    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(await refused.text()).toBe('{"_tag":"RateLimited","code":"rate_limited","retry_after_seconds":60}');
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "processed", version: 1 });
  });
});

describe("the MCP set_state tool", () => {
  it.each(LANES)("sets the state as HTTP does (%s lane)", async (lane) => {
    const { inbox, actor, messageId } = await actableInbox();

    const result = await toolResult(await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId, state: "needs_human", lane }));

    expect(result).toEqual({ id: messageId, agent_state: "needs_human", version: 1, replayed: false });
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "needs_human", version: 1 });
  });

  it("shares the principal's replay space with HTTP, in both directions", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const second = await deliver(inbox.address, "Second");
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: '"from-http"' })).status).toBe(200);

    const viaMcp = await toolResult(await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "from-http" }));
    expect(viaMcp).toEqual({ id: messageId, agent_state: "processed", version: 1, replayed: true });

    await toolResult(await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId: second, state: "ignored", key: "from-mcp" }));
    const viaHttp = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId: second, state: "ignored", key: "from-mcp" });
    expect(await viaHttp.json()).toEqual({ id: second, agent_state: "ignored", version: 2, replayed: true });
    const reused = await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId: second, state: "new", key: "from-mcp" });
    expect(await toolErrorOf(reused)).toEqual({ error: "idempotency_key_reused" });
  });

  it("keeps each principal's keys apart", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const colleague = await agent(org);
    ok(await org.setGrant(colleague.principalId, inbox.id, ["read", "act"]));
    await toolResult(await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "shared" }));

    const theirs = await toolResult(await setStateMcp({ token: colleague.token, inboxId: inbox.id, messageId, state: "ignored", key: "shared" }));

    expect(theirs).toEqual({ id: messageId, agent_state: "ignored", version: 2, replayed: false });
  });

  it("returns fixed tool errors, with the current state on a version mismatch", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const readOnly = await actableInbox(["read"]);
    await toolResult(await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId, state: "ignored" }));

    expect(await toolErrorOf(await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId, state: "new", expectedVersion: 0 })))
      .toEqual({ error: "version_mismatch", agent_state: "ignored", version: 1 });
    expect(await toolErrorOf(await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId: crypto.randomUUID(), state: "new" })))
      .toEqual({ error: "not_found" });
    expect(await toolErrorOf(await setStateMcp({ token: actor.token, inboxId: readOnly.inbox.id, messageId: readOnly.messageId, state: "new" })))
      .toEqual({ error: "not_found" });
  });

  it("refuses a read-only grant with insufficient_scope when the principal can act elsewhere", async () => {
    const { org, inbox, actor } = await actableInbox();
    const readOnly = await newInbox(org);
    expect(await org.addAllowlistEntries(readOnly.id, [SENDER])).toEqual({ ok: true });
    const id = await deliver(readOnly.address);
    ok(await org.setGrant(actor.principalId, readOnly.id, ["read"]));

    expect(await toolErrorOf(await setStateMcp({ token: actor.token, inboxId: readOnly.id, messageId: id, state: "processed" })))
      .toEqual({ error: "insufficient_scope" });
    expect(inbox.id).not.toBe(readOnly.id);
  });

  it("refuses a well-formed call from a principal with no act grant anywhere with insufficient_scope", async () => {
    const { inbox, actor, messageId } = await actableInbox(["read"]);

    const response = await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" });

    expect(await toolErrorOf(response)).toEqual({ error: "insufficient_scope" });
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 0 });
  });

  it("reports the burst binding's retry interval", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const spent = withLimits(2_000, { AGENT_ACT_LIMIT: { limit: async () => ({ success: false }) } });

    const response = await sendWith(setStateMcpRequest({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" }), spent);

    expect(await toolErrorOf(response)).toEqual({ error: "rate_limited", retry_after_seconds: 60 });
  });

  it("reports the daily budget's retry interval", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const small = withLimits(1);
    const call = (state: string) => sendWith(setStateMcpRequest({ token: actor.token, inboxId: inbox.id, messageId, state }), small);
    await toolResult(await call("processed"));

    const error = await toolErrorOf(await call("ignored"));

    expect(error).toMatchObject({ error: "daily_budget_exhausted" });
    expect(error["retry_after_seconds"]).toBeGreaterThan(0);
  });

  it("validates idempotencyKey in the tool's input schema", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    for (const key of ["", "has space", "x".repeat(256)]) {
      const { result, error } = await readRpc(await setStateMcp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed", key }));
      expect(error ?? result?.isError, key).toBeTruthy();
    }
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 0 });
  });

  it("is listed only for a principal with an act grant, with act annotations", async () => {
    const actorInbox = await actableInbox();
    const reader = await actableInbox(["read"]);
    const tools = async (token: string) =>
      ((await readRpc(await mcpFetch(rpc("tools/list", {}, { token })))).result.tools as Array<{ name: string; annotations: unknown }>);

    expect((await tools(reader.actor.token)).map((tool) => tool.name)).not.toContain("set_state");
    const setState = (await tools(actorInbox.actor.token)).find((tool) => tool.name === "set_state");
    expect(setState?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });
});

describe("concurrent retries and races", () => {
  it("applies simultaneous same-key requests once, across both doors", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "together" };

    const [http, mcp] = await Promise.all([
      Promise.all([setStateHttp(call), setStateHttp(call), setStateHttp(call)]),
      Promise.all([setStateMcp(call), setStateMcp({ ...call, lane: "legacy" })]),
    ]);

    const bodies = [
      ...await Promise.all(http.map((response) => response.json() as Promise<Record<string, unknown>>)),
      ...await Promise.all(mcp.map(toolResult)),
    ];
    expect(bodies.filter((body) => body.replayed === false)).toHaveLength(1);
    for (const body of bodies) expect(body).toMatchObject({ id: messageId, agent_state: "processed", version: 1 });
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "processed", version: 1 });
  });

  it("lets exactly one of several writers on the same expected_version win", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const states = ["processed", "ignored", "needs_human", "processed"];

    const responses = await Promise.all(states.map((state) =>
      setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state, expectedVersion: 0 })));

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409, 409, 409]);
    expect((await readState(actor.token, inbox.id, messageId)).version).toBe(1);
  });
});

describe("replays under current authorization and visibility", () => {
  it("refuses a replay once the act grant is gone", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "then-revoked" };
    expect((await setStateHttp(call)).status).toBe(200);

    ok(await org.setGrant(actor.principalId, inbox.id, ["read"]));
    expect((await setStateHttp(call)).status).toBe(403);
    ok(await org.removeGrant(actor.principalId, inbox.id));
    expect((await setStateHttp(call)).status).toBe(404);
  });

  it("refuses a replay once the message is gone", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "then-expired" };
    expect((await setStateHttp(call)).status).toBe(200);
    await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", messageId);
    });

    expect((await setStateHttp(call)).status).toBe(404);
  });

  it("answers 404, not 422, to a changed request under the key once the message is gone", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, key: "prior-state-change" };
    expect((await setStateHttp({ ...call, state: "processed" })).status).toBe(200);
    await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", messageId);
    });

    expect((await setStateHttp({ ...call, state: "processed" })).status).toBe(404);
    expect((await setStateHttp({ ...call, state: "ignored" })).status).toBe(404);
  });

  it("refuses acts on a deleting inbox", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    await inboxStub(env, inbox.id).markDeleting();

    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(404);
  });
});

describe("idempotency retention", () => {
  it("treats a key older than the retention window as new", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "old" };
    expect((await setStateHttp(call)).status).toBe(200);
    expect((await setStateHttp({ ...call, state: "ignored", key: "other" })).status).toBe(200);
    const later = Date.now() + 24 * 3_600_000 + 1_000;
    vi.setSystemTime(later);
    try {
      const again = await setStateHttp(call);
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ id: messageId, agent_state: "processed", version: 3, replayed: false });
      // A different request under the expired key is no longer a reuse.
      expect((await setStateHttp({ ...call, key: "other", state: "new" })).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts an expired key even while more than one sweep batch of older expired keys waits", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "reused-after-expiry" };
    expect((await setStateHttp(call)).status).toBe(200);
    await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      for (let i = 0; i < 60; i++) {
        state.storage.sql.exec(`INSERT INTO idempotency_keys (principal_id, idem_key, fingerprint, message_id, response, created_at, expires_at)
          VALUES ('someone', ?, 'f', 'm', '{}', 0, 1)`, `older-${i}`);
      }
    });
    vi.setSystemTime(Date.now() + 24 * 3_600_000 + 1_000);
    try {
      const again = await setStateHttp({ ...call, state: "ignored" });
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ id: messageId, agent_state: "ignored", version: 2, replayed: false });
      expect((await setStateHttp({ ...call, state: "ignored" })).headers.get("idempotency-replayed")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sweeps expired keys in bounded batches", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      for (let i = 0; i < 120; i++) {
        state.storage.sql.exec(`INSERT INTO idempotency_keys (principal_id, idem_key, fingerprint, message_id, response, created_at, expires_at)
          VALUES ('someone', ?, 'f', 'm', '{}', 0, 1)`, `expired-${i}`);
      }
    });
    const remaining = () => runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM idempotency_keys WHERE principal_id = 'someone'").one().n);

    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    expect(await remaining()).toBe(70);
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "ignored" })).status).toBe(200);
    expect(await remaining()).toBe(20);
  });
});

describe("the act audit", () => {
  const auditOf = (inboxId: string) => runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) =>
    state.storage.sql.exec("SELECT * FROM act_audit ORDER BY id").toArray());

  it("records every act that reached the inbox, attributed, without keys, bodies or tokens", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const small = withLimits(2);
    const act = (call: Partial<StateCall>) =>
      sendWith(stateRequest({ token: actor.token, inboxId: inbox.id, messageId, state: "processed", key: "audited-key", ...call }), small);
    await act({});
    await act({});
    await act({ state: "ignored" });
    await act({ key: "noop" });
    await act({ key: "stale", state: "ignored", expectedVersion: 0 });
    await act({ key: "unknown", messageId: "unknown-message" });
    await act({ key: "second", state: "ignored" });
    await act({ key: "over", state: "new" });

    const rows = await auditOf(inbox.id);

    expect(rows.map(({ outcome, operation, principal_id, key_id, message_id, change_sequence }) =>
      ({ outcome, operation, principal_id, key_id, message_id, change_sequence }))).toEqual([
      { outcome: "applied", change_sequence: 1, message_id: messageId },
      { outcome: "replayed", change_sequence: null, message_id: messageId },
      { outcome: "idempotency_key_reused", change_sequence: null, message_id: messageId },
      { outcome: "no_op", change_sequence: null, message_id: messageId },
      { outcome: "version_mismatch", change_sequence: null, message_id: messageId },
      // No message matched: the caller's id text stays out of the audit.
      { outcome: "not_found", change_sequence: null, message_id: null },
      { outcome: "applied", change_sequence: 2, message_id: messageId },
      { outcome: "daily_budget_exhausted", change_sequence: null, message_id: messageId },
    ].map((row) => ({ ...row, operation: "set_state", principal_id: actor.principalId, key_id: actor.keyId })));
    expect(rows[0]!["details"]).toBe('{"from":"new","to":"processed"}');
    const text = JSON.stringify(rows);
    for (const secret of [actor.token, "audited-key", "noop", "stale"]) expect(text).not.toContain(secret);
  });

  it("keeps audit rows when the message is gone", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", messageId);
    });

    expect(await auditOf(inbox.id)).toHaveLength(1);
  });
});

describe("the published HTTP contract", () => {
  it("declares the required Idempotency-Key header, the payload and every act failure", () => {
    const spec = OpenApi.fromApi(AgentApi);
    const post = spec.paths["/v1/inboxes/{inboxId}/messages/{messageId}/state"]?.post;
    expect(post?.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: "idempotency-key", in: "header", required: true })]));
    expect(Object.keys(post?.responses ?? {}).sort()).toEqual(["200", "400", "401", "403", "404", "409", "422", "429"]);
  });
});
