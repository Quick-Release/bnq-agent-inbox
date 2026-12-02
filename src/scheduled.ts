import { Effect } from "effect";
import { activeInboxIds, ControlLayer, overQuotaInboxes, publishInboxQuota } from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { log } from "./log.ts";
import { deletePrefix } from "./mail-storage.ts";
import { reconcileRawMail } from "./reconcile.ts";

const expireQuarantine = async (now: number, env: Env): Promise<void> => {
  const inboxIds = await Effect.runPromise(activeInboxIds.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  for (const inboxId of inboxIds) {
    try {
      const prefixes = await inboxStub(env, inboxId).expireQuarantine(now, env.INGESTION_LIMITS.quarantineExpirySeconds);
      for (const prefix of prefixes) {
        // The DO alarm retries failures and rechecks for late writes.
        await deletePrefix(env.MAIL, prefix).catch((error) =>
          log("quarantine.cleanup-failed", { inboxId, prefix, error: String(error) }),
        );
      }
    } catch (error) {
      log("quarantine.expiry-failed", { inboxId, error: String(error) });
    }
  }
};

const refreshInboxQuotas = async (env: Env): Promise<void> => {
  const inboxes = await Effect.runPromise(overQuotaInboxes.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  for (const { id, quota_revision } of inboxes) {
    try {
      const quota = await inboxStub(env, id).refreshQuota(env.INGESTION_LIMITS.storageQuota);
      await publishInboxQuota(env.CONTROL, id, quota_revision, quota);
    } catch (error) {
      log("quota.refresh-failed", { inboxId: id, error: String(error) });
    }
  }
};

export const handleScheduled = async (now: number, env: Env): Promise<void> => {
  await reconcileRawMail(now, env).catch((error) => log("reconcile.failed", { error: String(error) }));
  await expireQuarantine(now, env).catch((error) => log("quarantine.expiry-failed", { error: String(error) }));
  await refreshInboxQuotas(env).catch((error) => log("quota.refresh-failed", { error: String(error) }));
};
