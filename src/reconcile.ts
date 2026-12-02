import { Effect } from "effect";
import {
  activeInboxIds, ControlLayer, markReconciliationInvalidReported, markReconciliationLimitReported,
  pruneReconciliationAttempts, releaseReconciliationAttempt, reserveReconciliationAttempt,
} from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { log } from "./log.ts";
import { firstMessageIdAt, inboxPrefix, messageIdFromPrefix, rawKey } from "./mail-keys.ts";
import { decodeRawMailMetadata } from "./mail-storage.ts";

const HOUR_MS = 60 * 60 * 1000;
/** Raw mail younger than this may still be in the queue. */
const MIN_AGE_MS = HOUR_MS;
/** Older losses are the dead-letter alert's job (Operations unit). */
const LOOKBACK_MS = 7 * 24 * HOUR_MS;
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

const reconcileMessage = async (
  env: Env, control: ReturnType<typeof ControlLayer>, inboxId: string, r2Key: string, now: number,
): Promise<void> => {
  const cutoff = now - MIN_AGE_MS;
  const object = await env.MAIL.head(r2Key);
  if (!object || object.uploaded.getTime() >= cutoff) return;

  const metadata = decodeRawMailMetadata(object.customMetadata, env.MAIL_DOMAIN);
  if (!metadata) {
    const first = await Effect.runPromise(markReconciliationInvalidReported(r2Key, now).pipe(Effect.provide(control)));
    if (first) log("reconcile.invalid-metadata", { inboxId, r2Key });
    return;
  }
  const reserved = await Effect.runPromise(
    reserveReconciliationAttempt(r2Key, MAX_REENQUEUES, now, REENQUEUE_SPACING_MS).pipe(Effect.provide(control)),
  );
  if (!reserved) {
    const report = await Effect.runPromise(markReconciliationLimitReported(r2Key, MAX_REENQUEUES).pipe(Effect.provide(control)));
    if (report) log("reconcile.retry-limit", { inboxId, r2Key, limit: MAX_REENQUEUES });
    return;
  }
  try {
    await env.INGEST.send({ ...metadata, inboxId, r2Key, rawSize: object.size }, { contentType: "json" });
  } catch (error) {
    try {
      await Effect.runPromise(releaseReconciliationAttempt(r2Key).pipe(Effect.provide(control)));
    } catch (releaseError) {
      log("reconcile.release-attempt-failed", { inboxId, r2Key, error: String(releaseError) });
    }
    throw error;
  }
};

export const reconcileRawMail = async (now: number, env: Env): Promise<void> => {
  const control = ControlLayer(env.CONTROL);
  // Keep the invalid-metadata flag as long as the key can still be swept.
  await Effect.runPromise(pruneReconciliationAttempts(now - LOOKBACK_MS - HOUR_MS).pipe(Effect.provide(control)));
  const inboxIds = await Effect.runPromise(activeInboxIds.pipe(Effect.provide(control)));
  const cutoff = now - MIN_AGE_MS;
  const start = firstMessageIdAt(now - LOOKBACK_MS);
  const end = firstMessageIdAt(cutoff);

  for (const inboxId of inboxIds) {
    let missing: string[];
    try {
      const ids = await listMessageIds(env.MAIL, inboxId, start, end);
      if (ids.length === 0) continue;
      missing = await inboxStub(env, inboxId).missingMessages(ids);
    } catch (error) {
      log("reconcile.inbox-failed", { inboxId, error: String(error) });
      continue;
    }
    for (const id of missing) {
      const r2Key = rawKey(inboxId, id);
      try {
        await reconcileMessage(env, control, inboxId, r2Key, now);
      } catch (error) {
        log("reconcile.message-failed", { inboxId, r2Key, error: String(error) });
      }
    }
  }
};
