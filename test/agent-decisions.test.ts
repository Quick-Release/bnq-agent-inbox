/**
 * Append-only decisions on a delivered message (spec #36, ticket #45)
 * through the Worker's `fetch`: `POST` and `GET
 * /v1/inboxes/:inboxId/messages/:messageId/decisions`, the MCP
 * `record_decision` and `list_decisions` tools, and the narrow persistence
 * checks (audit, append-only) where no public reader exists.
 */
import { env, runInDurableObject } from "cloudflare:test";
import * as OpenApi from "effect/http-api/OpenApi";
import { describe, expect, it } from "vitest";
import { AgentApi } from "../src/agent-api.ts";
import {
  actableInbox, decisionHttp, decisionMcp, decisionRequest, deliver, historyHttp, readState, sendWith,
  setStateHttp, toolErrorOf,
} from "./agent-act-helpers.ts";
import { agent, ok } from "./agent-test-helpers.ts";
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

interface Decision {
  readonly id: string;
  readonly principal_id: string;
  readonly version: number;
  readonly supersedes: string | null;
  readonly summary: { value: string; flags: ReadonlyArray<string> };
  readonly data: { value: Record<string, unknown>; flags: ReadonlyArray<string> } | null;
  readonly applied: unknown;
}

interface History {
  readonly decisions: ReadonlyArray<Decision>;
  readonly next_cursor: string | null;
}

const recorded = async (response: Response) => {
  expect(response.status).toBe(201);
  return (await response.json() as { decision: Decision }).decision;
};

const historyOf = async (token: string, inboxId: string, messageId: string, query: Record<string, string> = {}) => {
  const response = await historyHttp(token, inboxId, messageId, query);
  expect(response.status).toBe(200);
  return await response.json() as History;
};

/** A `data` object `depth` containers deep (the object itself is depth 1). */
const nestedData = (depth: number) => {
  let value: unknown = "leaf";
  for (let level = 1; level < depth; level++) value = level % 2 === 0 ? { next: value } : [value];
  return { section: value };
};

const auditOf = (inboxId: string) =>
  runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) =>
    state.storage.sql.exec("SELECT operation, outcome, change_sequence, details FROM act_audit ORDER BY id").toArray());

describe("recording a decision over HTTP", () => {
  it("records the decision with server-side provenance and advances the version", async () => {
    const { inbox, actor, messageId } = await actableInbox();

    const response = await decisionHttp({
      token: actor.token,
      inboxId: inbox.id,
      messageId,
      body: { summary: "Invoice 42 from Acme; booked.", data: { invoice: 42, booked: true } },
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      decision: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        source: "agent",
        principal_id: actor.principalId,
        key_id: actor.keyId,
        recorded_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        version: 1,
        supersedes: null,
        summary: { value: "Invoice 42 from Acme; booked.", flags: [] },
        data: { value: { invoice: 42, booked: true }, flags: [] },
        applied: { state: null, labels_added: [], labels_removed: [] },
      },
      message: { id: messageId, agent_state: "new", version: 1, labels: [] },
      replayed: false,
    });
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 1 });
  });

  it("ignores a principal or key id in the body: provenance comes from the credential", async () => {
    const { inbox, actor, messageId } = await actableInbox();

    const response = await decisionHttp({
      token: actor.token, inboxId: inbox.id, messageId, body: { summary: "Mine", principal_id: "someone-else", key_id: "forged" },
    });

    expect(await recorded(response)).toMatchObject({ principal_id: actor.principalId, data: null });
  });

  it("applies its state and label edits with it, as one act", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId };
    await decisionHttp({ ...call, body: { summary: "First look", labels: { add: ["stale"] } } });

    const response = await decisionHttp({
      ...call,
      body: { summary: "Needs a person", state: "needs_human", labels: { add: ["urgent", "invoice", "urgent"], remove: ["stale", "absent"] } },
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      decision: { version: 2, applied: { state: { from: "new", to: "needs_human" }, labels_added: ["invoice", "urgent"], labels_removed: ["stale"] } },
      message: {
        agent_state: "needs_human",
        version: 2,
        labels: [{ name: "invoice", added_by: actor.principalId }, { name: "urgent", added_by: actor.principalId }],
      },
    });
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "needs_human", version: 2 });
  });

  it("always advances the version and spends a daily unit, even when its state and labels are already so", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const small = withLimits(2);
    const decide = (body: Record<string, unknown>) =>
      sendWith(decisionRequest({ token: actor.token, inboxId: inbox.id, messageId, body }), small);

    expect((await recorded(await decide({ summary: "One", state: "new", labels: { remove: ["absent"] } }))).applied)
      .toEqual({ state: null, labels_added: [], labels_removed: [] });
    expect((await recorded(await decide({ summary: "Two" }))).version).toBe(2);

    const refused = await decide({ summary: "Three" });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: "daily_budget_exhausted" });
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions).toHaveLength(2);
  });

  it("refuses labels that would exceed the limit: nothing of the decision applies", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId };
    await decisionHttp({ ...call, body: { summary: "a", labels: { add: Array.from({ length: 20 }, (_, i) => `a${i}`) } } });
    await decisionHttp({ ...call, body: { summary: "b", labels: { add: Array.from({ length: 12 }, (_, i) => `b${i}`) } } });

    const refused = await decisionHttp({ ...call, body: { summary: "c", state: "processed", labels: { add: ["one-too-many"] } } });

    expect(refused.status).toBe(409);
    expect(await refused.text()).toBe('{"_tag":"LabelLimitExceeded","code":"label_limit_exceeded","limit":32}');
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 2 });
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions.map((d) => d.summary.value)).toEqual(["a", "b"]);
  });
});

describe("corrections", () => {
  it("records a correction that supersedes an earlier decision, keeping both and both authors", async () => {
    const { inbox, actor, colleague, messageId } = await sharedInbox();
    const first = await recorded(await decisionHttp({
      token: actor.token, inboxId: inbox.id, messageId, body: { summary: "Spam", state: "ignored" },
    }));

    const correction = await recorded(await decisionHttp({
      token: colleague.token, inboxId: inbox.id, messageId, body: { summary: "Not spam: a real order", supersedes: first.id, state: "new" },
    }));

    expect(correction).toMatchObject({ supersedes: first.id, principal_id: colleague.principalId, version: 2 });
    const history = await historyOf(actor.token, inbox.id, messageId);
    expect(history.decisions.map(({ id, principal_id, supersedes, summary }) => ({ id, principal_id, supersedes, summary: summary.value })))
      .toEqual([
        { id: first.id, principal_id: actor.principalId, supersedes: null, summary: "Spam" },
        { id: correction.id, principal_id: colleague.principalId, supersedes: first.id, summary: "Not spam: a real order" },
      ]);
  });

  it("refuses to supersede an unknown decision or one on another message with 400, recording nothing", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const other = await deliver(inbox.address, "Other");
    const elsewhere = await recorded(await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId: other, body: { summary: "x" } }));

    for (const supersedes of [elsewhere.id, crypto.randomUUID()]) {
      const refused = await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body: { summary: "y", supersedes, state: "processed" } });
      expect(refused.status).toBe(400);
      expect(await refused.text()).toBe('{"_tag":"InvalidSupersedes","code":"invalid_supersedes"}');
    }
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "new", version: 0 });
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions).toEqual([]);
  });

  it("keeps decisions append-only in storage", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    await recorded(await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body: { summary: "Original" } }));

    const error = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      try {
        state.storage.sql.exec("UPDATE decisions SET summary = 'Rewritten'");
        return null;
      } catch (thrown) {
        return String(thrown);
      }
    });

    expect(error).toContain("decisions are append-only");
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions[0]!.summary.value).toBe("Original");
  });

  it("deletes decisions with their message", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const first = await recorded(await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body: { summary: "a" } }));
    await recorded(await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body: { summary: "b", supersedes: first.id } }));

    const remaining = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", messageId);
      return state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM decisions").one().n;
    });

    expect(remaining).toBe(0);
    expect((await historyHttp(actor.token, inbox.id, messageId)).status).toBe(404);
  });

  it("erases the decision text kept for replay with its message, keeping the key reserved", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const other = await deliver(inbox.address, "Another");
    const call = { token: actor.token, inboxId: inbox.id, key: "decision-then-erased" };
    await recorded(await decisionHttp({ ...call, messageId, body: { summary: "Fixture decision content", data: { note: "kept data" } } }));

    const replayCopies = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", messageId);
      return state.storage.sql.exec("SELECT response FROM idempotency_keys").toArray().map(({ response }) => String(response));
    });

    expect(replayCopies.join()).not.toContain("Fixture decision content");
    expect(replayCopies.join()).not.toContain("kept data");
    expect((await decisionHttp({ ...call, messageId, body: { summary: "Fixture decision content" } })).status).toBe(404);
    // The key still stands for the erased request until it expires.
    expect((await decisionHttp({ ...call, messageId: other, body: { summary: "Fixture decision content" } })).status).toBe(422);
  });
});

describe("version preconditions", () => {
  it("refuses a stale expected_version with 409 and the current state, recording nothing", async () => {
    const { inbox, actor, colleague, messageId } = await sharedInbox();
    const seen = await readState(actor.token, inbox.id, messageId);
    expect((await setStateHttp({ token: colleague.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);

    const stale = await decisionHttp({
      token: actor.token, inboxId: inbox.id, messageId, body: { summary: "Mine", state: "ignored", expected_version: seen.version },
    });

    expect(stale.status).toBe(409);
    expect(await stale.text()).toBe('{"_tag":"VersionMismatch","code":"version_mismatch","agent_state":"processed","version":1}');
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions).toEqual([]);
    const fresh = await decisionHttp({
      token: actor.token, inboxId: inbox.id, messageId, body: { summary: "Mine", state: "ignored", expected_version: 1 },
    });
    expect((await recorded(fresh)).version).toBe(2);
  });

  it("lets one of two decisions made from the same version win", async () => {
    const { inbox, actor, colleague, messageId } = await sharedInbox();

    const responses = await Promise.all([
      decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body: { summary: "A", expected_version: 0 } }),
      decisionMcp({ token: colleague.token, inboxId: inbox.id, messageId, args: { summary: "B", expectedVersion: 0 } }),
    ]);

    const statuses = [responses[0]!.status === 201, !(await readRpc(responses[1]!)).result.isError];
    expect(statuses.filter(Boolean)).toHaveLength(1);
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions).toHaveLength(1);
  });
});

describe("idempotency", () => {
  it("replays a retry with the stored answer and a replay marker, applying nothing new", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, key: "decide-1" };
    const body = { summary: "Booked", data: { b: 1, a: { y: 2, x: 1 } }, state: "processed", labels: { add: ["b", "a"] } };
    const first = await decisionHttp({ ...call, body });
    const stored = await first.json() as Record<string, unknown>;

    const retry = await decisionHttp({ ...call, body: { ...body, data: { a: { x: 1, y: 2 }, b: 1 }, labels: { add: ["a", "b", "a"], remove: [] } } });

    expect(retry.status).toBe(201);
    expect(retry.headers.get("idempotency-replayed")).toBe("true");
    expect(await retry.json()).toEqual({ ...stored, replayed: true });
    const reused = await decisionHttp({ ...call, body: { ...body, summary: "Something else" } });
    expect(reused.status).toBe(422);
    expect(await readState(actor.token, inbox.id, messageId)).toEqual({ agent_state: "processed", version: 1 });
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions).toHaveLength(1);
  });

  it("replays across HTTP and MCP, and simultaneous same-key requests record one decision", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, key: "together" };

    const responses = await Promise.all([
      decisionHttp({ ...call, body: { summary: "Once", state: "processed" } }),
      decisionMcp({ ...call, args: { summary: "Once", state: "processed" } }),
      decisionMcp({ ...call, args: { summary: "Once", state: "processed", labels: {} }, lane: "legacy" }),
    ]);

    const bodies = [await responses[0]!.json(), await toolResult(responses[1]!), await toolResult(responses[2]!)] as Array<
      { replayed: boolean; decision: { id: string } }
    >;
    expect(bodies.filter((body) => !body.replayed)).toHaveLength(1);
    expect(new Set(bodies.map((body) => body.decision.id)).size).toBe(1);
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions).toHaveLength(1);
    expect((await readState(actor.token, inbox.id, messageId)).version).toBe(1);
  });

  it("spends no daily unit on a replay", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const small = withLimits(1);
    const request = () => decisionRequest({ token: actor.token, inboxId: inbox.id, messageId, key: "k", body: { summary: "x" } });
    expect((await sendWith(request(), small)).status).toBe(201);

    const replay = await sendWith(request(), small);

    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
  });
});

describe("decision content", () => {
  it("returns agent-written text cleaned on read, with flags, keeping lines, tabs and joiners", async () => {
    const { inbox, actor, colleague, messageId } = await sharedInbox();
    await recorded(await decisionHttp({
      token: actor.token,
      inboxId: inbox.id,
      messageId,
      body: {
        summary: "Line one\r\nLine\ttwo ‮evil‬\u0007 👩‍💻",
        data: { "note​": "ok\u0000", list: ["⁦x⁩", 1, null], nested: { clean: "yes" } },
      },
    }));

    const [decision] = (await historyOf(colleague.token, inbox.id, messageId)).decisions;

    expect(decision!.summary).toEqual({
      value: "Line one\nLine\ttwo evil 👩‍💻",
      flags: ["controls_stripped", "bidi_stripped"],
    });
    expect(decision!.data).toEqual({
      value: { note: "ok", list: ["x", 1, null], nested: { clean: "yes" } },
      flags: ["invisible_stripped", "controls_stripped", "bidi_stripped"],
    });
  });

  it("refuses malformed decisions with 400, recording nothing", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    for (const body of [
      {},
      { summary: "" },
      { summary: "é".repeat(2049) },
      { summary: "x", data: [1, 2] },
      { summary: "x", data: "text" },
      { summary: "x", data: { big: "x".repeat(16 * 1024) } },
      // Keys that clean to one spelling would leave only one value to readers.
      { summary: "x", data: { "café": "first", "cafe\u0301": "second" } },
      { summary: "x", data: { outer: [{ "a\u200b": 1, a: 2 }] } },
      { summary: "x", data: nestedData(33) },
      { summary: "x", state: "archived" },
      { summary: "x", labels: { add: ["Upper"] } },
      { summary: "x", labels: { add: ["same"], remove: ["same"] } },
      { summary: "x", labels: { add: Array.from({ length: 21 }, (_, i) => `l${i}`) } },
      { summary: "x", expected_version: -1 },
    ]) {
      const response = await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body });
      expect(response.status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions).toEqual([]);
    // The bounds themselves are accepted.
    await recorded(await decisionHttp({
      token: actor.token, inboxId: inbox.id, messageId, body: { summary: "é".repeat(2048), data: { big: "x".repeat(16 * 1024 - 10) } },
    }));
    await recorded(await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body: { summary: "x", data: nestedData(32) } }));
    // Keys that differ only in letter case stay distinct.
    await recorded(await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body: { summary: "x", data: { a: 1, A: 2 } } }));
  });
});

describe("decision history", () => {
  it("pages oldest first with a cursor bound to the message", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const other = await deliver(inbox.address, "Other");
    const call = { token: actor.token, inboxId: inbox.id };
    for (const summary of ["1", "2", "3"]) await decisionHttp({ ...call, messageId, body: { summary } });
    await decisionHttp({ ...call, messageId: other, body: { summary: "elsewhere" } });
    await decisionHttp({ ...call, messageId, body: { summary: "4" } });

    const first = await historyOf(actor.token, inbox.id, messageId, { limit: "2" });
    expect(first.decisions.map((d) => [d.summary.value, d.version])).toEqual([["1", 1], ["2", 2]]);
    const second = await historyOf(actor.token, inbox.id, messageId, { limit: "2", cursor: first.next_cursor! });
    expect(second.decisions.map((d) => [d.summary.value, d.version])).toEqual([["3", 3], ["4", 5]]);
    expect(second.next_cursor).toBeNull();

    for (const [target, cursor] of [[other, first.next_cursor!], [messageId, "not-a-cursor"]] as const) {
      const refused = await historyHttp(actor.token, inbox.id, target, { cursor });
      expect(refused.status).toBe(400);
      expect(await refused.text()).toBe('{"_tag":"BadCursor","code":"bad_cursor"}');
    }
    expect((await historyHttp(actor.token, inbox.id, messageId, { limit: "101" })).status).toBe(400);
  });

  it("is readable with a read grant and not_found without one, or for an unknown or quarantined message", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body: { summary: "x" } });
    const reader = await agent(org);
    ok(await org.setGrant(reader.principalId, inbox.id, ["read"]));
    const stranger = await agent(org);

    expect((await historyOf(reader.token, inbox.id, messageId)).decisions).toHaveLength(1);
    for (const [token, target] of [[stranger.token, messageId], [actor.token, crypto.randomUUID()]] as const) {
      const response = await historyHttp(token, inbox.id, target);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe('{"_tag":"NotFound","code":"not_found"}');
    }
    await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("UPDATE messages SET state = 'quarantined' WHERE id = ?", messageId);
    });
    expect((await historyHttp(actor.token, inbox.id, messageId)).status).toBe(404);
  });

  it("counts history reads per principal and operation, on both doors", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    await historyOf(actor.token, inbox.id, messageId);
    await toolResult(await mcpFetch(callTool("list_decisions", { inboxId: inbox.id, messageId }, { token: actor.token })));
    await historyHttp(actor.token, inbox.id, crypto.randomUUID());

    const counters = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec("SELECT principal_id, operation, reads FROM read_counters").toArray());

    expect(counters).toEqual([{ principal_id: actor.principalId, operation: "list_decisions", reads: 2 }]);
  });
});

describe("grants", () => {
  it("refuses a read-only grant with 403 and no grant or an unknown message with 404", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const readOnly = await actableInbox(["read"]);
    const stranger = await agent(org);
    const body = { summary: "x" };

    const forbidden = await decisionHttp({ token: readOnly.actor.token, inboxId: readOnly.inbox.id, messageId: readOnly.messageId, body });
    expect(forbidden.status).toBe(403);
    for (const call of [{ token: stranger.token, messageId }, { token: actor.token, messageId: crypto.randomUUID() }]) {
      const response = await decisionHttp({ ...call, inboxId: inbox.id, body });
      expect(response.status).toBe(404);
    }
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions).toEqual([]);
  });
});

describe("the act audit and Banquinha", () => {
  it("audits decisions with what changed, never their text, data or key", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId };
    const first = await recorded(await decisionHttp({
      ...call, key: "audited-key", body: { summary: "secret summary", data: { secret: "data value" }, state: "processed", labels: { add: ["x"] } },
    }));
    await decisionHttp({ ...call, body: { summary: "bad", supersedes: crypto.randomUUID() } });

    const rows = await auditOf(inbox.id);

    expect(rows).toEqual([
      {
        operation: "record_decision",
        outcome: "applied",
        change_sequence: 1,
        details: JSON.stringify({
          decision_id: first.id, supersedes: null, state_from: "new", state_to: "processed", labels_added: ["x"], labels_removed: [],
        }),
      },
      { operation: "record_decision", outcome: "invalid_supersedes", change_sequence: null, details: null },
    ]);
    const all = JSON.stringify(rows);
    for (const secret of ["secret summary", "data value", "audited-key"]) expect(all).not.toContain(secret);
  });

  it("counts a decision's needs_human in Banquinha's status, without any decision content", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    await decisionHttp({ token: actor.token, inboxId: inbox.id, messageId, body: { summary: "Ask a human about invoice 42", state: "needs_human" } });

    const status = await org.getInboxStatus(inbox.id);

    expect(status).toMatchObject({ ok: true, needsHuman: 1 });
    expect(JSON.stringify(status)).not.toContain("invoice 42");
  });
});

describe("the MCP decision tools", () => {
  it.each(LANES)("record and list decisions as HTTP does (%s lane)", async (lane) => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, lane };

    const result = await toolResult(await decisionMcp({
      ...call, args: { summary: "Done", data: { n: 1 }, state: "processed", labels: { add: ["done"] }, expectedVersion: 0 },
    })) as { decision: Decision; message: unknown; replayed: boolean };
    const history = await toolResult(await mcpFetch(callTool("list_decisions", { inboxId: inbox.id, messageId }, { token: actor.token, lane })));

    expect(result).toMatchObject({
      decision: { source: "agent", principal_id: actor.principalId, version: 1, summary: { value: "Done" }, data: { value: { n: 1 } } },
      message: { id: messageId, agent_state: "processed", version: 1, labels: [{ name: "done" }] },
      replayed: false,
    });
    expect(history).toEqual({ decisions: [result.decision], next_cursor: null });
  });

  it("returns fixed tool errors", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId };

    expect(await toolErrorOf(await decisionMcp({ ...call, args: { summary: "x", supersedes: "nope" } }))).toEqual({ error: "invalid_supersedes" });
    expect(await toolErrorOf(await decisionMcp({ ...call, args: { summary: "x", expectedVersion: 5 } })))
      .toEqual({ error: "version_mismatch", agent_state: "new", version: 0 });
    expect(await toolErrorOf(await mcpFetch(callTool("list_decisions", { inboxId: inbox.id, messageId: crypto.randomUUID() }, { token: actor.token }))))
      .toEqual({ error: "not_found" });
  });

  it("lists list_decisions for readers and record_decision only with an act grant, with their annotations", async () => {
    const actorInbox = await actableInbox();
    const reader = await actableInbox(["read"]);
    const tools = async (token: string) =>
      ((await readRpc(await mcpFetch(rpc("tools/list", {}, { token })))).result.tools as Array<{ name: string; annotations: unknown }>);

    const readerTools = (await tools(reader.actor.token)).map((tool) => tool.name);
    expect(readerTools).toContain("list_decisions");
    expect(readerTools).not.toContain("record_decision");
    const listed = await tools(actorInbox.actor.token);
    expect(listed.map((tool) => tool.name).slice(-2)).toEqual(["remove_labels", "record_decision"]);
    expect(listed.at(-1)!.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(listed.find((tool) => tool.name === "list_decisions")!.annotations)
      .toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });

  it("validates decision fields in the tool's input schema", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    for (const args of [{}, { summary: "" }, { summary: "x", data: [1] }, { summary: "x", labels: { add: ["a"], remove: ["a"] } }]) {
      const { result, error } = await readRpc(await decisionMcp({ token: actor.token, inboxId: inbox.id, messageId, args }));
      expect(error ?? result?.isError, JSON.stringify(args)).toBeTruthy();
    }
    expect((await historyOf(actor.token, inbox.id, messageId)).decisions).toEqual([]);
  });
});

describe("the published HTTP contract", () => {
  it("declares the decisions endpoints' header, payload, statuses and failures", () => {
    const spec = OpenApi.fromApi(AgentApi);
    const path = spec.paths["/v1/inboxes/{inboxId}/messages/{messageId}/decisions"];
    expect(path?.post?.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: "idempotency-key", in: "header", required: true })]));
    expect(Object.keys(path?.post?.responses ?? {}).sort()).toEqual(["201", "400", "401", "403", "404", "409", "422", "429"]);
    expect(Object.keys(path?.get?.responses ?? {}).sort()).toEqual(["200", "400", "401", "404", "429"]);
  });
});
