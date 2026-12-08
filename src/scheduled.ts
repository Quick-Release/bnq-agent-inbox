import { Effect } from "effect";
import {
  abandonedInboxes, ControlLayer, deleteInbox, liveInboxIds, overQuotaInboxes, publishInboxQuota, unpurgedInboxIds, type AuditRow,
} from "./control.ts";
import type { Env } from "./env.ts";
import { startInboxDeletion } from "./inbox-deletion.ts";
import { inboxStub } from "./inbox-do.ts";
import { log, loggedError } from "./log.ts";
import { reconcileRawMail } from "./reconcile.ts";

/** Clears or keeps each over-quota state against the configured quota (ADR 0005, #11). */
const refreshInboxQuotas = async (env: Env): Promise<number> => {
  const inboxes = await Effect.runPromise(overQuotaInboxes.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  let refreshed = 0;
  for (const { id, quota_revision } of inboxes) {
    try {
      const quota = await inboxStub(env, id).refreshQuota(env.INGESTION_LIMITS.storageQuota);
      await publishInboxQuota(env.CONTROL, id, quota_revision, quota);
      refreshed++;
    } catch (error) {
      log("error", "quota.refresh-inbox-failed", { inboxId: id, error: loggedError(error) });
    }
  }
  return refreshed;
};

/**
 * One DO call per active or paused inbox (pausing stops intake only, ADR
 * 0005); each inbox's alarm deletes the R2 content.
 */
const expireQuarantine = async (now: number, env: Env): Promise<number> => {
  const inboxIds = await Effect.runPromise(liveInboxIds.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  let stubbed = 0;
  for (const inboxId of inboxIds) {
    try {
      stubbed += await inboxStub(env, inboxId).expireQuarantine(now, env.INGESTION_LIMITS.quarantineExpirySeconds);
    } catch (error) {
      log("error", "quarantine.expiry-inbox-failed", { inboxId, error: loggedError(error) });
    }
  }
  return stubbed;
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
const abandonHalfCreatedInboxes = async (now: number, env: Env): Promise<number> => {
  const control = ControlLayer(env.CONTROL);
  const inboxes = await Effect.runPromise(abandonedInboxes(now - ABANDONED_CREATE_AFTER_MS).pipe(Effect.provide(control)));
  let abandoned = 0;
  for (const { id, organization_id } of inboxes) {
    try {
      await Effect.runPromise(deleteInbox(id, now, abandonAudit(organization_id, id, now)).pipe(Effect.provide(control)));
      log("info", "inbox.create-abandoned", { inboxId: id });
      abandoned++;
    } catch (error) {
      log("error", "inbox.abandon-failed", { inboxId: id, error: loggedError(error) });
    }
  }
  return abandoned;
};

/** Starts the deletion Workflow for any deleted inbox not yet purged whose run never started or failed (ADR 0005). */
const resumeDeletions = async (env: Env): Promise<number> => {
  const inboxIds = await Effect.runPromise(unpurgedInboxIds.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  let resumed = 0;
  for (const inboxId of inboxIds) {
    try {
      const outcome = await startInboxDeletion(env, inboxId);
      if (outcome !== "existing") {
        log("info", "inbox.deletion-resumed", { inboxId, outcome });
        resumed++;
      }
    } catch (error) {
      log("error", "inbox.deletion-resume-failed", { inboxId, error: loggedError(error) });
    }
  }
  return resumed;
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

/** A job's count, or `null` after logging its failure, so one failed job never stops the others. */
const counted = (job: Promise<number>, failed: "quota.refresh-failed" | "reconcile.failed" | "quarantine.expiry-failed"
  | "inbox.abandon-run-failed" | "inbox.deletion-resume-run-failed") =>
  job.catch((error: unknown) => {
    log("error", failed, { error: loggedError(error) });
    return null;
  });

/**
 * The jobs share one run's subrequest budget, so the cheapest and most urgent
 * goes first: the quota refresh is what lets a blocked inbox accept mail again.
 * Ends with one `scheduled.completed`, the heartbeat Monitor's signal (ADR 0011).
 */
export const handleScheduled = async (now: number, env: Env): Promise<void> => {
  const started = Date.now();
  const quotaRefresh = await counted(refreshInboxQuotas(env), "quota.refresh-failed");
  const reconcile = await counted(reconcileRawMail(now, env), "reconcile.failed");
  const quarantineExpiry = await counted(expireQuarantine(now, env), "quarantine.expiry-failed");
  const abandonCreates = await counted(abandonHalfCreatedInboxes(now, env), "inbox.abandon-run-failed");
  const deletionResume = await counted(resumeDeletions(env), "inbox.deletion-resume-run-failed");
  log("info", "scheduled.completed", {
    jobs: { quotaRefresh, reconcile, quarantineExpiry, abandonCreates, deletionResume },
    durationMs: Date.now() - started,
  });
};
