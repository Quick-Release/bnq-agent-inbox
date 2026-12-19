/**
 * The act pipeline inside the inbox Durable Object (spec #36, research note
 * `agent-actions-and-decisions.md` §3–§5): every agent act (state, labels,
 * decisions) runs these steps in ONE `withTransaction`, which closes the DO's
 * input gate, so concurrent same-key retries and version races serialise
 * (spike 0006, question 5):
 *
 * 1. sweep at most `SWEEP_BATCH` expired idempotency keys and old budget rows;
 * 2. the message must be delivered and, unless the mutation is a deletion,
 *    not pending deletion (`not_found`, whatever the key stood for);
 * 3. idempotency lookup by (principal, key): a different fingerprint is
 *    `idempotency_key_reused`; the same one replays the stored success. Then
 *    the message must match `expectedVersion` when given (`version_mismatch`,
 *    with the current state and version), unless it is already pending
 *    deletion: deleting it again is a no-op whatever the version;
 * 4. the operation's `ActMutation` plans the change. No change (a no-op)
 *    succeeds at the current version and spends no daily unit;
 * 5. an effective change checks the exact daily budget per (principal, inbox,
 *    UTC day) (`daily_budget_exhausted`), spends one unit, takes the next
 *    inbox-wide change sequence, writes the change and sets the message's
 *    `version` to that sequence;
 * 6. a success is stored under the key for replay; every outcome writes one
 *    `act_audit` row (no request body, token or free text).
 *
 * Failures are returned as values (ADR 0004 style), so the transaction still
 * commits their audit row; they store no key, so a failed request can be
 * retried. Authorization is the Worker's: it checks the grant before calling.
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { v7 as uuidv7 } from "uuid";
import type { AgentActionLimits } from "./env.ts";
import type { AgentState } from "./message-view.ts";
import { DAY_MS } from "./time.ts";

/** Expired keys and stale budget rows removed per act, at most. */
const SWEEP_BATCH = 50;

/**
 * The act tables, created by the inbox's `1_init` migration. The change
 * counter keeps the inbox-wide change sequence: a message's `version` is the
 * sequence of its last effective agent change (0 until then).
 */
export const createActTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE change_counter (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_value INTEGER NOT NULL
  )`;
  yield* sql`INSERT INTO change_counter (id, last_value) VALUES (1, 0)`;
  // Successful acts, for replay within the retention window. The inbox is implicit.
  // `response` can quote mail data (a decision's text), so it follows message
  // retention: the trigger erases it with the message (ADR 0009). The
  // fingerprint and expiry stay, so the key still stands for its request.
  yield* sql`CREATE TABLE idempotency_keys (
    principal_id TEXT NOT NULL,
    idem_key TEXT NOT NULL CHECK (length(idem_key) BETWEEN 1 AND 255),
    fingerprint TEXT NOT NULL,
    message_id TEXT NOT NULL,
    response TEXT CHECK (response IS NULL OR json_valid(response)),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (principal_id, idem_key)
  ) WITHOUT ROWID`;
  yield* sql`CREATE INDEX idempotency_keys_expiry ON idempotency_keys(expires_at)`;
  yield* sql`CREATE INDEX idempotency_keys_message ON idempotency_keys(message_id)`;
  yield* sql`CREATE TRIGGER erase_replay_content AFTER DELETE ON messages
    BEGIN
      UPDATE idempotency_keys SET response = NULL WHERE message_id = OLD.id;
    END`;
  // Applied acts per principal and UTC day ('YYYY-MM-DD'): the exact daily budget.
  yield* sql`CREATE TABLE act_budget (
    principal_id TEXT NOT NULL,
    day TEXT NOT NULL,
    used INTEGER NOT NULL CHECK (used > 0),
    PRIMARY KEY (principal_id, day)
  ) WITHOUT ROWID`;
  yield* sql`CREATE INDEX act_budget_day ON act_budget(day)`;
  // One row per act that reached the inbox. No foreign key to messages: the
  // audit outlives message retention, kept a year after each act (ADR 0010:
  // the maintenance call prunes it) or until the inbox goes. Never a token,
  // request body or free text.
  yield* sql`CREATE TABLE act_audit (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    principal_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    -- NULL when no delivered message matched: the caller's text never lands here.
    message_id TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN
      ('applied', 'no_op', 'replayed', 'not_found', 'version_mismatch', 'idempotency_key_reused', 'daily_budget_exhausted',
       'label_limit_exceeded', 'invalid_supersedes')),
    change_sequence INTEGER,
    details TEXT CHECK (details IS NULL OR json_valid(details))
  )`;
  yield* sql`CREATE INDEX act_audit_at ON act_audit(at, id)`;
  // Agent labels (ticket #44): bounded lowercase ASCII names, with who added
  // each one. Deleted with their message; removing a label deletes its row
  // (the audit keeps the history).
  yield* sql`CREATE TABLE message_labels (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 64
      AND label GLOB '[a-z0-9]*' AND label NOT GLOB '*[^a-z0-9._:-]*'),
    added_by TEXT NOT NULL,
    added_key_id TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, label)
  ) WITHOUT ROWID`;
  yield* sql`CREATE INDEX message_labels_label ON message_labels(label, message_id)`;
  // Decisions (ticket #45, ADR 0009): append-only, deleted only with their
  // message (or inbox). `change_sequence` is the version the message took, so
  // it orders a message's history. `summary` and `data` are agent-written,
  // stored raw and cleaned on read; they never reach the audit or Banquinha.
  // The size checks repeat `MAX_SUMMARY_BYTES` and `MAX_DATA_BYTES` (DDL takes no parameters).
  yield* sql`CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    principal_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,
    change_sequence INTEGER NOT NULL,
    summary TEXT NOT NULL CHECK (length(CAST(summary AS BLOB)) BETWEEN 1 AND 4096),
    data TEXT CHECK (data IS NULL OR (json_valid(data) AND json_type(data) = 'object'
      AND length(CAST(data AS BLOB)) <= 16384)),
    supersedes TEXT REFERENCES decisions(id),
    applied TEXT NOT NULL CHECK (json_valid(applied))
  )`;
  yield* sql`CREATE INDEX decisions_message ON decisions(message_id, change_sequence)`;
  yield* sql`CREATE TRIGGER decisions_append_only BEFORE UPDATE ON decisions
    BEGIN SELECT RAISE(ABORT, 'decisions are append-only'); END`;
});

/**
 * Rebuilds `act_audit` with `invalid_state` among its outcomes (ADR 0018), for
 * the inbox's `5_agent_deletion` migration: a CHECK cannot be widened in
 * place. Nothing references the table, so a copy keeps every row and id.
 */
export const widenActAuditOutcomes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE act_audit RENAME TO act_audit_before_deletion`;
  yield* sql`CREATE TABLE act_audit (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    principal_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    -- NULL when no delivered message matched: the caller's text never lands here.
    message_id TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN
      ('applied', 'no_op', 'replayed', 'not_found', 'version_mismatch', 'idempotency_key_reused', 'daily_budget_exhausted',
       'label_limit_exceeded', 'invalid_supersedes', 'invalid_state')),
    change_sequence INTEGER,
    details TEXT CHECK (details IS NULL OR json_valid(details))
  )`;
  yield* sql`INSERT INTO act_audit (id, at, principal_id, key_id, operation, message_id, outcome, change_sequence, details)
    SELECT id, at, principal_id, key_id, operation, message_id, outcome, change_sequence, details FROM act_audit_before_deletion`;
  // Dropping the old table drops its index, whose name the new one takes.
  yield* sql`DROP TABLE act_audit_before_deletion`;
  yield* sql`CREATE INDEX act_audit_at ON act_audit(at, id)`;
});

/** Who acts and under which key: from the credential and the request, checked by the Worker. */
export interface ActRequest {
  readonly principalId: string;
  readonly keyId: string;
  /** The decoded idempotency key, 1–255 visible ASCII characters. */
  readonly idempotencyKey: string;
  /** Hex SHA-256 of operation, target and normalised input (`agent-acts.ts`). */
  readonly fingerprint: string;
  readonly messageId: string;
  readonly expectedVersion?: number | undefined;
  readonly limits: AgentActionLimits;
}

/** A message's shared state before the change. */
export interface CurrentMessage {
  readonly agent_state: AgentState;
  readonly version: number;
}

/** What the pipeline reads of the target: its shared state, and whether an agent already deleted it. */
interface TargetMessage extends CurrentMessage {
  readonly pending_deletion: boolean;
}

/** Small typed audit details: what changed, never free text. */
export type AuditDetails = Readonly<Record<string, string | number | boolean | null | ReadonlyArray<string>>>;

type Sql = SqlClient.SqlClient;

export interface ActPlan<A> {
  /** Writes the change; `null` for a no-op. The pipeline then sets the message's `version` itself. */
  readonly change: ((changeSequence: number) => Effect.Effect<void, SqlError, Sql>) | null;
  /** Builds the success body after the change (or none), from the stored state. Stored for replay. */
  readonly respond: Effect.Effect<A, SqlError, Sql>;
  readonly details?: AuditDetails;
}

/** What an operation plugs into the pipeline. */
export interface ActMutation<A, R extends PlanRefusal = never> {
  /**
   * The audit's `operation`: the MCP tool name (`set_state`,
   * `record_decision`), or `labels` for every label edit (HTTP `/labels`,
   * `add_labels`, `remove_labels`), as in its request fingerprint.
   */
  readonly operation: string;
  /**
   * Whether the act reaches a message pending deletion: only a deletion does
   * (ADR 0018). For every other act such a message is `not_found`.
   */
  readonly reachesPendingDeletion?: boolean;
  /** Plans the change, or refuses it (a `PlanRefusal`): the request cannot apply to the message as it is. */
  readonly plan: (current: TargetMessage) => Effect.Effect<ActPlan<A> | R, SqlError, Sql>;
}

/** A mutation's refusal from `plan`: audited, no key stored, no charge. */
export type PlanRefusal = LabelLimitRefusal | SupersedesRefusal | InvalidStateRefusal;
/** What a decision's plan can refuse. */
export type DecisionRefusal = LabelLimitRefusal | SupersedesRefusal;
export type LabelLimitRefusal = { readonly ok: false; readonly failure: "label_limit_exceeded"; readonly limit: number };
export type SupersedesRefusal = { readonly ok: false; readonly failure: "invalid_supersedes" };
/** The message's state does not allow the act: a deletion of a message not `processed` or `ignored` (ADR 0018). */
export type InvalidStateRefusal = { readonly ok: false; readonly failure: "invalid_state"; readonly current: CurrentMessage };

export type ActFailure =
  | { readonly ok: false; readonly failure: "not_found" }
  | { readonly ok: false; readonly failure: "idempotency_key_reused" }
  | { readonly ok: false; readonly failure: "version_mismatch"; readonly current: CurrentMessage }
  | { readonly ok: false; readonly failure: "daily_budget_exhausted"; readonly retryAfterSeconds: number };

/** An act's result; `R` is the refusals its mutation's plan can return. */
export type ActOutcome<A, R extends PlanRefusal = never> =
  | {
    readonly ok: true;
    readonly replayed: boolean;
    /** This request changed the message (not a replay or a no-op). */
    readonly applied: boolean;
    readonly body: A;
  }
  | ActFailure
  | R;

/** The UTC day of a timestamp, `YYYY-MM-DD`. */
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

/** Whole seconds until the next UTC midnight, at least 1. */
export const secondsToUtcMidnight = (at: number) => Math.max(1, Math.ceil((DAY_MS - (at % DAY_MS)) / 1000));

/** Takes the next inbox-wide change sequence; only inside an act transaction. */
export const nextChangeSequence = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [counter] = yield* sql<{ last_value: number }>`
    UPDATE change_counter SET last_value = last_value + 1 WHERE id = 1 RETURNING last_value`;
  return counter!.last_value;
});

const sweep = Effect.fnUntraced(function* (now: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM idempotency_keys WHERE (principal_id, idem_key) IN (
    SELECT principal_id, idem_key FROM idempotency_keys WHERE expires_at <= ${now} ORDER BY expires_at LIMIT ${SWEEP_BATCH})`;
  yield* pruneActBudget(now, SWEEP_BATCH);
});

/**
 * Deletes at most `limit` daily budget rows older than yesterday, oldest
 * first; returns how many. Yesterday's rows are no longer read; they are kept
 * a day for inspection. Each act runs it, and so does the scheduled
 * maintenance, for an inbox that sees no further acts (ADR 0010).
 */
export const pruneActBudget = Effect.fnUntraced(function* (now: number, limit: number) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ day: string }>`DELETE FROM act_budget WHERE (principal_id, day) IN (
    SELECT principal_id, day FROM act_budget WHERE day < ${utcDay(now - DAY_MS)} ORDER BY day LIMIT ${limit})
    RETURNING day`;
  return rows.length;
});

/** Runs one act; call inside `sql.withTransaction`. */
export const runAct = <A, R extends PlanRefusal = never>(request: ActRequest, mutation: ActMutation<A, R>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = Date.now();
    yield* sweep(now);
    const [row] = yield* sql<CurrentMessage & { pending_deletion: 0 | 1 }>`
      SELECT agent_state, version, pending_deletion_at IS NOT NULL AS pending_deletion
      FROM messages WHERE id = ${request.messageId} AND state = 'delivered'`;
    const message: TargetMessage | undefined = row === undefined || (row.pending_deletion === 1 && mutation.reachesPendingDeletion !== true)
      ? undefined
      : { agent_state: row.agent_state, version: row.version, pending_deletion: row.pending_deletion === 1 };
    // The audit names only a message that exists: never the caller's text for one that does not.
    const target = message === undefined ? null : request.messageId;
    const audit = (outcome: string, changeSequence: number | null = null, details: AuditDetails | null = null) =>
      sql`INSERT INTO act_audit (at, principal_id, key_id, operation, message_id, outcome, change_sequence, details)
        VALUES (${now}, ${request.principalId}, ${request.keyId}, ${mutation.operation}, ${target}, ${outcome},
          ${changeSequence}, ${details === null ? null : JSON.stringify(details)})`;
    const fail = <F extends ActFailure | R>(failure: F) => audit(failure.failure).pipe(Effect.as(failure));

    // Visibility first: a gone message is `not_found` whatever its key stood for.
    if (message === undefined) return yield* fail({ ok: false, failure: "not_found" } as const);
    // The message is delivered, so its replay content was never erased: `response` is set.
    const [stored] = yield* sql<{ fingerprint: string; response: string }>`
      SELECT fingerprint, response FROM idempotency_keys
      WHERE principal_id = ${request.principalId} AND idem_key = ${request.idempotencyKey} AND expires_at > ${now}`;
    if (stored !== undefined) {
      if (stored.fingerprint !== request.fingerprint) return yield* fail({ ok: false, failure: "idempotency_key_reused" } as const);
      yield* audit("replayed");
      return { ok: true, replayed: true, applied: false, body: JSON.parse(stored.response) as A } as ActOutcome<A, R>;
    }
    // A message already pending deletion has the outcome a deletion asks for, whatever version the caller saw.
    if (request.expectedVersion !== undefined && request.expectedVersion !== message.version && !message.pending_deletion) {
      return yield* fail({ ok: false, failure: "version_mismatch", current: { agent_state: message.agent_state, version: message.version } } as const);
    }

    const plan = yield* mutation.plan(message);
    if ("ok" in plan) return yield* fail(plan as R);
    let changeSequence: number | null = null;
    if (plan.change !== null) {
      const day = utcDay(now);
      const [budget] = yield* sql<{ used: number }>`
        SELECT used FROM act_budget WHERE principal_id = ${request.principalId} AND day = ${day}`;
      if ((budget?.used ?? 0) >= request.limits.dailyActsPerPrincipal) {
        return yield* fail({ ok: false, failure: "daily_budget_exhausted", retryAfterSeconds: secondsToUtcMidnight(now) } as const);
      }
      yield* sql`INSERT INTO act_budget (principal_id, day, used) VALUES (${request.principalId}, ${day}, 1)
        ON CONFLICT (principal_id, day) DO UPDATE SET used = used + 1`;
      changeSequence = yield* nextChangeSequence;
      yield* plan.change(changeSequence);
      yield* sql`UPDATE messages SET version = ${changeSequence} WHERE id = ${request.messageId}`;
    }
    const body = yield* plan.respond;
    // The lookup ignored any expired row for this key, but the sweep may not
    // have reached it yet (it is bounded): an expired key never blocks a new request.
    yield* sql`INSERT INTO idempotency_keys (principal_id, idem_key, fingerprint, message_id, response, created_at, expires_at)
      VALUES (${request.principalId}, ${request.idempotencyKey}, ${request.fingerprint}, ${request.messageId},
        ${JSON.stringify(body)}, ${now}, ${now + request.limits.idempotencyRetentionSeconds * 1000})
      ON CONFLICT (principal_id, idem_key) DO UPDATE SET fingerprint = excluded.fingerprint, message_id = excluded.message_id,
        response = excluded.response, created_at = excluded.created_at, expires_at = excluded.expires_at
      WHERE idempotency_keys.expires_at <= ${now}`;
    yield* audit(changeSequence === null ? "no_op" : "applied", changeSequence, plan.details ?? null);
    return { ok: true, replayed: false, applied: changeSequence !== null, body } as ActOutcome<A, R>;
  });

// ---------------------------------------------------------------------------
// Mutations

/** The state and version a state act answers with. */
export interface MessageStateBody {
  readonly id: string;
  readonly agent_state: AgentState;
  readonly version: number;
}

const readStateBody = (messageId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<MessageStateBody>`SELECT id, agent_state, version FROM messages WHERE id = ${messageId}`;
    return row!;
  });

/** `set_state`: any transition among the four states; the same state is a no-op. */
export const setStateMutation = (messageId: string, state: AgentState): ActMutation<MessageStateBody> => ({
  operation: "set_state",
  plan: (current) =>
    Effect.succeed({
      change: current.agent_state === state ? null : () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE messages SET agent_state = ${state} WHERE id = ${messageId}`;
        }),
      respond: readStateBody(messageId),
      details: { from: current.agent_state, to: state },
    }),
});

// ---------------------------------------------------------------------------
// Labels

/** Most agent labels one message carries. */
export const MAX_LABELS_PER_MESSAGE = 32;

/** One agent label as stored, with who added it. */
export interface LabelRecord {
  readonly name: string;
  readonly added_by: string;
  readonly added_at: number;
}

/** The message's agent labels, by name. */
export const readLabels = (messageId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<LabelRecord>`
      SELECT label AS name, added_by, added_at FROM message_labels WHERE message_id = ${messageId} ORDER BY label`;
  });

/** Labels to add and remove: disjoint sets of valid names (checked by the Worker). */
export interface LabelEdit {
  readonly add: ReadonlyArray<string>;
  readonly remove: ReadonlyArray<string>;
}

/** Who acts: written on the labels they add. */
export interface Actor {
  readonly principalId: string;
  readonly keyId: string;
}

/**
 * The effective part of a label edit on a message: names not yet on it to
 * add, names on it to remove. Empty both ways is a no-op. Refused when the
 * result would carry more than `MAX_LABELS_PER_MESSAGE`. Reusable by any act
 * that edits labels (decisions, #45): `write` runs inside the act's change.
 */
export const planLabelEdit = (messageId: string, edit: LabelEdit, actor: Actor) =>
  Effect.gen(function* () {
    const current = new Set((yield* readLabels(messageId)).map((label) => label.name));
    const added = edit.add.filter((name) => !current.has(name));
    const removed = edit.remove.filter((name) => current.has(name));
    if (current.size + added.length - removed.length > MAX_LABELS_PER_MESSAGE) {
      return { ok: false, failure: "label_limit_exceeded", limit: MAX_LABELS_PER_MESSAGE } as const satisfies LabelLimitRefusal;
    }
    const write = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = Date.now();
      if (removed.length > 0) yield* sql`DELETE FROM message_labels WHERE message_id = ${messageId} AND ${sql.in("label", removed)}`;
      for (const name of added) {
        yield* sql`INSERT INTO message_labels (message_id, label, added_by, added_key_id, added_at)
          VALUES (${messageId}, ${name}, ${actor.principalId}, ${actor.keyId}, ${now})`;
      }
    });
    return { ok: true, added, removed, write } as const;
  });

/** The state, version and labels a label act answers with. */
export interface MessageLabelsBody extends MessageStateBody {
  readonly labels: ReadonlyArray<LabelRecord>;
}

/** Label edits (HTTP `/labels`, MCP `add_labels` and `remove_labels`): adding a present label or removing an absent one is a no-op. */
export const labelsMutation = (messageId: string, edit: LabelEdit, actor: Actor): ActMutation<MessageLabelsBody, LabelLimitRefusal> => ({
  operation: "labels",
  plan: () =>
    Effect.gen(function* () {
      const planned = yield* planLabelEdit(messageId, edit, actor);
      if (!planned.ok) return planned;
      return {
        change: planned.added.length === 0 && planned.removed.length === 0 ? null : () => planned.write,
        respond: Effect.gen(function* () {
          return { ...(yield* readStateBody(messageId)), labels: yield* readLabels(messageId) };
        }),
        details: { labels_added: planned.added, labels_removed: planned.removed },
      };
    }),
});

// ---------------------------------------------------------------------------
// Decisions (ticket #45)

/** Most UTF-8 bytes in a decision's `summary`, and in its `data` object serialised as JSON. */
export const MAX_SUMMARY_BYTES = 4096;
export const MAX_DATA_BYTES = 16384;
/**
 * Most nested objects and arrays in `data`, the root object included. Far
 * below SQLite's JSON depth limit (1,000), which also applies to the replay
 * copy that wraps `data` in the act's answer.
 */
export const MAX_DATA_DEPTH = 32;

/** A decision row's columns as `DecisionRow` reads them. */
const DECISION_COLUMNS = "id, principal_id, key_id, recorded_at, change_sequence AS version, supersedes, summary, data, applied";

/** A JSON object, as decision `data` is written and read. */
export type JsonObject = { readonly [key: string]: unknown };

/** What a decision act asks for; validated by the Worker (sizes, names, disjoint label sets). */
export interface DecisionInput {
  readonly summary: string;
  readonly data?: JsonObject | undefined;
  /** An earlier decision on the same message that this one corrects. */
  readonly supersedes?: string | undefined;
  readonly state?: AgentState | undefined;
  readonly labels: LabelEdit;
}

/** What a decision changed, as recorded with it: only the effective parts. */
export interface DecisionApplied {
  readonly state: { readonly from: AgentState; readonly to: AgentState } | null;
  readonly labels_added: ReadonlyArray<string>;
  readonly labels_removed: ReadonlyArray<string>;
}

/** One decision as stored, raw: `summary` and `data` are cleaned by the Worker on read. */
export interface DecisionRecord {
  readonly id: string;
  readonly principal_id: string;
  readonly key_id: string;
  readonly recorded_at: number;
  /** The change sequence the decision took: the message's version after it. */
  readonly version: number;
  readonly supersedes: string | null;
  readonly summary: string;
  readonly data: JsonObject | null;
  readonly applied: DecisionApplied;
}

interface DecisionRow extends Omit<DecisionRecord, "data" | "applied"> {
  readonly data: string | null;
  readonly applied: string;
}

const toDecisionRecord = (row: DecisionRow): DecisionRecord => ({
  ...row,
  data: row.data === null ? null : JSON.parse(row.data) as JsonObject,
  applied: JSON.parse(row.applied) as DecisionApplied,
});

/** A message's decisions after `afterVersion`, oldest first; one more than `limit` tells the caller more follow. */
export const readDecisions = (messageId: string, afterVersion: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<DecisionRow>`
      SELECT ${sql.literal(DECISION_COLUMNS)} FROM decisions WHERE message_id = ${messageId} AND change_sequence > ${afterVersion}
      ORDER BY change_sequence LIMIT ${limit}`;
    return rows.map(toDecisionRecord);
  });

/** The decision act's answer: the decision, and the message's state, version and labels after it. */
export interface DecisionBody {
  readonly decision: DecisionRecord;
  readonly message: MessageLabelsBody;
}

/**
 * `record_decision`: appends a decision and applies its state and label
 * edits with it, as one act. Always effective (a new decision is a change,
 * even when its state and labels are already so): it advances the version
 * and spends one daily unit. Refused when `supersedes` names no decision on
 * this message, or the labels would exceed the limit.
 */
export const decisionMutation = (messageId: string, input: DecisionInput, actor: Actor): ActMutation<DecisionBody, DecisionRefusal> => ({
  operation: "record_decision",
  plan: (current) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (input.supersedes !== undefined) {
        const [target] = yield* sql`SELECT 1 FROM decisions WHERE id = ${input.supersedes} AND message_id = ${messageId}`;
        if (target === undefined) return { ok: false, failure: "invalid_supersedes" } as const;
      }
      const labels = yield* planLabelEdit(messageId, input.labels, actor);
      if (!labels.ok) return labels;
      const id = uuidv7();
      const state = input.state === undefined || input.state === current.agent_state ? null : { from: current.agent_state, to: input.state };
      const applied: DecisionApplied = { state, labels_added: labels.added, labels_removed: labels.removed };
      return {
        change: (changeSequence: number) =>
          Effect.gen(function* () {
            if (state !== null) yield* sql`UPDATE messages SET agent_state = ${state.to} WHERE id = ${messageId}`;
            yield* labels.write;
            yield* sql`INSERT INTO decisions
              (id, message_id, principal_id, key_id, recorded_at, change_sequence, summary, data, supersedes, applied)
              VALUES (${id}, ${messageId}, ${actor.principalId}, ${actor.keyId}, ${Date.now()}, ${changeSequence},
                ${input.summary}, ${input.data === undefined ? null : JSON.stringify(input.data)}, ${input.supersedes ?? null},
                ${JSON.stringify(applied)})`;
          }),
        respond: Effect.gen(function* () {
          const [row] = yield* sql<DecisionRow>`SELECT ${sql.literal(DECISION_COLUMNS)} FROM decisions WHERE id = ${id}`;
          return {
            decision: toDecisionRecord(row!),
            message: { ...(yield* readStateBody(messageId)), labels: yield* readLabels(messageId) },
          };
        }),
        // No free text: the summary and data stay in `decisions`.
        details: {
          decision_id: id,
          supersedes: input.supersedes ?? null,
          state_from: state?.from ?? null,
          state_to: state?.to ?? null,
          labels_added: labels.added,
          labels_removed: labels.removed,
        },
      };
    }),
});

// ---------------------------------------------------------------------------
// Agent deletion (ADR 0018)

/** A message's state and version after a deletion, and who deleted it when. */
export interface DeletedMessageBody extends MessageStateBody {
  readonly deleted_at: number;
  readonly deleted_by: string;
}

/** The only message states an agent may delete from: the message was read and decided. */
const DELETABLE_STATES: ReadonlyArray<AgentState> = ["processed", "ignored"];

/**
 * `delete_message`: marks a finished message pending deletion, with the
 * deleting principal and the time. It leaves every agent view at once and is
 * erased later (#215); its rows, R2 content and usage stay until then. A
 * message already pending deletion is a no-op, answered with the first
 * deletion. Any other state than `processed` or `ignored` is `invalid_state`.
 */
export const deleteMessageMutation = (messageId: string, actor: Actor): ActMutation<DeletedMessageBody, InvalidStateRefusal> => ({
  operation: "delete_message",
  reachesPendingDeletion: true,
  plan: (current) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (!current.pending_deletion && !DELETABLE_STATES.includes(current.agent_state)) {
        return { ok: false, failure: "invalid_state", current: { agent_state: current.agent_state, version: current.version } } as const;
      }
      return {
        change: current.pending_deletion ? null : () =>
          sql`UPDATE messages SET pending_deletion_at = ${Date.now()}, pending_deletion_by = ${actor.principalId}
            WHERE id = ${messageId}`.pipe(Effect.asVoid),
        respond: Effect.gen(function* () {
          const [row] = yield* sql<DeletedMessageBody>`SELECT id, agent_state, version,
              pending_deletion_at AS deleted_at, pending_deletion_by AS deleted_by
            FROM messages WHERE id = ${messageId}`;
          return row!;
        }),
        details: { state: current.agent_state },
      };
    }),
});
