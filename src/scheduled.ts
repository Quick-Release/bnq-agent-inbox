import { Effect } from "effect";
import { sendAlerts } from "./attended-desk.ts";
import { assistInboxes } from "./attended-assist.ts";
import {
  abandonedInboxes, ControlLayer, deleteInbox, maintainedInboxes, overQuotaInboxes, publishInboxQuota, unpurgedInboxes, type AuditRow,
} from "./control.ts";
import type { Env } from "./env.ts";
import { pruneExpiredErasures, recordAgentDeletionErasures } from "./erasure-ledger.ts";
import { enqueueDueFeeds } from "./feed-consumer.ts";
import { startInboxDeletion } from "./inbox-deletion.ts";
import { inboxStub, type AgentDeletionErasure, type MaintenanceResult } from "./inbox-do.ts";
import { log, loggedError, type InboxPruningCounts } from "./log.ts";
import { reconcileRawMail } from "./reconcile.ts";
import { enforceControlPlaneRetention } from "./service-retention.ts";
import { DAY_MS, HOUR_MS } from "./time.ts";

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

/** What the maintenance calls did, summed over inboxes. */
type MaintenanceCounts = Omit<MaintenanceResult, "quota" | "agentDeletions"> & { readonly agentDeletions: number };

/**
 * Logs the agent deletions the inbox's maintenance call erased (ADR 0018),
 * then writes those not yet in the erasure ledger and tells the inbox they
 * are recorded. A failed write leaves them in the inbox, and the next run's
 * maintenance call returns them again, as a repeated `eraseMessages` does
 * for an organization's erasure. As there, a write whose confirmation fails
 * is written again: the ledger and the control audit then hold it twice.
 */
const recordAgentDeletions = async (
  now: number, env: Env, organizationId: string, inboxId: string, { erasedIds, unrecorded, more }: AgentDeletionErasure,
) => {
  if (erasedIds.length > 0 || more) {
    const readers = unrecorded.filter(({ messageId }) => erasedIds.includes(messageId)).reduce((sum, { readers }) => sum + readers.length, 0);
    log("info", "agent-deletions.erased", { inboxId, erased: erasedIds.length, readers, more, messageIds: erasedIds });
  }
  if (unrecorded.length === 0) return;
  try {
    await Effect.runPromise(
      recordAgentDeletionErasures(now, organizationId, inboxId, unrecorded).pipe(Effect.provide(ControlLayer(env.CONTROL))),
    );
    await inboxStub(env, inboxId).erasuresRecorded(unrecorded.map(({ messageId }) => messageId));
  } catch (error) {
    log("error", "agent-deletions.record-failed", { inboxId, unrecorded: unrecorded.length, error: loggedError(error) });
  }
};

/**
 * One maintenance call per active or paused inbox (pausing stops intake only,
 * ADR 0005; ADR 0010), passing the inbox's retention period from its control
 * row, then the quota state it returns, as the consumer publishes it, and
 * the agent deletions it erased, to the erasure ledger. Each inbox's alarm
 * deletes the R2 content.
 */
const maintainInboxes = async (now: number, env: Env): Promise<MaintenanceCounts> => {
  const inboxes = await Effect.runPromise(maintainedInboxes.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  const policy = {
    messagesPerRun: env.RETENTION_LIMITS.messagesPerRun,
    quarantineExpirySeconds: env.INGESTION_LIMITS.quarantineExpirySeconds,
    storageQuota: env.INGESTION_LIMITS.storageQuota,
    periodsDays: env.RETENTION_LIMITS.servicePeriodsDays,
    rowsPerRun: env.RETENTION_LIMITS.rowsPerRun,
    pendingDeletionHours: env.RETENTION_LIMITS.pendingDeletionHours,
  };
  let quarantineExpiry = 0;
  let delivered = 0;
  let stubs = 0;
  let agentDeletions = 0;
  let pruning: InboxPruningCounts = { actAudit: 0, readCounters: 0, idempotencyKeys: 0, actBudget: 0, policyChangeActingUsers: 0 };
  for (const { id: inboxId, organization_id, retention_days, quota_revision } of inboxes) {
    try {
      const result = await inboxStub(env, inboxId).maintain(now, { ...policy, retentionDays: retention_days });
      quarantineExpiry += result.quarantineExpiry;
      delivered += result.retention.delivered;
      stubs += result.retention.stubs;
      pruning = addCounts(pruning, result.pruning);
      agentDeletions += result.agentDeletions.erasedIds.length;
      // Logs and catches its own failure, so a failed quota publish never delays the record.
      await recordAgentDeletions(now, env, organization_id, inboxId, result.agentDeletions);
      await publishInboxQuota(env.CONTROL, inboxId, quota_revision, result.quota);
    } catch (error) {
      log("error", "maintenance.inbox-failed", { inboxId, error: loggedError(error) });
    }
  }
  return { quarantineExpiry, retention: { delivered, stubs }, pruning, agentDeletions };
};

/** Two sets of counts with the same names, added name by name. */
const addCounts = <C extends Readonly<Record<string, number>>>(a: C, b: C): C =>
  Object.fromEntries(Object.entries(a).map(([name, count]) => [name, count + (b[name] ?? 0)])) as C;


/**
 * A create left half-done this long is abandoned: a createInbox retry with
 * the same request id comes within minutes, if at all.
 */
export const ABANDONED_CREATE_AFTER_MS = DAY_MS;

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

/**
 * Starts the deletion Workflow for any deleted inbox not yet purged whose run
 * never started or failed (ADR 0005), and logs `inbox.deletion-overdue` for
 * each one deleted at least `purgeOverdueHours` before `now`, whatever its run's state.
 */
const resumeDeletions = async (now: number, env: Env): Promise<number> => {
  const inboxes = await Effect.runPromise(unpurgedInboxes.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  const overdueBefore = now - env.RETENTION_LIMITS.purgeOverdueHours * HOUR_MS;
  let resumed = 0;
  for (const { id: inboxId, deleted_at: deletedAt } of inboxes) {
    if (deletedAt <= overdueBefore) log("error", "inbox.deletion-overdue", { inboxId, deletedAt });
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
const counted = <A>(job: Promise<A>, failed: "quota.refresh-failed" | "reconcile.failed" | "maintenance.failed"
  | "retention.control-plane-failed"
  | "inbox.abandon-run-failed" | "inbox.deletion-resume-run-failed" | "erasure-ledger.prune-failed" | "feed.enqueue-failed"
  | "attended.alerts-failed" | "attended.assist-run-failed") =>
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
  const maintenance = await counted(maintainInboxes(now, env), "maintenance.failed");
  const controlPlaneRetention = await counted(enforceControlPlaneRetention(now, env), "retention.control-plane-failed");
  const erasureLedger = await counted(pruneExpiredErasures(now, env), "erasure-ledger.prune-failed");
  // Each due feed costs one queue message here; the fetch runs in the feed-fetch consumer.
  const feedFetches = await counted(enqueueDueFeeds(now, env), "feed.enqueue-failed");
  // Before the alerts, so they count only what still waits.
  const attendedAssisted = await counted(assistInboxes(now, env), "attended.assist-run-failed");
  const attendedAlerts = await counted(sendAlerts(now, env), "attended.alerts-failed");
  const abandonCreates = await counted(abandonHalfCreatedInboxes(now, env), "inbox.abandon-run-failed");
  const deletionResume = await counted(resumeDeletions(now, env), "inbox.deletion-resume-run-failed");
  log("info", "scheduled.completed", {
    jobs: {
      quotaRefresh,
      reconcile,
      quarantineExpiry: maintenance?.quarantineExpiry ?? null,
      retention: maintenance?.retention ?? null,
      inboxPruning: maintenance?.pruning ?? null,
      controlPlaneRetention,
      abandonCreates,
      deletionResume,
      erasureLedger,
      agentDeletions: maintenance?.agentDeletions ?? null,
      feedFetches,
      attendedAssisted,
      attendedAlerts,
    },
    durationMs: Date.now() - started,
  });
};
