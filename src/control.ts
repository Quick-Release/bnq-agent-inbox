/**
 * Control plane in D1 (ADR 0002), through Effect's own D1 client (ADR 0003).
 */
import * as D1Client from "@effect/sql-d1/D1Client";
import { Data, Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { AuditCursorV1, AuditValueV1 } from "./contract/provisioning.ts";
import { erasureInsert } from "./erasure-ledger.ts";
import type { QuotaState } from "./inbox-do.ts";
import { firstMessageIdAt } from "./mail-keys.ts";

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

/**
 * The hold switch (#134): true while an operator holds all incoming mail.
 * The row comes from migration 0010; a missing row is an error, so `email()`
 * fails safe and defers rather than accepting mail it was told to hold.
 */
export const readHoldMail = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ hold_mail: 0 | 1 }>`SELECT hold_mail FROM service_settings WHERE id = 1`;
  const row = rows[0];
  if (!row) return yield* Effect.die(new Error("service_settings has no row"));
  return row.hold_mail === 1;
});

/** The inbox mail to this local part goes to; none for a tombstone or a half-created inbox, so `email()` refuses it. */
export const lookupAddress = (localPart: string, domain = "") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<AddressRow>`
      SELECT a.inbox_id, i.status, i.over_quota
      FROM addresses a JOIN inboxes i ON i.id = a.inbox_id
      WHERE a.local_part = ${localPart} AND a.domain = ${domain}
        AND a.tombstoned_at IS NULL AND i.provisioned_at IS NOT NULL
        AND (a.domain = '' OR EXISTS (
          SELECT 1 FROM mail_domains d JOIN mail_domain_recipients r ON r.domain = d.domain
          WHERE d.domain = a.domain AND d.organization_id = i.organization_id AND d.enabled = 1 AND r.local_part = a.local_part
        ))`;
    return rows[0];
  });

/** True when the local part was ever provisioned: in use or tombstoned (ADR 0005). */
export const addressEverUsed = (localPart: string, domain = "") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ n: number }>`SELECT count(*) AS n FROM addresses WHERE local_part = ${localPart} AND domain = ${domain}`;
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
  /** Flat, as `listControlAudit` returns it to Banquinha. */
  readonly details: Readonly<Record<string, AuditValueV1>> | null;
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

export interface ControlAuditRow {
  readonly id: number;
  readonly at: number;
  readonly actor_user_id: string | null;
  readonly actor_role: string | null;
  readonly impersonating: 0 | 1 | null;
  readonly caller: string;
  readonly request_id: string | null;
  readonly trace_id: string | null;
  readonly correlation_id: string | null;
  readonly method: string;
  readonly target_type: string | null;
  readonly target_id: string | null;
  readonly outcome: string;
  readonly details: string | null;
}

/**
 * One page of an organization's audit rows, newest first, keyset-paged on
 * (at, id); `limit + 1` rows tell whether more follow. Rows without an
 * organization are never returned (operator-only, ADR 0004).
 */
export const listControlAudit = (
  organizationId: string,
  page: {
    readonly limit: number;
    readonly cursor?: AuditCursorV1 | undefined;
    readonly method?: string | undefined;
    readonly targetId?: string | undefined;
  },
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const conditions = [
      sql`organization_id = ${organizationId}`,
      page.cursor ? sql`(at, id) < (${page.cursor.at}, ${page.cursor.id})` : sql`1 = 1`,
      page.method === undefined ? sql`1 = 1` : sql`method = ${page.method}`,
      page.targetId === undefined ? sql`1 = 1` : sql`target_id = ${page.targetId}`,
    ];
    return yield* sql<ControlAuditRow>`
      SELECT id, at, actor_user_id, actor_role, impersonating, caller, request_id, trace_id, correlation_id,
        method, target_type, target_id, outcome, details
      FROM control_audit WHERE ${sql.and(conditions)}
      ORDER BY at DESC, id DESC LIMIT ${page.limit + 1}`;
  });

export interface InboxRow {
  readonly id: string;
  readonly organization_id: string;
  readonly local_part: string;
  readonly domain: string;
  /** Empty once purged: the column is NOT NULL. */
  readonly purpose: string;
  readonly status: "active" | "paused" | "deleted";
  readonly created_at: number;
  readonly provisioned_at: number | null;
  readonly deleted_at: number | null;
  readonly purged_at: number | null;
  readonly retention_days: number;
}

const INBOX_COLUMNS = "i.id, i.organization_id, a.local_part, a.domain, i.purpose, i.status, i.created_at, i.provisioned_at, i.deleted_at, i.purged_at, i.retention_days";

/** The inbox an (organization, request id) created, if any, provisioned or not. */
export const inboxByRequest = (organizationId: string, requestId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<InboxRow>`SELECT ${sql.literal(INBOX_COLUMNS)} FROM inboxes i JOIN addresses a ON a.inbox_id = i.id
      WHERE i.organization_id = ${organizationId} AND i.created_request_id = ${requestId}`;
    return rows[0];
  });

export const inboxById = (inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<InboxRow>`SELECT ${sql.literal(INBOX_COLUMNS)} FROM inboxes i JOIN addresses a ON a.inbox_id = i.id
      WHERE i.id = ${inboxId}`;
    return rows[0];
  });

/** One page of an organization's provisioned inboxes, oldest first; `limit + 1` rows tell whether more follow. */
export const listInboxes = (
  organizationId: string,
  page: {
    readonly limit: number;
    readonly after?: { readonly createdAt: number; readonly inboxId: string };
    readonly includeDeleted: boolean;
    /** The stored domain (`''` for the shared one); every domain when left out. */
    readonly domain?: string;
  },
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const after = page.after;
    return yield* sql<InboxRow>`SELECT ${sql.literal(INBOX_COLUMNS)} FROM inboxes i JOIN addresses a ON a.inbox_id = i.id
      WHERE i.organization_id = ${organizationId} AND i.provisioned_at IS NOT NULL
        ${sql.literal(page.includeDeleted ? "" : "AND i.status != 'deleted'")}
        AND (${page.domain === undefined ? 1 : 0} = 1 OR a.domain = ${page.domain ?? ""})
        AND (${after === undefined ? 1 : 0} = 1 OR i.created_at > ${after?.createdAt ?? 0}
          OR (i.created_at = ${after?.createdAt ?? 0} AND i.id > ${after?.inboxId ?? ""}))
      ORDER BY i.created_at, i.id LIMIT ${page.limit + 1}`;
  });

export interface NewInbox {
  readonly id: string;
  readonly organizationId: string;
  readonly localPart: string;
  readonly domain?: string;
  readonly purpose: string;
  readonly retentionDays: number;
  readonly requestId: string;
  readonly now: number;
  /** Inboxes not deleted, and creates in the last `dayMs`, per organization. */
  readonly limits: { readonly inboxes: number; readonly createsPerDay: number; readonly dayMs: number };
}

/**
 * Claims the address and stores the inbox, not yet provisioned, unless the
 * organization is at a limit; idempotent per (organization, request id). The
 * limits are checked in the insert itself, so concurrent creates cannot pass
 * them. No audit row here: the `ok` row goes with `markInboxProvisioned`,
 * once the inbox is usable.
 *
 * Returns the inbox the request id names (this call's or an earlier one's),
 * whether this call created it, and, when nothing was stored, which limit
 * was reached.
 */
export const claimInbox = (input: NewInbox) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const { organizationId: org, now, limits } = input;
    const since = now - limits.dayMs;
    // D1 has no interactive transactions; a batch is atomic (ADR 0003).
    const [inserted, , existing, counts] = yield* d1
      .batch([
        d1<{ id: string }>`
          INSERT INTO inboxes (id, organization_id, purpose, retention_days, created_at, created_request_id)
          SELECT ${input.id}, ${org}, ${input.purpose}, ${input.retentionDays}, ${now}, ${input.requestId}
          WHERE (SELECT count(*) FROM inboxes WHERE organization_id = ${org} AND status != 'deleted') < ${limits.inboxes}
            AND (SELECT count(*) FROM inboxes WHERE organization_id = ${org} AND created_at > ${since}) < ${limits.createsPerDay}
          ON CONFLICT (organization_id, created_request_id) DO NOTHING
          RETURNING id`,
        d1`INSERT INTO addresses (domain, local_part, inbox_id)
          SELECT ${input.domain ?? ""}, ${input.localPart}, ${input.id} WHERE EXISTS (SELECT 1 FROM inboxes WHERE id = ${input.id})`,
        d1<InboxRow>`SELECT ${d1.literal(INBOX_COLUMNS)} FROM inboxes i JOIN addresses a ON a.inbox_id = i.id
          WHERE i.organization_id = ${org} AND i.created_request_id = ${input.requestId}`,
        d1<{ live: number }>`SELECT count(*) AS live FROM inboxes WHERE organization_id = ${org} AND status != 'deleted'`,
      ])
      .pipe(
        Effect.catchTag("SqlError", (error): Effect.Effect<never, AddressTaken | SqlError> =>
          isUniqueViolation(error) ? Effect.fail(new AddressTaken({ localPart: input.localPart })) : Effect.fail(error),
        ),
      );
    const inbox = existing[0] as InboxRow | undefined;
    const limit = inbox !== undefined ? undefined : (counts[0]?.live ?? 0) >= limits.inboxes ? "inboxes" as const : "createsPerDay" as const;
    return { created: inserted.length === 1, inbox, limit };
  });

/**
 * Records that the inbox's Durable Object is initialised, with the create's
 * `ok` audit row in the same batch. False (and no row) when another call
 * already did, or the scheduled run abandoned the inbox meanwhile.
 */
export const markInboxProvisioned = (inboxId: string, now: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const [changed] = yield* d1.batch([
      d1<{ id: string }>`UPDATE inboxes SET provisioned_at = ${now}
        WHERE id = ${inboxId} AND provisioned_at IS NULL AND status != 'deleted' RETURNING id`,
      auditInsert(d1, audit, true),
    ]);
    return changed.length === 1;
  });

/** Sets a new purpose and retention period on an inbox not deleted, with the audit row; false (and no row) when it is deleted. */
/**
 * Sets the purpose and, when given, the retention period; a left-out period
 * keeps the stored one, read in the same statement so a concurrent change is
 * never put back. Returns the period now stored, or `undefined` when the inbox
 * is deleted.
 */
export const updateInbox = (inboxId: string, change: { readonly purpose: string; readonly retentionDays: number | undefined }, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const [changed] = yield* d1.batch([
      d1<{ retention_days: number }>`UPDATE inboxes SET purpose = ${change.purpose},
        retention_days = COALESCE(${change.retentionDays ?? null}, retention_days)
        WHERE id = ${inboxId} AND status != 'deleted' RETURNING retention_days`,
      auditInsert(d1, audit, true),
    ]);
    return changed[0]?.retention_days;
  });

/** `provisioned_at` is null while the inbox is half-created (its Durable Object not yet initialised). */
export const inboxOwner = (inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      organization_id: string;
      status: "active" | "paused" | "deleted";
      quota_revision: number;
      provisioned_at: number | null;
      retention_days: number;
    }>`SELECT organization_id, status, quota_revision, provisioned_at, retention_days FROM inboxes WHERE id = ${inboxId}`;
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
        WHERE id = ${inboxId} AND status = 'active'
          AND NOT EXISTS (SELECT 1 FROM attended_inboxes WHERE inbox_id = ${inboxId}) RETURNING id`,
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

/**
 * Deletes an inbox in one batch (ADR 0005): status `deleted` and its time,
 * the audit row, the address tombstoned (never reclaimed), and the inbox's
 * grants and feed subscriptions removed, so mail is refused, agents lose
 * access and no feed is fetched for it from then on. False
 * (and no audit row) when the inbox was already deleted.
 */
export const deleteInbox = (inboxId: string, now: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    // The first statement may refuse (an attended inbox): then nothing else in the batch may change either.
    const isDeleted = d1`EXISTS (SELECT 1 FROM inboxes WHERE id = ${inboxId} AND status = 'deleted')`;
    const [changed] = yield* d1.batch([
      d1<{ id: string }>`UPDATE inboxes SET status = 'deleted', deleted_at = ${now}, catch_up_from = NULL
        WHERE id = ${inboxId} AND status != 'deleted'
          AND NOT EXISTS (SELECT 1 FROM attended_inboxes WHERE inbox_id = ${inboxId}) RETURNING id`,
      auditInsert(d1, audit, true),
      d1`UPDATE addresses SET tombstoned_at = ${now} WHERE inbox_id = ${inboxId} AND tombstoned_at IS NULL AND ${isDeleted}`,
      d1`DELETE FROM grants WHERE inbox_id = ${inboxId} AND ${isDeleted}`,
      d1`DELETE FROM feed_subscriptions WHERE inbox_id = ${inboxId} AND ${isDeleted}`,
    ]);
    return changed.length === 1;
  });

/** Half-created inboxes (ADR 0005) whose create was not finished by a retry before `before`. */
export const abandonedInboxes = (before: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ id: string; organization_id: string }>`SELECT id, organization_id FROM inboxes
      WHERE provisioned_at IS NULL AND status != 'deleted' AND created_at < ${before}`;
  });

/** Deleted inboxes whose deletion Workflow has not finished its purge, with when each was deleted. */
export const unpurgedInboxes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ id: string; deleted_at: number }>`SELECT id, deleted_at FROM inboxes WHERE status = 'deleted' AND purged_at IS NULL`;
});

/** The organization a (possibly deleted) inbox belonged to, for the deletion Workflow's audit row. */
export const inboxOrganization = (inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ organization_id: string; purged_at: number | null }>`
      SELECT organization_id, purged_at FROM inboxes WHERE id = ${inboxId}`;
    return rows[0];
  });

/**
 * The last control-plane step of a deletion (ADR 0005, ADR 0010), one batch:
 * drops the inbox's reconciliation records (keys under its R2 prefix) and
 * dead letters, clears its purpose and sets `purged_at`, with an `inbox`
 * erasure-ledger entry and an audit row of the purge's progress. Repeatable:
 * a second call changes nothing and writes no entry or row.
 */
export const markInboxPurged = (inboxId: string, organizationId: string, prefix: string, now: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    // Keys under `<inboxId>/` sort between the prefix and the prefix with its
    // last character ('/') bumped to the next one ('0').
    const end = `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`;
    const [, , changed] = yield* d1.batch([
      d1`DELETE FROM reconciliation_attempts WHERE r2_key >= ${prefix} AND r2_key < ${end}`,
      // The dead-letter consumer stores each queued pointer, which names its inbox.
      d1`DELETE FROM dead_letters WHERE json_extract(body, '$.inboxId') = ${inboxId}`,
      // The purpose is emptied, not nulled: relaxing its NOT NULL means
      // rebuilding `inboxes`, which addresses and grants reference.
      d1<{ id: string }>`UPDATE inboxes SET purged_at = ${now}, purpose = ''
        WHERE id = ${inboxId} AND status = 'deleted' AND purged_at IS NULL RETURNING id`,
      // Each `onlyIfChanged` reads the statement before it: the ledger entry
      // follows the UPDATE, the audit row follows the ledger entry.
      erasureInsert(d1, { at: now, organizationId, inboxId, kind: "inbox" }, true),
      auditInsert(d1, audit, true),
    ]);
    return changed.length === 1;
  });

/** Active, provisioned inboxes for the reconciliation sweep, with any catch-up start a resume left. */
export const sweptInboxes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ id: string; organization_id: string; catch_up_from: number | null }>`
    SELECT id, organization_id, catch_up_from FROM inboxes WHERE status = 'active' AND provisioned_at IS NOT NULL`;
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

/**
 * Provisioned inboxes not deleted, with what their maintenance call needs
 * (ADR 0010): pausing stops intake only, so maintenance still covers paused ones (ADR 0005).
 */
export const maintainedInboxes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ id: string; organization_id: string; retention_days: number; quota_revision: number }>`
    SELECT id, organization_id, retention_days, quota_revision FROM inboxes WHERE status != 'deleted' AND provisioned_at IS NOT NULL`;
});

/** An attended inbox (ADR 0019) with its address, and the name its answers carry. */
export interface AttendedInbox {
  readonly inbox_id: string;
  readonly organization_id: string;
  readonly address: string;
  readonly sender_name: string;
}

/** Attended inboxes on their organization's own domain, one or all; paused ones too, as people may still answer. */
export const attendedInboxes = (inboxId?: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<AttendedInbox>`SELECT s.inbox_id, i.organization_id, a.local_part || '@' || a.domain AS address, s.sender_name
      FROM attended_inboxes s JOIN inboxes i ON i.id = s.inbox_id JOIN addresses a ON a.inbox_id = s.inbox_id
      WHERE i.status != 'deleted' AND i.provisioned_at IS NOT NULL AND a.domain != ''
        AND ${inboxId === undefined ? sql`1 = 1` : sql`s.inbox_id = ${inboxId}`}
      ORDER BY address`;
  });

/** When the inbox's assistant was switched on (ADR 0020); undefined when it is off. Only operators write it. */
export const assistedSince = (inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ since: number }>`SELECT since FROM assisted_inboxes WHERE inbox_id = ${inboxId}`;
    return row?.since;
  });

export const alertRecipients = (inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ address: string }>`SELECT address FROM attended_alert_recipients WHERE inbox_id = ${inboxId} ORDER BY address`;
  });

export const overQuotaInboxes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ id: string; quota_revision: number }>`
    SELECT id, quota_revision FROM inboxes WHERE over_quota = 1 AND status != 'deleted' AND provisioned_at IS NOT NULL`;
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

/**
 * Drops attempt records older than the sweep window: their mail is no longer
 * swept. A record at the re-enqueue cap stays: it marks orphaned raw mail for
 * the control-plane retention job, which deletes both (ADR 0010).
 */
export const pruneReconciliationAttempts = (before: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM reconciliation_attempts WHERE last_attempt_at < ${before} AND limit_reported = 0`;
  });

/**
 * Raw keys the sweep gave up on at its re-enqueue cap whose mail arrived
 * before `before`, oldest attempt first, for the orphaned raw mail step
 * (ADR 0010). A message id is a UUIDv7 of its arrival, so the age comes from
 * the key (`<inboxId>/<messageId>/raw.eml`, mail-keys.ts). Deleted inboxes
 * are left out: their purge removes their mail and these records.
 */
export const orphanedRawKeys = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ r2_key: string }>`SELECT a.r2_key FROM reconciliation_attempts a
      JOIN inboxes i ON i.id = substr(a.r2_key, 1, instr(a.r2_key, '/') - 1)
      WHERE a.limit_reported = 1 AND i.status <> 'deleted'
        AND substr(a.r2_key, instr(a.r2_key, '/') + 1, 36) < ${firstMessageIdAt(before)}
      ORDER BY a.last_attempt_at LIMIT ${limit}`;
    return rows.map(({ r2_key }) => r2_key);
  });

/** Drops the sweep's records of these raw keys. */
export const forgetReconciliationAttempts = (r2Keys: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM reconciliation_attempts WHERE r2_key IN (SELECT value FROM json_each(${JSON.stringify(r2Keys)}))`;
  });

/**
 * Moves capped records to the back of the orphaned raw mail step's queue, so
 * an inbox that keeps failing cannot hold up the others. Their attempts are
 * used up, so the sweep's spacing no longer reads this time.
 */
export const deferCappedReconciliationAttempts = (r2Keys: ReadonlyArray<string>, now: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE reconciliation_attempts SET last_attempt_at = ${now}
      WHERE limit_reported = 1 AND r2_key IN (SELECT value FROM json_each(${JSON.stringify(r2Keys)}))`;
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

/**
 * Stores a dead letter, unless it names a deleted inbox: the deletion's purge
 * drops that inbox's dead letters once, so a late one must not bring its
 * envelope addresses back (ADR 0005, ADR 0010). The check and the insert are
 * one statement, so a purge cannot slip between them.
 */
export const recordDeadLetter = (queue: string, body: unknown, attempts: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const json = JSON.stringify(body);
    yield* sql`INSERT INTO dead_letters (queue, body, attempts, received_at)
      SELECT ${queue}, ${json}, ${attempts}, ${Date.now()}
      WHERE NOT EXISTS (SELECT 1 FROM inboxes WHERE id = json_extract(${json}, '$.inboxId') AND status = 'deleted')`;
  });
