/**
 * Service-wide retention (ADR 0010, ticket #67): the periods that are not the
 * organization's choice, enforced by the scheduled run. Inside an inbox, the
 * maintenance call prunes the act audit, read counters and idempotency keys
 * and replaces old policy-change actors; in the control plane, one job prunes
 * the control audit and dead letters, anonymises old identities and deletes
 * orphaned raw mail. Time moves through the scheduled run's own clock
 * (`scheduledTime`). The control-plane job is service-wide, so these tests
 * live apart from the other scheduled jobs.
 */
import { createMessageBatch, createScheduledController, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import { inboxStub, REMOVED_ACTING_USER } from "../src/inbox-do.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import worker from "../src/index.ts";
import { actableInbox, readState, setStateHttp } from "./agent-act-helpers.ts";
import { freshOrganization, ok } from "./agent-test-helpers.ts";
import { deliverRaw, plainMail, SENDER } from "./agent-mail-helpers.ts";
import { accept, authenticatedMime, captureEnqueuedMail, consume, createAllowlistedInbox, inboxIdOf } from "./mail-test-helpers.ts";
import { contextFor } from "./provisioning-test-helpers.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const runScheduled = (scheduledTime: number, testEnv: Env = env) =>
  worker.scheduled(createScheduledController({ scheduledTime }), testEnv);

/** Runs the scheduled handler and returns the job counts its `scheduled.completed` reported. */
const completedJobs = async (scheduledTime: number, testEnv: Env = env) => {
  const info = vi.spyOn(console, "info");
  try {
    await runScheduled(scheduledTime, testEnv);
    const completed = info.mock.calls.map(([entry]) => entry as { event: string; jobs?: Record<string, unknown> })
      .find(({ event }) => event === "scheduled.completed");
    return completed?.jobs;
  } finally {
    info.mockRestore();
  }
};

/** At least one: the scheduled run visits every inbox in this file's storage, so other tests' rows may count too. */
const counted = expect.toSatisfy((n: number) => n >= 1);

const activity = async (organizationId: string, inboxId: string) => {
  const result = await env.PROVISIONING.listInboxActivity(contextFor(organizationId), { schemaVersion: 1, inboxId });
  if (!result.ok) throw new Error(result.error.code);
  return result.activity;
};

/** The UTC day of a time, `YYYY-MM-DD`. */
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

const usage = async (organizationId: string, inboxId: string, day: string) => {
  const result = await env.PROVISIONING.getInboxUsage(contextFor(organizationId), { schemaVersion: 1, inboxId, from: day, to: day });
  if (!result.ok) throw new Error(result.error.code);
  return result;
};

describe("inbox pruning", () => {
  it("keeps act audit rows for a year after each act", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const actedAt = Date.now();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);

    await runScheduled(actedAt + 364 * DAY_MS);
    expect(await activity(org.organizationId, inbox.id)).toHaveLength(1);

    const jobs = await completedJobs(actedAt + 365 * DAY_MS + 60_000);
    expect(jobs?.["inboxPruning"]).toMatchObject({ actAudit: counted });
    expect(await activity(org.organizationId, inbox.id)).toEqual([]);
  });

  it("prunes a paused inbox too, at most rowsPerRun rows per run", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const actedAt = Date.now();
    for (const state of ["processed", "ignored", "needs_human"]) {
      expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state })).status).toBe(200);
    }
    ok(await org.pauseInbox(inbox.id));
    const twoPerRun: Env = { ...env, RETENTION_LIMITS: { ...env.RETENTION_LIMITS, rowsPerRun: 2 } };

    await runScheduled(actedAt + 365 * DAY_MS + 60_000, twoPerRun);
    expect(await activity(org.organizationId, inbox.id)).toHaveLength(1);

    await runScheduled(actedAt + 365 * DAY_MS + 60_000, twoPerRun);
    expect(await activity(org.organizationId, inbox.id)).toEqual([]);
  });

  it("keeps read counters for 90 days after their UTC day", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    const readAt = Date.now();
    await readState(actor.token, inbox.id, messageId);
    const day = utcDay(readAt);
    expect((await usage(org.organizationId, inbox.id, day)).reads).toHaveLength(1);

    await runScheduled(readAt + 89 * DAY_MS);
    expect((await usage(org.organizationId, inbox.id, day)).reads).toHaveLength(1);

    const jobs = await completedJobs(readAt + 91 * DAY_MS);
    expect(jobs?.["inboxPruning"]).toMatchObject({ readCounters: counted });
    expect((await usage(org.organizationId, inbox.id, day)).reads).toEqual([]);
  });

  it("sweeps expired idempotency keys in an inbox that sees no further acts", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const actedAt = Date.now();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    const keys = () => runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM idempotency_keys").one().n);

    // The key is kept for a day (`idempotencyRetentionSeconds`).
    await runScheduled(actedAt + env.AGENT_ACTION_LIMITS.idempotencyRetentionSeconds * 1000 - 60_000);
    expect(await keys()).toBe(1);

    const jobs = await completedJobs(actedAt + env.AGENT_ACTION_LIMITS.idempotencyRetentionSeconds * 1000 + 60_000);
    expect(jobs?.["inboxPruning"]).toMatchObject({ idempotencyKeys: counted });
    expect(await keys()).toBe(0);
  });

  it("removes daily act-budget rows a day after their day in an inbox that sees no further acts", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const actedAt = Date.now();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    const budgetRows = () => runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM act_budget").one().n);
    expect(await budgetRows()).toBe(1);

    // The act's day and the day after it: kept, as the act pipeline's own sweep keeps it.
    await runScheduled(Date.parse(`${utcDay(actedAt)}T23:59:00Z`) + DAY_MS);
    expect(await budgetRows()).toBe(1);

    const jobs = await completedJobs(Date.parse(`${utcDay(actedAt)}T00:00:00Z`) + 2 * DAY_MS + 60_000);
    expect(jobs?.["inboxPruning"]).toMatchObject({ actBudget: counted });
    expect(await budgetRows()).toBe(0);
  });

  it("replaces the acting user's id in a sender-policy change after a year, and keeps the change", async () => {
    const org = freshOrganization();
    const localPart = `policy-${crypto.randomUUID().slice(0, 8)}`;
    const address = `${localPart}@example.test`;
    // A long retention period, so the released message outlives the actor's period.
    const inboxId = inboxIdOf(await org.createInbox(localPart, { retentionDays: 730 }));
    const released = await deliverRaw(address, plainMail(address, "Held", "Body"));
    const changedAt = Date.now();
    expect(await org.as({ actorUserId: "policy-editor" }).addAllowlistEntries(inboxId, [SENDER])).toEqual({ ok: true });
    const change = async () => (await inboxStub(env, inboxId).getMessage(released))?.release?.policy_change;
    const before = await change();
    expect(before).toMatchObject({ actor_user_id: "policy-editor", change: { kind: "add", entries: [SENDER] } });

    await runScheduled(changedAt + 364 * DAY_MS);
    expect(await change()).toEqual(before);

    const jobs = await completedJobs(changedAt + 365 * DAY_MS + 60_000);
    expect(jobs?.["inboxPruning"]).toMatchObject({ policyChangeActingUsers: counted });
    expect(await change()).toEqual({ ...before, actor_user_id: REMOVED_ACTING_USER });
  });
});

describe("control-plane pruning", () => {
  it("keeps the control audit for a year after each call", async () => {
    const org = freshOrganization();
    const calledAt = Date.now();
    inboxIdOf(await org.createInbox(`audited-${crypto.randomUUID().slice(0, 8)}`));
    const audit = async () => {
      const result = await env.PROVISIONING.listControlAudit(contextFor(org.organizationId), { schemaVersion: 1, method: "createInbox" });
      if (!result.ok) throw new Error(result.error.code);
      return result.entries.map(({ method }) => method);
    };
    expect(await audit()).toEqual(["createInbox"]);

    await runScheduled(calledAt + 364 * DAY_MS);
    expect(await audit()).toEqual(["createInbox"]);

    const jobs = await completedJobs(calledAt + 365 * DAY_MS + 60_000);
    expect(jobs?.["controlPlaneRetention"]).toMatchObject({ controlAudit: counted });
    expect(await audit()).toEqual([]);
  });

  it("keeps dead letters for 14 days after they arrive", async () => {
    const r2Key = `${crypto.randomUUID()}/${crypto.randomUUID()}/raw.eml`;
    const arrivedAt = Date.now();
    const batch = createMessageBatch(env.DEAD_LETTER_QUEUE, [
      { id: crypto.randomUUID(), timestamp: new Date(arrivedAt), attempts: 4, body: { inboxId: "dead", r2Key } },
    ]);
    await worker.queue(batch as MessageBatch<never>, env);
    const deadLetters = async () => (await env.CONTROL.prepare("SELECT count(*) AS n FROM dead_letters WHERE body ->> 'r2Key' = ?")
      .bind(r2Key).first<{ n: number }>())!.n;
    expect(await deadLetters()).toBe(1);

    await runScheduled(arrivedAt + 13 * DAY_MS);
    expect(await deadLetters()).toBe(1);

    const jobs = await completedJobs(arrivedAt + 14 * DAY_MS + 60_000);
    expect(jobs?.["controlPlaneRetention"]).toMatchObject({ deadLetters: counted });
    expect(await deadLetters()).toBe(0);
  });

  it("anonymises deleted principals and ended credentials a year on, keeping their ids", async () => {
    const org = freshOrganization();
    const deleted = ok(await org.createPrincipal("Invoice bot", { description: "Reads invoices" })).principal.principalId;
    const revokedKey = ok(await org.issueCredential(deleted, { label: "main" })).credential.keyId;
    const live = ok(await org.createPrincipal("Triage bot", { description: "Sorts mail" })).principal.principalId;
    const expiringKey = ok(await org.issueCredential(live, { label: "short", ttlDays: 1 })).credential.keyId;
    const endedAt = Date.now();
    // Deleting a principal revokes its credentials.
    ok(await org.deletePrincipal(deleted));

    const principals = async () => Object.fromEntries(ok(await org.listPrincipals({ includeDeleted: true })).principals
      .map(({ principalId, name, description }) => [principalId, { name, description }]));
    const labels = async () => Object.fromEntries((await Promise.all([deleted, live].map(async (principalId) =>
      ok(await org.listCredentials(principalId)).credentials))).flat().map(({ keyId, label }) => [keyId, label]));
    const hashCleared = async (keyId: string) => (await env.CONTROL
      .prepare("SELECT token_hash = zeroblob(32) AS cleared FROM credentials WHERE key_id = ?").bind(keyId)
      .first<{ cleared: number }>())!.cleared === 1;
    const named = {
      [deleted]: { name: "Invoice bot", description: "Reads invoices" },
      [live]: { name: "Triage bot", description: "Sorts mail" },
    };

    await runScheduled(endedAt + 364 * DAY_MS);
    expect(await principals()).toEqual(named);
    expect(await labels()).toEqual({ [revokedKey]: "main", [expiringKey]: "short" });
    expect(await hashCleared(revokedKey)).toBe(false);

    const jobs = await completedJobs(endedAt + 365 * DAY_MS + 60_000);
    expect(jobs?.["controlPlaneRetention"]).toMatchObject({ principals: counted, credentials: counted });
    expect(await principals()).toEqual({ ...named, [deleted]: { name: "", description: null } });
    // The expiring credential ended a day after the others.
    expect(await labels()).toEqual({ [revokedKey]: null, [expiringKey]: "short" });
    expect(await hashCleared(revokedKey)).toBe(true);
    expect(await hashCleared(expiringKey)).toBe(false);

    await runScheduled(endedAt + 366 * DAY_MS + 60_000);
    expect(await principals()).toEqual({ ...named, [deleted]: { name: "", description: null } });
    expect(await labels()).toEqual({ [revokedKey]: null, [expiringKey]: null });
    expect(await hashCleared(expiringKey)).toBe(true);
    // Younger audit rows (the listings above) still name the anonymised principal, and its id still resolves.
    const audit = ok(await env.PROVISIONING.listControlAudit(contextFor(org.organizationId), { schemaVersion: 1, targetId: deleted }));
    expect(audit.entries.length).toBeGreaterThan(0);
    expect(Object.keys(await principals())).toContain(deleted);
  });

  it("deletes raw mail the sweep gave up on 14 days after arrival, unless it was stored after all", async () => {
    const org = freshOrganization();
    const localPart = `orphan-${crypto.randomUUID().slice(0, 8)}`;
    const to = `${localPart}@example.test`;
    const inboxId = await createAllowlistedInbox(org, localPart);
    const arrivedAt = Date.now();
    const orphan = (await accept(to, authenticatedMime(to, "Never stored", "hello"))).sent[0]!;
    const late = (await accept(to, authenticatedMime(to, "Stored late", "hello"))).sent[0]!;
    // Nothing consumes what the sweep re-enqueues: after three tries an hour apart, it gives up on both.
    const { testEnv } = captureEnqueuedMail();
    for (const hour of [1, 2, 3, 4]) await runScheduled(arrivedAt + hour * HOUR_MS + 1000, testEnv);
    // One is stored after all, by a delivery that came late.
    expect((await consume(late)).explicitAcks).toHaveLength(1);
    const raw = async (r2Key: string) => (await env.MAIL.head(r2Key)) !== null;

    // Past the sweep's own week, a younger orphan stays.
    await runScheduled(arrivedAt + 13 * DAY_MS, testEnv);
    expect(await raw(orphan.r2Key)).toBe(true);

    const jobs = await completedJobs(arrivedAt + 14 * DAY_MS + 60_000, testEnv);
    expect(jobs?.["controlPlaneRetention"]).toMatchObject({ orphanedRawMail: counted });
    expect(await raw(orphan.r2Key)).toBe(false);
    expect(await raw(late.r2Key)).toBe(true);
    expect(await inboxStub(env, inboxId).getMessage(messageIdFromRawKey(late.r2Key)!)).toMatchObject({ state: "delivered" });
  });
});
