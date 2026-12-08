/**
 * The control plane's service-wide retention (ADR 0010): one job in the
 * scheduled run, at most `rowsPerRun` rows per step. Each step's read keeps
 * to an index or to the order of an autoincrement id (which rises with time),
 * so a backlog drains over runs without scanning the whole table.
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ControlLayer } from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { log, loggedError, type ControlPlaneRetentionCounts } from "./log.ts";
import { firstMessageIdAt, messagePrefix, parseRawKey } from "./mail-keys.ts";
import { deletePrefix } from "./mail-storage.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Control audit rows past their period, oldest first. */
const pruneControlAudit = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: number }>`DELETE FROM control_audit WHERE id IN (
        SELECT id FROM control_audit WHERE at < ${before} ORDER BY id LIMIT ${limit})
      RETURNING id`;
    return rows.length;
  });

/** Dead letters past their period, oldest first. */
const pruneDeadLetters = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: number }>`DELETE FROM dead_letters WHERE id IN (
        SELECT id FROM dead_letters WHERE received_at < ${before} ORDER BY id LIMIT ${limit})
      RETURNING id`;
    return rows.length;
  });

/**
 * A principal deleted before `before` loses its name and description; the
 * row and its id stay, so audits still resolve. The schema keeps `name` not
 * null, so a cleared name is the empty string, which no principal can be
 * given. Principals are few per organization, so the scan stays small.
 */
const anonymiseDeletedPrincipals = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: string }>`UPDATE principals SET name = '', description = NULL WHERE id IN (
        SELECT id FROM principals WHERE deleted_at < ${before} AND (name <> '' OR description IS NOT NULL)
        ORDER BY deleted_at LIMIT ${limit})
      RETURNING id`;
    return rows.length;
  });

/**
 * A credential that ended (revoked or expired, whichever came first) before
 * `before` loses its label and hash; the row and its key id stay. The schema
 * keeps a 32-byte hash, so a cleared hash is 32 zero bytes, which no token
 * hashes to, and the credential has ended anyway.
 */
const anonymiseEndedCredentials = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ key_id: string }>`UPDATE credentials SET label = NULL, token_hash = zeroblob(32) WHERE key_id IN (
        SELECT key_id FROM credentials
        WHERE min(coalesce(revoked_at, expires_at), expires_at) < ${before}
          AND (label IS NOT NULL OR token_hash <> zeroblob(32))
        ORDER BY expires_at LIMIT ${limit})
      RETURNING key_id`;
    return rows.length;
  });

/**
 * Raw keys the reconciliation sweep gave up on at its re-enqueue cap
 * (`limit_reported`, kept past the sweep's own window for this job) whose mail
 * arrived before `before`, oldest first. A message id is a UUIDv7 of its
 * arrival, so the age is read from the key. Deleted inboxes are left out:
 * their purge removes their mail and these records.
 */
const orphanedRawKeys = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ r2_key: string }>`SELECT a.r2_key FROM reconciliation_attempts a
      JOIN inboxes i ON i.id = substr(a.r2_key, 1, instr(a.r2_key, '/') - 1)
      WHERE a.limit_reported = 1 AND i.status <> 'deleted'
        AND substr(a.r2_key, instr(a.r2_key, '/') + 1, 36) < ${firstMessageIdAt(before)}
      ORDER BY a.last_attempt_at LIMIT ${limit}`;
    return rows.map(({ r2_key }) => r2_key);
  });

const forgetRawKeys = (r2Keys: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM reconciliation_attempts WHERE r2_key IN (SELECT value FROM json_each(${JSON.stringify(r2Keys)}))`;
  });

/**
 * Deletes orphaned raw mail (ADR 0010): everything under the message's
 * prefix, then its sweep record. A message its inbox stored after all (a late
 * delivery) is not an orphan: only its record goes. Returns how many
 * messages' mail was deleted.
 */
const deleteOrphanedRawMail = async (env: Env, r2Keys: ReadonlyArray<string>): Promise<number> => {
  const byInbox = new Map<string, string[]>();
  for (const r2Key of r2Keys) {
    const parsed = parseRawKey(r2Key);
    if (parsed) byInbox.set(parsed.inboxId, [...byInbox.get(parsed.inboxId) ?? [], parsed.id]);
  }
  let deleted = 0;
  for (const [inboxId, ids] of byInbox) {
    try {
      const missing = await inboxStub(env, inboxId).missingMessages(ids);
      for (const id of missing) await deletePrefix(env.MAIL, messagePrefix(inboxId, id));
      deleted += missing.length;
      await Effect.runPromise(forgetRawKeys(r2Keys.filter((key) => key.startsWith(`${inboxId}/`)))
        .pipe(Effect.provide(ControlLayer(env.CONTROL))));
    } catch (error) {
      log("error", "retention.orphan-inbox-failed", { inboxId, error: loggedError(error) });
    }
  }
  return deleted;
};

/** Runs the control-plane retention job; returns what each step removed. */
export const enforceControlPlaneRetention = async (now: number, env: Env): Promise<ControlPlaneRetentionCounts> => {
  const { servicePeriodsDays: periods, rowsPerRun } = env.RETENTION_LIMITS;
  const before = (days: number) => now - days * DAY_MS;
  const { orphans, ...counts } = await Effect.runPromise(Effect.gen(function* () {
    const controlAudit = yield* pruneControlAudit(before(periods.controlAudit), rowsPerRun);
    const deadLetters = yield* pruneDeadLetters(before(periods.deadLetters), rowsPerRun);
    const principals = yield* anonymiseDeletedPrincipals(before(periods.endedIdentities), rowsPerRun);
    const credentials = yield* anonymiseEndedCredentials(before(periods.endedIdentities), rowsPerRun);
    // #68: the erasure ledger's 60-day pruning joins these steps here.
    const orphans = yield* orphanedRawKeys(before(periods.orphanedRawMail), env.RETENTION_LIMITS.orphansPerRun);
    return { controlAudit, deadLetters, principals, credentials, orphans };
  }).pipe(Effect.provide(ControlLayer(env.CONTROL))));
  return { ...counts, orphanedRawMail: await deleteOrphanedRawMail(env, orphans) };
};
