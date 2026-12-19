/**
 * The inbox's audit, read for Banquinha (ADR 0004, Operations grilling): the
 * act audit as activity, and usage from the read counters and the act audit.
 * Queries for the inbox Durable Object; the rows hold no free text (ADR 0009).
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type {
  ActOutcomeV1, AgentStateV1, AuditCursorV1, DeleteMessageDetailsV1, InboxActivityPageV1, InboxActivityV1, InboxUsageV1,
  SetStateDetailsV1,
} from "./contract/provisioning.ts";
import { DAY_MS } from "./time.ts";

export interface ActivityQuery {
  readonly limit: number;
  readonly cursor?: AuditCursorV1 | undefined;
  readonly principalId?: string | undefined;
  readonly outcome?: ActOutcomeV1 | undefined;
}

interface ActAuditRow {
  readonly id: number;
  readonly at: number;
  readonly principal_id: string;
  readonly key_id: string;
  readonly operation: InboxActivityV1["operation"];
  readonly message_id: string | null;
  readonly outcome: ActOutcomeV1;
  readonly change_sequence: number | null;
  readonly details: string | null;
}

/** One page of the act audit, newest first, keyset-paged on (at, id). */
export const readActivity = (query: ActivityQuery) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const conditions = [
      query.cursor ? sql`(at, id) < (${query.cursor.at}, ${query.cursor.id})` : sql`1 = 1`,
      query.principalId === undefined ? sql`1 = 1` : sql`principal_id = ${query.principalId}`,
      query.outcome === undefined ? sql`1 = 1` : sql`outcome = ${query.outcome}`,
    ];
    const rows = yield* sql<ActAuditRow>`
      SELECT id, at, principal_id, key_id, operation, message_id, outcome, change_sequence, details
      FROM act_audit WHERE ${sql.and(conditions)}
      ORDER BY at DESC, id DESC LIMIT ${query.limit + 1}`;
    const page = rows.slice(0, query.limit);
    const last = rows.length > query.limit ? page.at(-1) : undefined;
    return {
      activity: page.map(activityView),
      nextCursor: last ? { at: last.at, id: last.id } : null,
    } satisfies InboxActivityPageV1;
  });

/** The details as `inbox-acts.ts` stores them, snake_case; the contract's are camelCase. */
interface StoredLabels {
  readonly labels_added: ReadonlyArray<string>;
  readonly labels_removed: ReadonlyArray<string>;
}
interface StoredDecision extends StoredLabels {
  readonly decision_id: string;
  readonly supersedes: string | null;
  readonly state_from: AgentStateV1 | null;
  readonly state_to: AgentStateV1 | null;
}

const parsed = <T>(details: string | null): T | null => details === null ? null : JSON.parse(details) as T;

const labelsView = (stored: StoredLabels) => ({ labelsAdded: stored.labels_added, labelsRemoved: stored.labels_removed });

const activityView = (row: ActAuditRow): InboxActivityV1 => {
  const fields = {
    at: row.at,
    principalId: row.principal_id,
    keyId: row.key_id,
    messageId: row.message_id,
    outcome: row.outcome,
    changeSequence: row.change_sequence,
  };
  switch (row.operation) {
    case "set_state":
      return { ...fields, operation: row.operation, details: parsed<SetStateDetailsV1>(row.details) };
    case "labels": {
      const stored = parsed<StoredLabels>(row.details);
      return { ...fields, operation: row.operation, details: stored && labelsView(stored) };
    }
    case "record_decision": {
      const stored = parsed<StoredDecision>(row.details);
      return {
        ...fields,
        operation: row.operation,
        details: stored && {
          decisionId: stored.decision_id,
          supersedes: stored.supersedes,
          stateFrom: stored.state_from,
          stateTo: stored.state_to,
          ...labelsView(stored),
        },
      };
    }
    case "delete_message":
      return { ...fields, operation: row.operation, details: parsed<DeleteMessageDetailsV1>(row.details) };
  }
};

/** The longest range `getInboxUsage` covers, in UTC days (ADR 0004). */
export const MAX_USAGE_DAYS = 31;


/** A range of whole UTC days, `from` and `to` included, as timestamps: `[start, end)`. */
export interface UsageRange {
  readonly from: string;
  readonly to: string;
  readonly start: number;
  readonly end: number;
}

/** The range of two `YYYY-MM-DD` days, or `undefined` unless both are real dates, in order, at most `MAX_USAGE_DAYS` apart. */
export const usageRange = (from: string, to: string): UsageRange | undefined => {
  const dayStart = (day: string) => {
    const at = Date.parse(`${day}T00:00:00Z`);
    // `Date.parse` rolls 2026-02-30 over to March: a real date reads back the same.
    return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day ? undefined : at;
  };
  const start = dayStart(from);
  const last = dayStart(to);
  if (start === undefined || last === undefined || last < start || (last - start) / DAY_MS + 1 > MAX_USAGE_DAYS) return undefined;
  return { from, to, start, end: last + DAY_MS };
};

/** Read counts by day, principal and operation, and applied acts by day and principal, over the range. */
export const readUsage = (range: UsageRange) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const reads = yield* sql<{ day: string; principal_id: string; operation: string; reads: number }>`
      SELECT day, principal_id, operation, reads FROM read_counters
      WHERE day BETWEEN ${range.from} AND ${range.to}
      ORDER BY day, principal_id, operation`;
    const acts = yield* sql<{ day: string; principal_id: string; applied: number }>`
      SELECT strftime('%Y-%m-%d', at / 1000, 'unixepoch') AS day, principal_id, count(*) AS applied FROM act_audit
      WHERE at >= ${range.start} AND at < ${range.end} AND outcome = 'applied'
      GROUP BY day, principal_id ORDER BY day, principal_id`;
    return {
      reads: reads.map((row) => ({ day: row.day, principalId: row.principal_id, operation: row.operation, reads: row.reads })),
      acts: acts.map((row) => ({ day: row.day, principalId: row.principal_id, applied: row.applied })),
    } satisfies InboxUsageV1;
  });
