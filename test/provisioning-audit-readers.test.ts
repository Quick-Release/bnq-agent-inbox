import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type {
  GetInboxUsageInputV1, ListControlAuditInputV1, ListInboxActivityInputV1, ProvisioningContextV1,
} from "../src/contract/provisioning.ts";
import { actableInbox, decisionHttp, labelsHttp, readState, setStateHttp } from "./agent-act-helpers.ts";
import { agent, freshOrganization, newInbox, ok } from "./agent-test-helpers.ts";
import { contextFor, notFound, organization } from "./provisioning-test-helpers.ts";

/**
 * The audit readers for Banquinha (ADR 0004, Operations grilling; ADR 0009):
 * the act audit, an inbox's usage and the organization's control audit,
 * through the provisioning binding. Reads: any role, impersonating or not.
 */

type Input<T> = Omit<T, "schemaVersion">;

/** The readers as one organization's viewer, impersonating: the least a reader may be. */
const readerOf = (organizationId: string, overrides: Partial<ProvisioningContextV1> = {}) => {
  const ctx = () => contextFor(organizationId, { actorRole: "viewer", impersonating: true, ...overrides });
  return {
    listInboxActivity: (input: Input<ListInboxActivityInputV1>) => env.PROVISIONING.listInboxActivity(ctx(), { schemaVersion: 1, ...input }),
    getInboxUsage: (input: Input<GetInboxUsageInputV1>) => env.PROVISIONING.getInboxUsage(ctx(), { schemaVersion: 1, ...input }),
    listControlAudit: (input: Input<ListControlAuditInputV1> = {}) => env.PROVISIONING.listControlAudit(ctx(), { schemaVersion: 1, ...input }),
  };
};

describe("listInboxActivity", () => {
  it("lists the inbox's agent acts newest first, with typed details", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const before = Date.now();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    expect((await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, add: ["invoice"] })).status).toBe(200);
    const after = Date.now();

    const page = ok(await readerOf(org.organizationId).listInboxActivity({ inboxId: inbox.id }));
    expect(page).toEqual({
      ok: true,
      activity: [
        {
          at: expect.any(Number), principalId: actor.principalId, keyId: actor.keyId, operation: "labels", messageId,
          outcome: "applied", changeSequence: 2, details: { labelsAdded: ["invoice"], labelsRemoved: [] },
        },
        {
          at: expect.any(Number), principalId: actor.principalId, keyId: actor.keyId, operation: "set_state", messageId,
          outcome: "applied", changeSequence: 1, details: { from: "new", to: "processed" },
        },
      ],
      nextCursor: null,
    });
    for (const { at } of page.activity) {
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(after);
    }
  });

  it("pages newest first on (at, id), with no row twice or missed", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    for (const state of ["processed", "ignored", "needs_human"]) {
      expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state })).status).toBe(200);
    }
    const reader = readerOf(org.organizationId);

    const first = ok(await reader.listInboxActivity({ inboxId: inbox.id, limit: 2 }));
    expect(first.activity.map((row) => row.changeSequence)).toEqual([3, 2]);
    expect(first.nextCursor).not.toBeNull();
    const second = ok(await reader.listInboxActivity({ inboxId: inbox.id, limit: 2, cursor: first.nextCursor! }));
    expect(second.activity.map((row) => row.changeSequence)).toEqual([1]);
    expect(second.nextCursor).toBeNull();
  });

  it("filters by principal and by outcome, and types a decision's details", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const other = await agent(org);
    ok(await org.setGrant(other.principalId, inbox.id, ["read", "act"]));
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    expect((await setStateHttp({ token: other.token, inboxId: inbox.id, messageId, state: "ignored", expectedVersion: 0 })).status).toBe(409);
    const decided = await decisionHttp({
      token: other.token, inboxId: inbox.id, messageId, body: { summary: "Paid on 3 Dec", state: "processed", labels: { add: ["paid"] } },
    });
    expect(decided.status).toBe(201);
    const decisionId = (await decided.json() as { decision: { id: string } }).decision.id;
    const reader = readerOf(org.organizationId);

    const byOther = ok(await reader.listInboxActivity({ inboxId: inbox.id, principalId: other.principalId }));
    expect(byOther.activity).toEqual([
      {
        at: expect.any(Number), principalId: other.principalId, keyId: other.keyId, operation: "record_decision", messageId,
        outcome: "applied", changeSequence: 2,
        details: { decisionId, supersedes: null, stateFrom: null, stateTo: null, labelsAdded: ["paid"], labelsRemoved: [] },
      },
      {
        at: expect.any(Number), principalId: other.principalId, keyId: other.keyId, operation: "set_state", messageId,
        outcome: "version_mismatch", changeSequence: null, details: null,
      },
    ]);
    const mismatches = ok(await reader.listInboxActivity({ inboxId: inbox.id, outcome: "version_mismatch" }));
    expect(mismatches.activity.map((row) => [row.principalId, row.outcome])).toEqual([[other.principalId, "version_mismatch"]]);
    expect(ok(await reader.listInboxActivity({ inboxId: inbox.id, principalId: actor.principalId, outcome: "version_mismatch" })).activity)
      .toEqual([]);
  });
});

/** Today's UTC day, `YYYY-MM-DD`, and the day `days` from it. */
const utcDay = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

describe("getInboxUsage", () => {
  it("counts reads by day, principal and operation, and applied acts by day and principal", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const other = await agent(org);
    ok(await org.setGrant(other.principalId, inbox.id, ["read", "act"]));
    for (const state of ["processed", "ignored"]) {
      expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state })).status).toBe(200);
    }
    expect((await setStateHttp({ token: other.token, inboxId: inbox.id, messageId, state: "new", expectedVersion: 0 })).status).toBe(409);
    await readState(actor.token, inbox.id, messageId);
    await readState(actor.token, inbox.id, messageId);
    await readState(other.token, inbox.id, messageId);
    const today = utcDay();

    const usage = await readerOf(org.organizationId).getInboxUsage({ inboxId: inbox.id, from: utcDay(-30), to: today });
    const [first, second] = [actor.principalId, other.principalId].sort();
    const reads = (principalId: string) => principalId === actor.principalId ? 2 : 1;
    expect(usage).toEqual({
      ok: true,
      reads: [first!, second!].map((principalId) => ({ day: today, principalId, operation: "get_message", reads: reads(principalId) })),
      // The refused act changed nothing, so it is not counted.
      acts: [{ day: today, principalId: actor.principalId, applied: 2 }],
    });
  });

  it("leaves out days outside the range", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    await readState(actor.token, inbox.id, messageId);
    expect(await readerOf(org.organizationId).getInboxUsage({ inboxId: inbox.id, from: utcDay(-31), to: utcDay(-1) }))
      .toEqual({ ok: true, reads: [], acts: [] });
    expect(await readerOf(org.organizationId).getInboxUsage({ inboxId: inbox.id, from: utcDay(1), to: utcDay(2) }))
      .toEqual({ ok: true, reads: [], acts: [] });
  });

  it("covers at most 31 UTC days, from not after to, on real dates", async () => {
    const { org, inbox } = await actableInbox();
    const usage = (from: string, to: string) => readerOf(org.organizationId).getInboxUsage({ inboxId: inbox.id, from, to });
    expect(await usage("2026-01-01", "2026-01-31")).toEqual({ ok: true, reads: [], acts: [] });
    expect(await usage("2026-01-01", "2026-01-01")).toEqual({ ok: true, reads: [], acts: [] });
    for (const [from, to] of [["2026-01-01", "2026-02-01"], ["2026-01-02", "2026-01-01"], ["2026-02-30", "2026-03-01"], ["2026-1-01", "2026-01-02"]]) {
      expect(await usage(from!, to!), `${from}..${to}`).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    }
  });
});

describe("organization scoping", () => {
  it("answers another organization's inbox as not found, and a deleted one as invalid_state", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    const stranger = readerOf(`org-${crypto.randomUUID()}`);
    expect(await stranger.listInboxActivity({ inboxId: inbox.id })).toEqual(notFound);
    expect(await stranger.getInboxUsage({ inboxId: inbox.id, from: utcDay(), to: utcDay() })).toEqual(notFound);

    ok(await org.deleteInbox(inbox.id));
    const deleted = { ok: false, error: { code: "invalid_state", message: "inbox is deleted" } };
    expect(await readerOf(org.organizationId).listInboxActivity({ inboxId: inbox.id })).toEqual(deleted);
    expect(await readerOf(org.organizationId).getInboxUsage({ inboxId: inbox.id, from: utcDay(), to: utcDay() })).toEqual(deleted);
  });
});

describe("listControlAudit", () => {
  it("lists only the organization's own rows, newest first, with the audit fields", async () => {
    const org = freshOrganization();
    const other = organization(`org-${crypto.randomUUID()}`);
    const before = Date.now();
    const inboxId = (await newInbox(org)).id;
    const principalId = ok(await org.createPrincipal("Invoice agent")).principal.principalId;
    ok(await other.createPrincipal("Elsewhere"));
    const requestId = crypto.randomUUID();
    expect(await readerOf(org.organizationId, { requestId, traceId: "trace-1" }).listControlAudit({ limit: 1 })).toMatchObject({ ok: true });

    const page = ok(await readerOf(org.organizationId).listControlAudit());
    expect(page.nextCursor).toBeNull();
    expect(page.entries.map((entry) => [entry.method, entry.targetId])).toEqual([
      ["listControlAudit", null],
      ["createPrincipal", principalId],
      ["createInbox", inboxId],
    ]);
    expect(page.entries[0]).toEqual({
      at: expect.any(Number), actorUserId: "user-a", actorRole: "viewer", impersonating: true, caller: "banquinha-dashboard",
      requestId, traceId: "trace-1", correlationId: null, method: "listControlAudit", targetType: null, targetId: null,
      outcome: "ok", details: { limit: 1 },
    });
    expect(page.entries[1]).toMatchObject({ actorRole: "admin", impersonating: false, outcome: "ok", details: { name: "Invoice agent", descriptionLength: 0 } });
    for (const { at } of page.entries) expect(at).toBeGreaterThanOrEqual(before);
  });

  it("pages newest first, and filters by method and by target", async () => {
    const org = freshOrganization();
    const first = (await newInbox(org)).id;
    const second = (await newInbox(org)).id;
    ok(await org.pauseInbox(first));
    const reader = readerOf(org.organizationId);

    const page1 = ok(await reader.listControlAudit({ limit: 2 }));
    expect(page1.entries.map((entry) => [entry.method, entry.targetId])).toEqual([["pauseInbox", first], ["createInbox", second]]);
    const page2 = ok(await reader.listControlAudit({ limit: 2, cursor: page1.nextCursor! }));
    expect(page2.entries.map((entry) => [entry.method, entry.targetId])).toEqual([["createInbox", first]]);
    expect(page2.nextCursor).toBeNull();

    expect(ok(await reader.listControlAudit({ method: "createInbox" })).entries.map((entry) => entry.targetId)).toEqual([second, first]);
    expect(ok(await reader.listControlAudit({ targetId: first })).entries.map((entry) => entry.method)).toEqual(["pauseInbox", "createInbox"]);
    expect(ok(await reader.listControlAudit({ method: "pauseInbox", targetId: second })).entries).toEqual([]);
  });
});
