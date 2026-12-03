import { Effect } from "effect";
import { ControlLayer, liveInboxIds, overQuotaInboxes, publishInboxQuota } from "./control.ts";
import type { Env } from "./env.ts";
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
 * The jobs share one run's subrequest budget, so the cheapest and most urgent
 * goes first: the quota refresh is what lets a blocked inbox accept mail again.
 */
export const handleScheduled = async (now: number, env: Env): Promise<void> => {
  await refreshInboxQuotas(env).catch((error) => log("quota.refresh-failed", { error: String(error) }));
  await reconcileRawMail(now, env).catch((error) => log("reconcile.failed", { error: String(error) }));
  await expireQuarantine(now, env).catch((error) => log("quarantine.expiry-failed", { error: String(error) }));
};
