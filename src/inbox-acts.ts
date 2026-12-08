/**
 * The act pipeline inside the inbox Durable Object (spec #36, research note
 * `agent-actions-and-decisions.md` §3–§5): every agent act (state, labels,
 * decisions) runs these steps in ONE `withTransaction`, which closes the DO's
 * input gate, so concurrent same-key retries and version races serialise
 * (spike 0006, question 5):
 *
 * 1. sweep at most `SWEEP_BATCH` expired idempotency keys and old budget rows;
 * 2. idempotency lookup by (principal, key): a different fingerprint is
 *    `idempotency_key_reused`; the same one replays the stored success if the
 *    message is still delivered (else `not_found`);
 * 3. the message must be delivered (`not_found`), and match `expectedVersion`
 *    when given (`version_mismatch`, with the current state and version);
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
import type { AgentActionLimits } from "./env.ts";
import type { AgentState } from "./inbox-do.ts";

/** Expired keys and stale budget rows removed per act, at most. */
const SWEEP_BATCH = 50;
const DAY_MS = 86_400_000;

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
  yield* sql`CREATE TABLE idempotency_keys (
    principal_id TEXT NOT NULL,
    idem_key TEXT NOT NULL CHECK (length(idem_key) BETWEEN 1 AND 255),
    fingerprint TEXT NOT NULL,
    response TEXT NOT NULL CHECK (json_valid(response)),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (principal_id, idem_key)
  ) WITHOUT ROWID`;
  yield* sql`CREATE INDEX idempotency_keys_expiry ON idempotency_keys(expires_at)`;
  // Applied acts per principal and UTC day ('YYYY-MM-DD'): the exact daily budget.
  yield* sql`CREATE TABLE act_budget (
    principal_id TEXT NOT NULL,
    day TEXT NOT NULL,
    used INTEGER NOT NULL CHECK (used > 0),
    PRIMARY KEY (principal_id, day)
  ) WITHOUT ROWID`;
  yield* sql`CREATE INDEX act_budget_day ON act_budget(day)`;
  // One row per act that reached the inbox. No foreign key to messages: the
  // audit outlives message retention (its own period is not set yet); it is
  // deleted only with the inbox. Never a token, request body or free text.
  yield* sql`CREATE TABLE act_audit (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    principal_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    message_id TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN
      ('applied', 'no_op', 'replayed', 'not_found', 'version_mismatch', 'idempotency_key_reused', 'daily_budget_exhausted',
       'label_limit_exceeded')),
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
  /** The operation's name, as on MCP (`set_state`): the audit's `operation`. */
  readonly operation: string;
  /** Plans the change, or refuses it (a `PlanRefusal`): the request cannot apply to the message as it is. */
  readonly plan: (current: CurrentMessage) => Effect.Effect<ActPlan<A> | R, SqlError, Sql>;
}

/** A mutation's refusal from `plan`: audited, no key stored, no charge. */
export type PlanRefusal = { readonly ok: false; readonly failure: "label_limit_exceeded"; readonly limit: number };

export type ActFailure =
  | { readonly ok: false; readonly failure: "not_found" }
  | { readonly ok: false; readonly failure: "idempotency_key_reused" }
  | { readonly ok: false; readonly failure: "version_mismatch"; readonly current: CurrentMessage }
  | { readonly ok: false; readonly failure: "daily_budget_exhausted"; readonly retryAfterSeconds: number };

/** An act's result; `R` is the refusals its mutation's plan can return. */
export type ActOutcome<A, R extends PlanRefusal = never> = { readonly ok: true; readonly replayed: boolean; readonly body: A } | ActFailure | R;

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
  // Yesterday's rows are no longer read; keep them a day for inspection.
  yield* sql`DELETE FROM act_budget WHERE (principal_id, day) IN (
    SELECT principal_id, day FROM act_budget WHERE day < ${utcDay(now - DAY_MS)} ORDER BY day LIMIT ${SWEEP_BATCH})`;
});

/** Runs one act; call inside `sql.withTransaction`. */
export const runAct = <A, R extends PlanRefusal = never>(request: ActRequest, mutation: ActMutation<A, R>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = Date.now();
    const audit = (outcome: string, changeSequence: number | null = null, details: AuditDetails | null = null) =>
      sql`INSERT INTO act_audit (at, principal_id, key_id, operation, message_id, outcome, change_sequence, details)
        VALUES (${now}, ${request.principalId}, ${request.keyId}, ${mutation.operation}, ${request.messageId}, ${outcome},
          ${changeSequence}, ${details === null ? null : JSON.stringify(details)})`;
    const fail = <F extends ActFailure | R>(failure: F) => audit(failure.failure).pipe(Effect.as(failure));

    yield* sweep(now);
    const [stored] = yield* sql<{ fingerprint: string; response: string }>`
      SELECT fingerprint, response FROM idempotency_keys
      WHERE principal_id = ${request.principalId} AND idem_key = ${request.idempotencyKey} AND expires_at > ${now}`;
    const [message] = yield* sql<CurrentMessage>`
      SELECT agent_state, version FROM messages WHERE id = ${request.messageId} AND state = 'delivered'`;

    if (stored !== undefined) {
      if (stored.fingerprint !== request.fingerprint) return yield* fail({ ok: false, failure: "idempotency_key_reused" } as const);
      if (message === undefined) return yield* fail({ ok: false, failure: "not_found" } as const);
      yield* audit("replayed");
      return { ok: true, replayed: true, body: JSON.parse(stored.response) as A } as ActOutcome<A, R>;
    }
    if (message === undefined) return yield* fail({ ok: false, failure: "not_found" } as const);
    if (request.expectedVersion !== undefined && request.expectedVersion !== message.version) {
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
    yield* sql`INSERT INTO idempotency_keys (principal_id, idem_key, fingerprint, response, created_at, expires_at)
      VALUES (${request.principalId}, ${request.idempotencyKey}, ${request.fingerprint}, ${JSON.stringify(body)},
        ${now}, ${now + request.limits.idempotencyRetentionSeconds * 1000})`;
    yield* audit(changeSequence === null ? "no_op" : "applied", changeSequence, plan.details ?? null);
    return { ok: true, replayed: false, body } as ActOutcome<A, R>;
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
      return { ok: false, failure: "label_limit_exceeded", limit: MAX_LABELS_PER_MESSAGE } as const satisfies PlanRefusal;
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
export const labelsMutation = (messageId: string, edit: LabelEdit, actor: Actor): ActMutation<MessageLabelsBody, PlanRefusal> => ({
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
