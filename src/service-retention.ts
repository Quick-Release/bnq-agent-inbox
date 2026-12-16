/**
 * The control plane's service-wide retention (ADR 0010): one job in the
 * scheduled run, at most `rowsPerRun` rows per step, so a backlog drains over
 * runs. Every read is bounded, because the job runs every 15 minutes and
 * usually finds nothing: the audit and dead-letter steps read only the oldest
 * `rowsPerRun` rows by autoincrement id (which rises with time), and the
 * identity, orphan and removed-feed steps read partial indexes holding only
 * rows still waiting for them (migrations 0009 and 0014).
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ControlLayer, deferCappedReconciliationAttempts, forgetReconciliationAttempts, orphanedRawKeys } from "./control.ts";
import type { Env } from "./env.ts";
import { deleteRemovedSubscriptions, removedSubscriptionsBefore, type SubscriptionOfInbox } from "./feed-subscriptions.ts";
import { inboxStub } from "./inbox-do.ts";
import { log, loggedError, type ControlPlaneRetentionCounts } from "./log.ts";
import { messagePrefix, parseRawKey } from "./mail-keys.ts";
import { deletePrefix } from "./mail-storage.ts";
import { DAY_MS } from "./time.ts";


/** Control audit rows past their period, among the oldest `limit`. */
const pruneControlAudit = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: number }>`DELETE FROM control_audit WHERE id IN (
        SELECT id FROM (SELECT id, at FROM control_audit ORDER BY id LIMIT ${limit}) WHERE at < ${before})
      RETURNING id`;
    return rows.length;
  });

/** Dead letters past their period, among the oldest `limit`. */
const pruneDeadLetters = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: number }>`DELETE FROM dead_letters WHERE id IN (
        SELECT id FROM (SELECT id, received_at FROM dead_letters ORDER BY id LIMIT ${limit}) WHERE received_at < ${before})
      RETURNING id`;
    return rows.length;
  });

/**
 * A principal deleted before `before` loses its name and description; the
 * row and its id stay, so audits still resolve. The schema keeps `name` not
 * null, so a cleared name is the empty string, which no principal can be
 * given. The conditions repeat `principals_to_anonymise`'s, so the read stays
 * on that index.
 */
const anonymiseDeletedPrincipals = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: string }>`UPDATE principals SET name = '', description = NULL WHERE id IN (
        SELECT id FROM principals
        WHERE deleted_at IS NOT NULL AND (name <> '' OR description IS NOT NULL) AND deleted_at < ${before}
        ORDER BY deleted_at LIMIT ${limit})
      RETURNING id`;
    return rows.length;
  });

/**
 * A credential that ended (revoked or expired, whichever came first) before
 * `before` loses its label and hash; the row and its key id stay. The schema
 * keeps a 32-byte hash, so a cleared hash is 32 zero bytes, which no token
 * hashes to, and the credential has ended anyway. The expression and
 * conditions repeat `credentials_to_anonymise`'s.
 */
const anonymiseEndedCredentials = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ key_id: string }>`UPDATE credentials SET label = NULL, token_hash = zeroblob(32) WHERE key_id IN (
        SELECT key_id FROM credentials
        WHERE (label IS NOT NULL OR token_hash <> zeroblob(32)) AND min(coalesce(revoked_at, expires_at), expires_at) < ${before}
        ORDER BY min(coalesce(revoked_at, expires_at), expires_at) LIMIT ${limit})
      RETURNING key_id`;
    return rows.length;
  });

const runControl = <A, E>(env: Env, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.runPromise(effect.pipe(Effect.provide(ControlLayer(env.CONTROL))));

/**
 * Deletes orphaned raw mail (ADR 0010): everything under each message's
 * prefix, then its sweep record. A message its inbox stored after all (a late
 * delivery) is not an orphan: only its record goes. An inbox that cannot be
 * checked has its records moved to the back of the queue, so it cannot hold up
 * the others. Returns how many messages' mail was deleted.
 */
const deleteOrphanedRawMail = async (env: Env, r2Keys: ReadonlyArray<string>, now: number): Promise<number> => {
  const byInbox = new Map<string, Array<{ readonly r2Key: string; readonly id: string }>>();
  const unparsed: string[] = [];
  for (const r2Key of r2Keys) {
    const parsed = parseRawKey(r2Key);
    if (parsed === undefined) unparsed.push(r2Key);
    else byInbox.set(parsed.inboxId, [...byInbox.get(parsed.inboxId) ?? [], { r2Key, id: parsed.id }]);
  }
  // Never a raw key of ours: nothing to delete, and it must not block the queue.
  if (unparsed.length > 0) await runControl(env, forgetReconciliationAttempts(unparsed));
  let deleted = 0;
  for (const [inboxId, orphans] of byInbox) {
    const keys = orphans.map(({ r2Key }) => r2Key);
    try {
      const missing = await inboxStub(env, inboxId).missingMessages(orphans.map(({ id }) => id));
      for (const id of missing) await deletePrefix(env.MAIL, messagePrefix(inboxId, id));
      deleted += missing.length;
      await runControl(env, forgetReconciliationAttempts(keys));
    } catch (error) {
      log("error", "retention.orphan-inbox-failed", { inboxId, error: loggedError(error) });
      await runControl(env, deferCappedReconciliationAttempts(keys, now)).catch(() => undefined);
    }
  }
  return deleted;
};

/**
 * Deletes removed feed subscriptions past their period (ADR 0010), each
 * inbox's records first: its inbox forgets their seen keys (at most
 * `rowsPerRun` per inbox) and first-fetch records, then the D1 rows of those
 * fully forgotten go. No fetch can come for a removed subscription, and a
 * new add is a new subscription, so nothing needs them. The rest, and an
 * inbox that cannot be reached, wait for the next run. Returns how many went.
 */
const deleteRemovedFeedSubscriptions = async (env: Env, removed: ReadonlyArray<SubscriptionOfInbox>, rowsPerRun: number): Promise<number> => {
  const byInbox = new Map<string, string[]>();
  for (const { id, inbox_id } of removed) byInbox.set(inbox_id, [...byInbox.get(inbox_id) ?? [], id]);
  let deleted = 0;
  for (const [inboxId, ids] of byInbox) {
    try {
      const forgotten = await inboxStub(env, inboxId).forgetFeedSubscriptions(inboxId, ids, rowsPerRun);
      deleted += await runControl(env, deleteRemovedSubscriptions(forgotten));
    } catch (error) {
      log("error", "retention.feed-records-failed", { inboxId, error: loggedError(error) });
    }
  }
  return deleted;
};

/** Runs the control-plane retention job; returns what each step removed or anonymised. */
export const enforceControlPlaneRetention = async (now: number, env: Env): Promise<ControlPlaneRetentionCounts> => {
  const { servicePeriodsDays: periods, rowsPerRun, orphansPerRun } = env.RETENTION_LIMITS;
  await env.CONTROL.prepare("DELETE FROM dot_oauth WHERE slot = 1 AND expires_at <= ?").bind(now).run();
  const before = (days: number) => now - days * DAY_MS;
  const { orphans, removedFeeds, ...counts } = await runControl(env, Effect.gen(function* () {
    const controlAudit = yield* pruneControlAudit(before(periods.controlAudit), rowsPerRun);
    const deadLetters = yield* pruneDeadLetters(before(periods.deadLetters), rowsPerRun);
    const principals = yield* anonymiseDeletedPrincipals(before(periods.endedPrincipalsAndCredentials), rowsPerRun);
    const credentials = yield* anonymiseEndedCredentials(before(periods.endedPrincipalsAndCredentials), rowsPerRun);
    const removedFeeds = yield* removedSubscriptionsBefore(before(periods.removedFeedSubscriptions), rowsPerRun);
    const orphans = yield* orphanedRawKeys(before(periods.orphanedRawMail), orphansPerRun);
    return { controlAudit, deadLetters, principals, credentials, removedFeeds, orphans };
  }));
  return {
    ...counts,
    removedFeedSubscriptions: await deleteRemovedFeedSubscriptions(env, removedFeeds, rowsPerRun),
    orphanedRawMail: await deleteOrphanedRawMail(env, orphans, now),
  };
};
