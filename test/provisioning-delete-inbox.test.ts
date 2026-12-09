/**
 * Deleting an inbox (ADR 0005): `deleteInbox` over the real binding, the
 * deletion Workflow observed through the pool's Workflow introspection, mail
 * through `email()` and `queue()`, agents through `fetch`, and the scheduled
 * run's restarts and abandoned creates through `scheduled()`.
 */
import { createExecutionContext, createMessageBatch, createScheduledController, env, introspectWorkflow, introspectWorkflowInstance, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { ProvisioningResult } from "../src/contract/provisioning.ts";
import type { Env } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { messageIdFromRawKey, messagePrefix } from "../src/mail-keys.ts";
import { ProvisioningEntrypoint } from "../src/provisioning.ts";
import { ABANDONED_CREATE_AFTER_MS } from "../src/scheduled.ts";
import { accept, authenticatedMime, consume, createAllowlistedInbox, deliver, inboxIdOf } from "./mail-test-helpers.ts";
import { contextFor, forbidden, notFound, organization, TEST_PURPOSE, type TestOrganization } from "./provisioning-test-helpers.ts";

const NOT_PROVISIONED = /inbox not provisioned/;

const ok = <R extends ProvisioningResult<object>>(result: R): Extract<R, { readonly ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result as Extract<R, { readonly ok: true }>;
};

const HOUR_MS = 60 * 60 * 1000;

/** A Workflow binding that is down: no deletion run can start. */
const unstartable = {
  create: () => Promise.reject(new Error("workflows down")),
  get: () => Promise.reject(new Error("workflows down")),
} as unknown as Env["INBOX_DELETION"];

const freshOrganization = () => organization(`org-${crypto.randomUUID()}`);
const freshLocalPart = (stem: string) => `${stem}-${crypto.randomUUID().slice(0, 8)}`;

const inboxRow = (inboxId: string) =>
  env.CONTROL.prepare("SELECT status, deleted_at, purged_at FROM inboxes WHERE id = ?").bind(inboxId)
    .first<{ status: string; deleted_at: number | null; purged_at: number | null }>();

const auditRows = (inboxId: string) =>
  env.CONTROL.prepare("SELECT caller, method, outcome, details FROM control_audit WHERE target_id = ? AND method IN ('deleteInbox', 'purgeInbox', 'abandonCreate') ORDER BY id")
    .bind(inboxId).all<{ caller: string; method: string; outcome: string; details: string | null }>().then(({ results }) => results);

/** Everything the inbox's Durable Object has written: user tables and the alarm. */
const storedState = (inboxId: string) =>
  runInDurableObject(env.INBOX.getByName(inboxId), async (_instance, state) => ({
    tables: state.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    ).toArray().map(({ name }) => name),
    alarm: await state.storage.getAlarm(),
  }));

/** A dead letter as the dead-letter consumer records it: the queued pointer as JSON. */
const deadLetter = (inboxId: string) =>
  env.CONTROL.prepare("INSERT INTO dead_letters (queue, body, attempts, received_at) VALUES ('ingest-dlq', ?, 3, ?)").bind(JSON.stringify({
    inboxId, localPart: "x", r2Key: `${inboxId}/m/raw.eml`, envelopeFrom: "a@example.test", envelopeTo: "x@example.test", rawSize: 1, receivedAt: Date.now(),
  }), Date.now());

/** Which of the two inboxes still have dead letters. */
const deadLetterInboxes = async ([first, second]: readonly [string, string]) => {
  const { results } = await env.CONTROL.prepare("SELECT DISTINCT json_extract(body, '$.inboxId') AS inbox_id FROM dead_letters WHERE json_extract(body, '$.inboxId') IN (?, ?)")
    .bind(first, second).all<{ inbox_id: string }>();
  return [first, second].filter((id) => results.some(({ inbox_id }) => inbox_id === id));
};

const ledgerEntries = (inboxId: string) =>
  env.CONTROL.prepare("SELECT at, organization_id, kind, message_ids FROM erasure_ledger WHERE inbox_id = ? ORDER BY id").bind(inboxId)
    .all().then(({ results }) => results);

const agentInboxes = async (token: string) => {
  const response = await exports.default.fetch(new Request("https://agents.example.test/v1/inboxes", {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": crypto.randomUUID() },
  }));
  return { status: response.status, body: await response.json<{ inboxes: ReadonlyArray<{ id: string }> }>() };
};

const agentWithGrant = async (org: TestOrganization, inboxId: string) => {
  const principalId = ok(await org.createPrincipal("agent")).principal.principalId;
  const { token, credential } = ok(await org.issueCredential(principalId));
  ok(await org.setGrant(principalId, inboxId, ["read", "act"]));
  return { principalId, token, keyId: credential.keyId };
};

/** Watches the deletion Workflow of one inbox with its sleeps skipped, so a test sees the whole run. */
const watchDeletion = async (inboxId: string) => {
  const instance = await introspectWorkflowInstance(env.INBOX_DELETION, inboxId);
  await instance.modify(async (m) => {
    await m.disableSleeps();
  });
  return instance;
};

/** An entrypoint whose environment is changed, as when a binding is down. */
const entrypointWith = (changes: Partial<Env>) =>
  new ProvisioningEntrypoint(Object.assign(createExecutionContext(), { props: { caller: "banquinha-dashboard" } }), { ...env, ...changes });

describe("deleteInbox", () => {
  it("refuses mail, tombstones the address for good and cuts agents off at once; principals and credentials stay", async () => {
    const org = freshOrganization();
    const other = freshOrganization();
    const localPart = freshLocalPart("deleted");
    const to = `${localPart}@example.test`;
    const inboxId = await createAllowlistedInbox(org, localPart);
    const kept = inboxIdOf(await org.createInbox(freshLocalPart("kept")));
    const agent = await agentWithGrant(org, inboxId);
    ok(await org.setGrant(agent.principalId, kept, ["read"]));
    expect((await agentInboxes(agent.token)).body.inboxes).toHaveLength(2);
    await using deletion = await watchDeletion(inboxId);

    const before = Date.now();
    const deleted = ok(await org.deleteInbox(inboxId));
    expect(deleted).toEqual({ ok: true, inboxId, deletedAt: expect.any(Number) });
    expect(deleted.deletedAt).toBeGreaterThanOrEqual(before);

    const { rejected, sent } = await accept(to, authenticatedMime(to, "After delete", "hi"));
    expect(rejected).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(ok(await org.getInbox(inboxId)).inbox).toMatchObject({ inboxId, status: "deleted", deletedAt: deleted.deletedAt });
    expect(ok(await org.listInboxes()).inboxes.map((inbox) => inbox.inboxId)).toEqual([kept]);
    expect(ok(await org.listInboxes({ includeDeleted: true })).inboxes.map((inbox) => inbox.inboxId)).toEqual([inboxId, kept]);

    // The agent keeps its other inbox and its credential; the deleted inbox's grant is gone.
    expect(await agentInboxes(agent.token)).toMatchObject({ status: 200, body: { inboxes: [{ id: kept }] } });
    expect(ok(await org.listGrants({ inboxId: kept })).grants).toHaveLength(1);
    expect(ok(await org.listPrincipals()).principals.map((p) => p.principalId)).toEqual([agent.principalId]);
    expect(ok(await org.listCredentials(agent.principalId)).credentials).toMatchObject([{ keyId: agent.keyId, revokedAt: null }]);
    expect((await env.CONTROL.prepare("SELECT count(*) AS n FROM grants WHERE inbox_id = ?").bind(inboxId).first<{ n: number }>())!.n).toBe(0);

    // Never again, not even for the same organization.
    for (const client of [org, other]) {
      expect(await client.createInbox(localPart)).toEqual({ ok: false, error: { code: "address_unavailable", message: "address is taken", reason: "taken" } });
      expect(await client.isAddressAvailable(localPart)).toEqual({ ok: true, available: false, reason: "taken" });
    }
    expect(await env.CONTROL.prepare("SELECT tombstoned_at FROM addresses WHERE local_part = ?").bind(localPart).first())
      .toEqual({ tombstoned_at: deleted.deletedAt });

    expect((await auditRows(inboxId)).filter((row) => row.method === "deleteInbox")).toEqual([{
      caller: "banquinha-dashboard",
      method: "deleteInbox",
      outcome: "ok",
      details: JSON.stringify({ localPart, previousStatus: "active", grantsRemoved: 1 }),
    }]);
    await deletion.waitForStatus("complete");
  });

  it("purges R2 across several list pages, the Durable Object and the control records, then sets purged_at", async () => {
    const org = freshOrganization();
    const localPart = freshLocalPart("purged");
    const to = `${localPart}@example.test`;
    const inboxId = await createAllowlistedInbox(org, localPart);
    const neighbour = inboxIdOf(await org.createInbox(freshLocalPart("neighbour")));
    expect(await deliver(to, authenticatedMime(to, "Stored", "hi"))).toEqual({ rejected: [], retried: false });
    // More objects than one R2 list page holds (1,000).
    const extra = Array.from({ length: 2_100 }, (_, n) => `${inboxId}/0000-${String(n).padStart(5, "0")}/raw.eml`);
    for (let i = 0; i < extra.length; i += 100) await Promise.all(extra.slice(i, i + 100).map((key) => env.MAIL.put(key, "x")));
    await env.MAIL.put(`${neighbour}/keep/raw.eml`, "x");
    // A raw key the reconciliation sweep had re-enqueued, and one of the neighbour's.
    await env.CONTROL.batch([
      env.CONTROL.prepare("INSERT INTO reconciliation_attempts (r2_key, attempts, last_attempt_at) VALUES (?, 1, ?)").bind(`${inboxId}/m/raw.eml`, Date.now()),
      env.CONTROL.prepare("INSERT INTO reconciliation_attempts (r2_key, attempts, last_attempt_at) VALUES (?, 1, ?)").bind(`${neighbour}/m/raw.eml`, Date.now()),
      // Dead letters of the inbox and of its neighbour, as the dead-letter consumer records them.
      deadLetter(inboxId),
      deadLetter(inboxId),
      deadLetter(neighbour),
    ]);
    const stored = (await env.MAIL.list({ prefix: `${inboxId}/`, limit: 1000 }));
    expect(stored.truncated).toBe(true);
    await using deletion = await watchDeletion(inboxId);

    ok(await org.deleteInbox(inboxId));
    await deletion.waitForStatus("complete");

    expect(await deletion.getOutput()).toEqual({ objectsDeleted: 2_101, lateObjectsDeleted: 0 });
    expect(await deletion.waitForStepResult({ name: "delete mail page", index: 1 })).toEqual({ deleted: 1000, more: true });
    expect(await deletion.waitForStepResult({ name: "delete mail page", index: 3 })).toEqual({ deleted: 101, more: false });
    expect((await env.MAIL.list({ prefix: `${inboxId}/` })).objects).toEqual([]);
    expect(await env.MAIL.head(`${neighbour}/keep/raw.eml`)).not.toBeNull();
    expect((await env.CONTROL.prepare("SELECT r2_key FROM reconciliation_attempts WHERE r2_key IN (?, ?)")
      .bind(`${inboxId}/m/raw.eml`, `${neighbour}/m/raw.eml`).all()).results).toEqual([{ r2_key: `${neighbour}/m/raw.eml` }]);

    const row = (await inboxRow(inboxId))!;
    expect(row).toMatchObject({ status: "deleted", purged_at: expect.any(Number) });
    expect(row.purged_at!).toBeGreaterThanOrEqual(row.deleted_at!);
    // Banquinha's confirmation: the purge time, and only the tombstoned address left.
    expect(ok(await org.getInbox(inboxId)).inbox).toMatchObject({ status: "deleted", purpose: "", deletedAt: row.deleted_at, purgedAt: row.purged_at });
    // The text itself is gone from D1, not only hidden.
    expect(await env.CONTROL.prepare("SELECT purpose FROM inboxes WHERE id = ?").bind(inboxId).first()).toEqual({ purpose: "" });
    expect(ok(await org.getInbox(neighbour)).inbox.purpose).toBe(TEST_PURPOSE);
    expect(ok(await org.getInbox(neighbour)).inbox).not.toHaveProperty("purgedAt");
    expect(await deadLetterInboxes([inboxId, neighbour])).toEqual([neighbour]);
    expect(await ledgerEntries(inboxId)).toEqual([
      { at: row.purged_at, organization_id: org.organizationId, kind: "inbox", message_ids: "[]" },
    ]);
    expect((await auditRows(inboxId)).map(({ caller, method, details }) => ({ caller, method, details }))).toEqual([
      { caller: "banquinha-dashboard", method: "deleteInbox", details: expect.any(String) },
      { caller: "inbox-deletion", method: "purgeInbox", details: JSON.stringify({ objectsDeleted: 2_101 }) },
    ]);

    // The Durable Object is empty and refuses a stray call without coming back to life.
    await expect(inboxStub(env, inboxId).getSenderPolicy()).rejects.toThrow(NOT_PROVISIONED);
    expect(await storedState(inboxId)).toEqual({ tables: [], alarm: null });
    // Policy calls answer the deleted state, never `unavailable` (which a caller would retry).
    const inboxDeleted = { ok: false, error: { code: "invalid_state", message: "inbox is deleted" } };
    expect(await org.getSenderPolicy(inboxId)).toEqual(inboxDeleted);
    expect(await org.setPolicyMode(inboxId, "any_authenticated")).toEqual(inboxDeleted);
    expect(await org.addAllowlistEntries(inboxId, ["a@example.test"])).toEqual(inboxDeleted);
    expect(await org.removeAllowlistEntries(inboxId, ["a@example.test"])).toEqual(inboxDeleted);
    expect(await org.listQuarantine(inboxId)).toEqual(inboxDeleted);
    expect(ok(await org.getSenderPolicy(neighbour))).toMatchObject({ mode: "allowlist" });
  }, 30_000);

  it("drops a dead letter that arrives after the purge, and still records one for an inbox not deleted", async () => {
    const org = freshOrganization();
    const [gone, kept] = [freshLocalPart("late-dlq"), freshLocalPart("kept-dlq")];
    const goneId = await createAllowlistedInbox(org, gone);
    const keptId = await createAllowlistedInbox(org, kept);
    const pointerTo = async (localPart: string) => {
      const to = `${localPart}@example.test`;
      return (await accept(to, authenticatedMime(to, "Late", "hello"))).sent[0]!;
    };
    const [late, live] = [await pointerTo(gone), await pointerTo(kept)];
    await using deletion = await introspectWorkflowInstance(env.INBOX_DELETION, goneId);
    await deletion.modify(async (m) => {
      await m.disableSleeps();
    });
    ok(await org.deleteInbox(goneId));
    await deletion.waitForStatus("complete");
    expect((await inboxRow(goneId))!.purged_at).not.toBeNull();

    const batch = createMessageBatch(env.DEAD_LETTER_QUEUE, [late, live].map((body) =>
      ({ id: crypto.randomUUID(), timestamp: new Date(), attempts: 4, body })));
    await worker.queue(batch, env);

    // The purge is not undone: no envelope addresses come back for the deleted inbox.
    expect(await deadLetterInboxes([goneId, keptId])).toEqual([keptId]);
  });

  it("is repeatable: a second call returns the same result and starts no second run", async () => {
    const org = freshOrganization();
    const inboxId = inboxIdOf(await org.createInbox(freshLocalPart("twice")));
    await using workflows = await introspectWorkflow(env.INBOX_DELETION);
    await workflows.modifyAll(async (m) => {
      await m.disableSleeps();
    });

    const first = ok(await org.deleteInbox(inboxId));
    const second = ok(await org.deleteInbox(inboxId));
    expect(second).toEqual(first);
    const instances = await workflows.get();
    expect(instances).toHaveLength(1);
    await instances[0]!.waitForStatus("complete");
    // Once purged, a repeat still answers the same and starts nothing.
    expect(await org.deleteInbox(inboxId)).toEqual(first);
    expect(await workflows.get()).toHaveLength(1);

    expect((await auditRows(inboxId)).filter((row) => row.method === "deleteInbox").map(({ outcome, details }) => ({ outcome, details }))).toEqual([
      { outcome: "ok", details: expect.stringContaining('"previousStatus":"active"') },
      { outcome: "ok", details: expect.stringContaining('"repeated":true') },
      { outcome: "ok", details: expect.stringContaining('"repeated":true') },
    ]);
  });

  it("is a write: not_found for another organization's or a missing inbox, forbidden for readers and impersonation", async () => {
    const org = freshOrganization();
    const inboxId = inboxIdOf(await org.createInbox(freshLocalPart("guarded")));
    expect(await freshOrganization().deleteInbox(inboxId)).toEqual(notFound);
    expect(await org.deleteInbox(crypto.randomUUID())).toEqual(notFound);
    expect(await org.as({ actorRole: "member" }).deleteInbox(inboxId)).toEqual(forbidden());
    expect(await org.as({ impersonating: true }).deleteInbox(inboxId)).toEqual(forbidden("impersonated sessions cannot make changes"));
    expect((await inboxRow(inboxId))!.status).toBe("active");
    // Refused before the target is read, so only the other organization's attempt names the inbox.
    expect((await auditRows(inboxId)).map((row) => row.outcome)).toEqual(["not_found"]);
  });

  it("leaves no R2 objects for mail in flight when the inbox is deleted", async () => {
    const org = freshOrganization();
    const localPart = freshLocalPart("in-flight");
    const to = `${localPart}@example.test`;
    const inboxId = await createAllowlistedInbox(org, localPart);
    const { sent } = await accept(to, authenticatedMime(to, "In flight", "hi"));
    const pointer = sent[0]!;
    const prefix = messagePrefix(inboxId, messageIdFromRawKey(pointer.r2Key)!);
    expect((await env.MAIL.list({ prefix })).objects).toHaveLength(1);
    // Sleeps kept: the run waits after marking the Durable Object deleting.
    await using deletion = await introspectWorkflowInstance(env.INBOX_DELETION, inboxId);

    ok(await org.deleteInbox(inboxId));
    await deletion.waitForStepResult({ name: "mark durable object deleting" });
    expect((await consume(pointer)).explicitAcks).toHaveLength(1);

    expect((await env.MAIL.list({ prefix: `${inboxId}/` })).objects).toEqual([]);
  });
});

describe("scheduled run and deletions", () => {
  it("starts the Workflow of a deleted inbox whose run never started", async () => {
    const org = freshOrganization();
    const inboxId = inboxIdOf(await org.createInbox(freshLocalPart("restart")));
    await env.MAIL.put(`${inboxId}/m/raw.eml`, "x");
    const deleted = await entrypointWith({ INBOX_DELETION: unstartable }).deleteInbox(contextFor(org.organizationId), { schemaVersion: 1, inboxId });
    expect(deleted).toMatchObject({ ok: true, inboxId });
    expect(await inboxRow(inboxId)).toMatchObject({ status: "deleted", purged_at: null });
    await using deletion = await watchDeletion(inboxId);

    await worker.scheduled(createScheduledController({ scheduledTime: Date.now() }), env);
    await deletion.waitForStatus("complete");

    expect((await inboxRow(inboxId))!.purged_at).not.toBeNull();
    expect((await env.MAIL.list({ prefix: `${inboxId}/` })).objects).toEqual([]);
  });

  it("logs inbox.deletion-overdue once per run for a deletion still unpurged 6 hours on, and none once purged", async () => {
    const org = freshOrganization();
    const inboxId = inboxIdOf(await org.createInbox(freshLocalPart("overdue")));
    const workflowsDown = { ...env, INBOX_DELETION: unstartable };
    const { deletedAt } = ok(await entrypointWith({ INBOX_DELETION: unstartable }).deleteInbox(contextFor(org.organizationId), { schemaVersion: 1, inboxId }));
    const overdueAt = deletedAt + env.RETENTION_LIMITS.purgeOverdueHours * HOUR_MS;
    expect(env.RETENTION_LIMITS.purgeOverdueHours).toBe(6);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const overdue = () => errors.mock.calls.map(([entry]) => entry as { event: string; inboxId?: string })
      .filter(({ event, inboxId: id }) => event === "inbox.deletion-overdue" && id === inboxId);
    try {
      // Not yet 6 hours: the Workflow may still be at work.
      await worker.scheduled(createScheduledController({ scheduledTime: overdueAt - 1 }), workflowsDown);
      expect(overdue()).toEqual([]);

      await worker.scheduled(createScheduledController({ scheduledTime: overdueAt }), workflowsDown);
      expect(overdue()).toEqual([{ event: "inbox.deletion-overdue", inboxId, deletedAt }]);
      await worker.scheduled(createScheduledController({ scheduledTime: overdueAt + HOUR_MS }), workflowsDown);
      expect(overdue()).toHaveLength(2);

      // The next run restarts the Workflow, which purges the inbox: no more alerts.
      await using deletion = await watchDeletion(inboxId);
      await worker.scheduled(createScheduledController({ scheduledTime: overdueAt + 2 * HOUR_MS }), env);
      await deletion.waitForStatus("complete");
      expect((await inboxRow(inboxId))!.purged_at).not.toBeNull();
      errors.mockClear();
      await worker.scheduled(createScheduledController({ scheduledTime: overdueAt + 3 * HOUR_MS }), env);
      expect(overdue()).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  it("abandons a create left half-done for a day: the address becomes a tombstone and the inbox stops counting", async () => {
    const org = freshOrganization();
    const localPart = freshLocalPart("abandoned");
    const ctx = contextFor(org.organizationId);
    const input = { schemaVersion: 1 as const, localPart, purpose: TEST_PURPOSE };
    const failing = entrypointWith({
      INBOX: {
        idFromName: (name: string) => env.INBOX.idFromName(name),
        get: () => ({ initialise: () => Promise.reject(new Error("storage down")) }),
      } as unknown as Env["INBOX"],
    });
    expect(await failing.createInbox(ctx, input)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const { id: inboxId, created_at } = (await env.CONTROL.prepare("SELECT id, created_at FROM inboxes WHERE organization_id = ?")
      .bind(org.organizationId).first<{ id: string; created_at: number }>())!;
    // The failed initialise left tables but no provisioned marker.
    await runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) => {
      state.storage.sql.exec("CREATE TABLE leftover (x)");
    });

    // Younger than a day: still waiting for its retry.
    await worker.scheduled(createScheduledController({ scheduledTime: created_at + ABANDONED_CREATE_AFTER_MS - 1 }), env);
    expect(await inboxRow(inboxId)).toMatchObject({ status: "active", deleted_at: null });

    await using deletion = await watchDeletion(inboxId);
    const later = created_at + ABANDONED_CREATE_AFTER_MS + 1;
    await worker.scheduled(createScheduledController({ scheduledTime: later }), env);
    await deletion.waitForStatus("complete");

    expect(await inboxRow(inboxId)).toEqual({ status: "deleted", deleted_at: later, purged_at: expect.any(Number) });
    expect(await storedState(inboxId)).toEqual({ tables: [], alarm: null });
    expect((await auditRows(inboxId)).map(({ caller, method, outcome }) => ({ caller, method, outcome }))).toEqual([
      { caller: "scheduled", method: "abandonCreate", outcome: "ok" },
      { caller: "inbox-deletion", method: "purgeInbox", outcome: "ok" },
    ]);
    // Hidden as before, its retry refused, its address never reused, and it no longer counts as live.
    expect(await org.getInbox(inboxId)).toEqual(notFound);
    expect(await org.deleteInbox(inboxId)).toEqual(notFound);
    expect(await env.PROVISIONING.createInbox(ctx, input)).toEqual({
      ok: false, error: { code: "invalid_state", message: "this create was abandoned and its address can no longer be used" },
    });
    await expect(inboxStub(env, inboxId).getSenderPolicy()).rejects.toThrow(NOT_PROVISIONED);
    expect(await org.isAddressAvailable(localPart)).toEqual({ ok: true, available: false, reason: "taken" });
    expect((await env.CONTROL.prepare("SELECT count(*) AS n FROM inboxes WHERE organization_id = ? AND status != 'deleted'")
      .bind(org.organizationId).first<{ n: number }>())!.n).toBe(0);
  });
  it("purges the Durable Object when a create retry initialises it after the abandoned inbox was purged", async () => {
    const org = freshOrganization();
    const ctx = contextFor(org.organizationId);
    const input = { schemaVersion: 1 as const, localPart: freshLocalPart("raced"), purpose: TEST_PURPOSE };
    const failing = entrypointWith({
      INBOX: {
        idFromName: (name: string) => env.INBOX.idFromName(name),
        get: () => ({ initialise: () => Promise.reject(new Error("storage down")) }),
      } as unknown as Env["INBOX"],
    });
    expect(await failing.createInbox(ctx, input)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const { id: inboxId, created_at } = (await env.CONTROL.prepare("SELECT id, created_at FROM inboxes WHERE organization_id = ?")
      .bind(org.organizationId).first<{ id: string; created_at: number }>())!;

    // The retry reads the inbox as half-created; before its initialise() lands,
    // the scheduled run abandons the create and the Workflow purges it.
    const racing = entrypointWith({
      INBOX: {
        idFromName: (name: string) => env.INBOX.idFromName(name),
        get: (id: DurableObjectId) => {
          const real = env.INBOX.get(id);
          return new Proxy(real, {
            get: (target, key) => key === "initialise"
              ? async (...args: Parameters<typeof real.initialise>) => {
                await using deletion = await watchDeletion(inboxId);
                await worker.scheduled(createScheduledController({ scheduledTime: created_at + ABANDONED_CREATE_AFTER_MS + 1 }), env);
                await deletion.waitForStatus("complete");
                return target.initialise(...args);
              }
              : Reflect.get(target, key),
          });
        },
      } as unknown as Env["INBOX"],
    });
    expect(await racing.createInbox(ctx, input)).toEqual({
      ok: false, error: { code: "invalid_state", message: "this create was abandoned and its address can no longer be used" },
    });

    expect((await inboxRow(inboxId))!.purged_at).not.toBeNull();
    expect(await storedState(inboxId)).toEqual({ tables: [], alarm: null });
    await expect(inboxStub(env, inboxId).getSenderPolicy()).rejects.toThrow(NOT_PROVISIONED);
  });
});
