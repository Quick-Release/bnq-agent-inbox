import { Effect } from "effect";
import {
  ControlLayer, finishCatchUp, markReconciliationInvalidReported, markReconciliationLimitReported,
  pruneReconciliationAttempts, releaseReconciliationAttempt, reserveReconciliationAttempt, sweptInboxes, type AuditRow,
} from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { log, loggedError } from "./log.ts";
import { firstMessageIdAt, inboxPrefix, messageIdFromPrefix, rawKey } from "./mail-keys.ts";
import { decodeRawMailMetadata } from "./mail-storage.ts";
import { HOUR_MS } from "./time.ts";

/** Raw mail younger than this may still be in the queue. */
const MIN_AGE_MS = HOUR_MS;
/**
 * Older losses are the dead-letter alert's job (Operations unit), except mail
 * held while an inbox was paused: a resume's catch-up start reaches further.
 */
export const SWEEP_LOOKBACK_MS = 7 * 24 * HOUR_MS;
const MAX_REENQUEUES = 3;
/** At least this long between re-enqueues of one raw key. */
const REENQUEUE_SPACING_MS = HOUR_MS;

const listMessageIds = async (mail: R2Bucket, inboxId: string, start: string, end: string): Promise<string[]> => {
  const prefix = inboxPrefix(inboxId);
  const scope = { prefix, delimiter: "/" };
  // startAfter is exclusive. Leave off the trailing slash to include the first ID.
  let options: R2ListOptions = { ...scope, startAfter: prefix + start };
  const ids: string[] = [];
  for (;;) {
    const page = await mail.list(options);
    for (const messagePrefix of page.delimitedPrefixes) {
      const id = messageIdFromPrefix(inboxId, messagePrefix);
      if (id === undefined) continue;
      if (id >= end) return ids;
      ids.push(id);
    }
    if (!page.truncated) return ids;
    options = { ...scope, cursor: page.cursor };
  }
};

/** True when the message was re-enqueued. */
const reconcileMessage = async (
  env: Env, control: ReturnType<typeof ControlLayer>, inboxId: string, r2Key: string, now: number,
): Promise<boolean> => {
  const cutoff = now - MIN_AGE_MS;
  const object = await env.MAIL.head(r2Key);
  if (!object || object.uploaded.getTime() >= cutoff) return false;

  const metadata = decodeRawMailMetadata(object.customMetadata, env.MAIL_DOMAIN);
  if (!metadata) {
    const first = await Effect.runPromise(markReconciliationInvalidReported(r2Key, now).pipe(Effect.provide(control)));
    if (first) log("error", "reconcile.invalid-metadata", { inboxId, r2Key });
    return false;
  }
  const reserved = await Effect.runPromise(
    reserveReconciliationAttempt(r2Key, MAX_REENQUEUES, now, REENQUEUE_SPACING_MS).pipe(Effect.provide(control)),
  );
  if (!reserved) {
    const report = await Effect.runPromise(markReconciliationLimitReported(r2Key, MAX_REENQUEUES).pipe(Effect.provide(control)));
    if (report) log("error", "reconcile.retry-limit", { inboxId, r2Key, limit: MAX_REENQUEUES });
    return false;
  }
  try {
    await env.INGEST.send({ ...metadata, inboxId, r2Key, rawSize: object.size }, { contentType: "json" });
    return true;
  } catch (error) {
    try {
      await Effect.runPromise(releaseReconciliationAttempt(r2Key).pipe(Effect.provide(control)));
    } catch (releaseError) {
      log("error", "reconcile.release-attempt-failed", { inboxId, r2Key, error: loggedError(releaseError) });
    }
    throw error;
  }
};

/** Returns how many raw messages it re-enqueued. */
export const reconcileRawMail = async (now: number, env: Env): Promise<number> => {
  const control = ControlLayer(env.CONTROL);
  // Keep the invalid-metadata flag as long as the key can still be swept.
  await Effect.runPromise(pruneReconciliationAttempts(now - SWEEP_LOOKBACK_MS - HOUR_MS).pipe(Effect.provide(control)));
  const inboxes = await Effect.runPromise(sweptInboxes.pipe(Effect.provide(control)));
  const cutoff = now - MIN_AGE_MS;
  const start = now - SWEEP_LOOKBACK_MS;
  const end = firstMessageIdAt(cutoff);
  let total = 0;

  for (const inbox of inboxes) {
    const inboxId = inbox.id;
    const catchUpFrom = inbox.catch_up_from;
    let missing: string[];
    try {
      const from = catchUpFrom === null ? start : Math.min(start, catchUpFrom);
      const ids = await listMessageIds(env.MAIL, inboxId, firstMessageIdAt(from), end);
      missing = ids.length === 0 ? [] : await inboxStub(env, inboxId).missingMessages(ids);
    } catch (error) {
      log("error", "reconcile.inbox-failed", { inboxId, error: loggedError(error) });
      continue;
    }
    let reenqueued = 0;
    let failed = 0;
    for (const id of missing) {
      const r2Key = rawKey(inboxId, id);
      try {
        if (await reconcileMessage(env, control, inboxId, r2Key, now)) reenqueued++;
      } catch (error) {
        failed++;
        log("error", "reconcile.message-failed", { inboxId, r2Key, error: loggedError(error) });
      }
    }
    total += reenqueued;
    // A resume's catch-up is covered once every missing message was handled;
    // after a failure the window stays for the next run to retry.
    if (catchUpFrom !== null && failed === 0) {
      try {
        await Effect.runPromise(finishCatchUp(inboxId, catchUpFrom, catchUpAudit(inbox.organization_id, inboxId, now, {
          from: catchUpFrom, missing: missing.length, reenqueued,
        })).pipe(Effect.provide(control)));
      } catch (error) {
        log("error", "reconcile.catch-up-finish-failed", { inboxId, error: loggedError(error) });
      }
    }
  }
  return total;
};

/** The scheduled run's control audit row for a resume's catch-up (story 51). */
const catchUpAudit = (organizationId: string, inboxId: string, at: number, details: Record<string, number>): AuditRow => ({
  at,
  organizationId,
  actorUserId: null,
  actorRole: null,
  impersonating: null,
  caller: "scheduled",
  requestId: null,
  traceId: null,
  correlationId: null,
  method: "resumeCatchUp",
  targetType: "inbox",
  targetId: inboxId,
  outcome: "ok",
  details,
});
