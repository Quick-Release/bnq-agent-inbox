import { Effect } from "effect";
import {
  abandonedInboxes, ControlLayer, deleteInbox, liveInboxIds, overQuotaInboxes, publishInboxQuota, unpurgedInboxIds, type AuditRow,
} from "./control.ts";
import type { Env } from "./env.ts";
import { startInboxDeletion } from "./inbox-deletion.ts";
import { inboxStub } from "./inbox-do.ts";
import { log } from "./log.ts";
import { reconcileRawMail } from "./reconcile.ts";

/** Clears or keeps each over-quota state against the configured quota (ADR 0005, #11). */
const refreshInboxQuotas = async (env: Env): Promise<void> => {
  const inboxes = await Effect.runPromise(overQuotaInboxes.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  for (const { id, quota_revision } of inboxes) {
    try {
      const quota = await inboxStub(env, id).refreshQuota(env.INGESTION_LIMITS.storageQuota);
      await publishInboxQuota(env.CONTROL, id, quota_revision, quota);
    } catch (error) {
      log("quota.refresh-inbox-failed", { inboxId: id, error: String(error) });
    }
  }
};

/**
 * One DO call per active or paused inbox (pausing stops intake only, ADR
 * 0005); each inbox's alarm deletes the R2 content.
 */
const expireQuarantine = async (now: number, env: Env): Promise<void> => {
  const inboxIds = await Effect.runPromise(liveInboxIds.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  for (const inboxId of inboxIds) {
    try {
      await inboxStub(env, inboxId).expireQuarantine(now, env.INGESTION_LIMITS.quarantineExpirySeconds);
    } catch (error) {
      log("quarantine.expiry-inbox-failed", { inboxId, error: String(error) });
    }
  }
};

/**
 * A create left half-done this long is abandoned: a createInbox retry with
 * the same request id comes within minutes, if at all.
 */
export const ABANDONED_CREATE_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes half-created inboxes nobody finished (ADR 0005), as `deleteInbox`
 * would: the address becomes a tombstone and the inbox stops counting toward
 * the organization's limits. The deletion Workflow then purges whatever the
 * failed create left in the Durable Object.
 */
const abandonHalfCreatedInboxes = async (now: number, env: Env): Promise<void> => {
  const control = ControlLayer(env.CONTROL);
  const inboxes = await Effect.runPromise(abandonedInboxes(now - ABANDONED_CREATE_AFTER_MS).pipe(Effect.provide(control)));
  for (const { id, organization_id } of inboxes) {
    try {
      await Effect.runPromise(deleteInbox(id, now, abandonAudit(organization_id, id, now)).pipe(Effect.provide(control)));
      log("inbox.create-abandoned", { inboxId: id });
    } catch (error) {
      log("inbox.abandon-failed", { inboxId: id, error: String(error) });
    }
  }
};

/** Starts the deletion Workflow for any deleted inbox not yet purged whose run never started or failed (ADR 0005). */
const resumeDeletions = async (env: Env): Promise<void> => {
  const inboxIds = await Effect.runPromise(unpurgedInboxIds.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  for (const inboxId of inboxIds) {
    try {
      const outcome = await startInboxDeletion(env, inboxId);
      if (outcome !== "existing") log("inbox.deletion-resumed", { inboxId, outcome });
    } catch (error) {
      log("inbox.deletion-resume-failed", { inboxId, error: String(error) });
    }
  }
};

const abandonAudit = (organizationId: string, inboxId: string, at: number): AuditRow => ({
  at,
  organizationId,
  actorUserId: null,
  actorRole: null,
  impersonating: null,
  caller: "scheduled",
  requestId: null,
  traceId: null,
  correlationId: null,
  method: "abandonCreate",
  targetType: "inbox",
  targetId: inboxId,
  outcome: "ok",
  details: null,
});

/**
 * The jobs share one run's subrequest budget, so the cheapest and most urgent
 * goes first: the quota refresh is what lets a blocked inbox accept mail again.
 */
export const handleScheduled = async (now: number, env: Env): Promise<void> => {
  await refreshInboxQuotas(env).catch((error) => log("quota.refresh-failed", { error: String(error) }));
  await reconcileRawMail(now, env).catch((error) => log("reconcile.failed", { error: String(error) }));
  await expireQuarantine(now, env).catch((error) => log("quarantine.expiry-failed", { error: String(error) }));
  await abandonHalfCreatedInboxes(now, env).catch((error) => log("inbox.abandon-run-failed", { error: String(error) }));
  await resumeDeletions(env).catch((error) => log("inbox.deletion-resume-run-failed", { error: String(error) }));
};
