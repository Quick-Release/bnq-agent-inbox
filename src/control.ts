/**
 * Control plane in D1 (ADR 0002), through Effect's own D1 client (ADR 0003).
 */
import * as D1Client from "@effect/sql-d1/D1Client";
import { Data, Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { QuotaState } from "./inbox-do.ts";

export class AddressTaken extends Data.TaggedError("AddressTaken")<{ readonly localPart: string }> {}

export const ControlLayer = (db: D1Database) => D1Client.layer({ db }).pipe(Layer.orDie);

/**
 * `@effect/sql-d1` classifies every driver error as `UnknownError` (Effect's
 * `UniqueViolation` reason is not produced by this driver), and keeps the D1
 * error at `reason.cause`. So a unique-constraint violation is recognised by
 * the D1 message (spike 0002).
 */
const isUniqueViolation = (error: SqlError): boolean => {
  const reason = (error as { reason?: { _tag?: string; cause?: unknown } }).reason;
  if (reason?._tag === "UniqueViolation") return true;
  const message = (reason?.cause as { message?: unknown } | undefined)?.message;
  return /UNIQUE constraint failed/i.test(String(message ?? ""));
};

export interface AddressRow {
  readonly inbox_id: string;
  readonly status: string;
  readonly over_quota: 0 | 1;
}

export const lookupAddress = (localPart: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<AddressRow>`
      SELECT a.inbox_id, i.status, i.over_quota
      FROM addresses a JOIN inboxes i ON i.id = a.inbox_id
      WHERE a.local_part = ${localPart} AND a.tombstoned_at IS NULL`;
    return rows[0];
  });

/** True when the local part was ever provisioned: in use or tombstoned (ADR 0005). */
export const addressEverUsed = (localPart: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ n: number }>`SELECT count(*) AS n FROM addresses WHERE local_part = ${localPart}`;
    return (rows[0]?.n ?? 0) > 0;
  });

/** One `control_audit` row (ADR 0004). Context fields are null when the call did not carry a valid value. */
export interface AuditRow {
  readonly at: number;
  readonly organizationId: string | null;
  readonly actorUserId: string | null;
  readonly actorRole: string | null;
  readonly impersonating: boolean | null;
  readonly caller: string;
  readonly requestId: string | null;
  readonly traceId: string | null;
  readonly correlationId: string | null;
  readonly method: string;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly outcome: string;
  readonly details: Readonly<Record<string, unknown>> | null;
}

/** With `onlyIfChanged`, the row is written only when the batch's previous statement changed one row. */
export const auditInsert = (sql: SqlClient.SqlClient, row: AuditRow, onlyIfChanged = false) => sql`
  INSERT INTO control_audit (at, organization_id, actor_user_id, actor_role, impersonating, caller,
    request_id, trace_id, correlation_id, method, target_type, target_id, outcome, details)
  SELECT ${row.at}, ${row.organizationId}, ${row.actorUserId}, ${row.actorRole},
    ${row.impersonating === null ? null : row.impersonating ? 1 : 0}, ${row.caller},
    ${row.requestId}, ${row.traceId}, ${row.correlationId}, ${row.method}, ${row.targetType}, ${row.targetId},
    ${row.outcome}, ${row.details === null ? null : JSON.stringify(row.details)}
  ${sql.literal(onlyIfChanged ? "WHERE changes() = 1" : "")}`;

export const recordAudit = (row: AuditRow) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* auditInsert(sql, row);
  });

/** Creates the inbox and its address, with the call's audit row in the same batch. */
export const createInbox = (
  input: { readonly id: string; readonly organizationId: string; readonly localPart: string },
  audit: (createdAt: number) => AuditRow,
) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const now = Date.now();
    // D1 has no interactive transactions; a batch is atomic (ADR 0003).
    yield* d1
      .batch([
        d1`INSERT INTO inboxes (id, organization_id, created_at) VALUES (${input.id}, ${input.organizationId}, ${now})`,
        d1`INSERT INTO addresses (local_part, inbox_id) VALUES (${input.localPart}, ${input.id})`,
        auditInsert(d1, audit(now)),
      ])
      .pipe(
        Effect.catchTag("SqlError", (error): Effect.Effect<never, AddressTaken | SqlError> =>
          isUniqueViolation(error) ? Effect.fail(new AddressTaken({ localPart: input.localPart })) : Effect.fail(error),
        ),
      );
    return { inboxId: input.id, localPart: input.localPart, createdAt: now };
  });

export const inboxOwner = (inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ organization_id: string; status: string; quota_revision: number }>`
      SELECT organization_id, status, quota_revision FROM inboxes WHERE id = ${inboxId}`;
    return rows[0];
  });

/**
 * Pauses an active inbox, with the call's audit row in the same batch. False
 * when the inbox was not active, and then no audit row is written here.
 */
export const pauseInbox = (inboxId: string, now: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const [changed] = yield* d1.batch([
      d1<{ id: string }>`UPDATE inboxes SET status = 'paused', paused_at = ${now}
        WHERE id = ${inboxId} AND status = 'active' RETURNING id`,
      auditInsert(d1, audit, true),
    ]);
    return changed.length === 1;
  });

/**
 * Resumes a paused inbox and records the catch-up start for the next sweep:
 * the pause time minus the sweep window, or an earlier start still waiting
 * from a previous resume (ADR 0005). False when the inbox was not paused.
 */
export const resumeInbox = (inboxId: string, now: number, sweepWindowMs: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const [changed] = yield* d1.batch([
      d1<{ id: string }>`UPDATE inboxes SET status = 'active', paused_at = NULL,
        catch_up_from = min(coalesce(catch_up_from, coalesce(paused_at, ${now}) - ${sweepWindowMs}),
          coalesce(paused_at, ${now}) - ${sweepWindowMs})
        WHERE id = ${inboxId} AND status = 'paused' RETURNING id`,
      auditInsert(d1, audit, true),
    ]);
    return changed.length === 1;
  });

/** Active inboxes for the reconciliation sweep, with any catch-up start a resume left. */
export const sweptInboxes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ id: string; organization_id: string; catch_up_from: number | null }>`
    SELECT id, organization_id, catch_up_from FROM inboxes WHERE status = 'active'`;
});

/** Clears a catch-up start the sweep has covered, auditing what it found; a newer start is kept. */
export const finishCatchUp = (inboxId: string, catchUpFrom: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    yield* d1.batch([
      d1`UPDATE inboxes SET catch_up_from = NULL WHERE id = ${inboxId} AND catch_up_from = ${catchUpFrom}`,
      auditInsert(d1, audit, true),
    ]);
  });

/** Inboxes not deleted: pausing stops intake only, so housekeeping still covers paused ones (ADR 0005). */
export const liveInboxIds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ id: string }>`SELECT id FROM inboxes WHERE status != 'deleted'`;
  return rows.map(({ id }) => id);
});

export const overQuotaInboxes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ id: string; quota_revision: number }>`
    SELECT id, quota_revision FROM inboxes WHERE over_quota = 1 AND status != 'deleted'`;
});

export const reserveReconciliationAttempt = (r2Key: string, limit: number, now: number, spacingMs: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Reserve before sending so overlapping sweeps cannot exceed the limit, and
    // space attempts so a backed-up queue cannot use them all up at once.
    const rows = yield* sql<{ attempts: number }>`
      INSERT INTO reconciliation_attempts (r2_key, attempts, last_attempt_at) VALUES (${r2Key}, 1, ${now})
      ON CONFLICT (r2_key) DO UPDATE SET attempts = attempts + 1, last_attempt_at = ${now}
      WHERE attempts < ${limit} AND last_attempt_at <= ${now - spacingMs}
      RETURNING attempts`;
    return rows.length > 0;
  });

/** Gives back a reserved attempt whose send failed, so the next sweep can retry at once. */
export const releaseReconciliationAttempt = (r2Key: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE reconciliation_attempts SET attempts = attempts - 1, last_attempt_at = 0 WHERE r2_key = ${r2Key}`;
  });

/** True the first time a raw key is seen with unusable metadata, so it is logged once. */
export const markReconciliationInvalidReported = (r2Key: string, now: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ r2_key: string }>`
      INSERT INTO reconciliation_attempts (r2_key, attempts, last_attempt_at, invalid_reported) VALUES (${r2Key}, 0, ${now}, 1)
      ON CONFLICT (r2_key) DO UPDATE SET invalid_reported = 1 WHERE invalid_reported = 0
      RETURNING r2_key`;
    return rows.length > 0;
  });

/** Drops attempt records older than the sweep window: their mail is no longer swept. */
export const pruneReconciliationAttempts = (before: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM reconciliation_attempts WHERE last_attempt_at < ${before}`;
  });

export const markReconciliationLimitReported = (r2Key: string, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ r2_key: string }>`
      UPDATE reconciliation_attempts SET limit_reported = 1
      WHERE r2_key = ${r2Key} AND attempts >= ${limit} AND limit_reported = 0
      RETURNING r2_key`;
    return rows.length > 0;
  });

export const publishInboxQuota = async (db: D1Database, inboxId: string, knownRevision: number, quota: QuotaState) => {
  if (quota.revision <= knownRevision) return;
  await Effect.runPromise(Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // An older response can arrive last when different callers publish.
    yield* sql`UPDATE inboxes SET over_quota = ${quota.overQuota ? 1 : 0}, quota_revision = ${quota.revision}
      WHERE id = ${inboxId} AND quota_revision < ${quota.revision}`;
  }).pipe(Effect.provide(ControlLayer(db))));
};

export const recordDeadLetter = (queue: string, body: unknown, attempts: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO dead_letters (queue, body, attempts, received_at)
      VALUES (${queue}, ${JSON.stringify(body)}, ${attempts}, ${Date.now()})`;
  });
