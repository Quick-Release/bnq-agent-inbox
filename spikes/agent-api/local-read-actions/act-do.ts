// Question 5: the action schema of agent-actions-and-decisions.md §7 (copied,
// with a minimal `messages` table) and a `recordDecision` that follows §3 and
// §5, on `@effect/sql-sqlite-do` like the product InboxDO.
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import * as SqliteMigrator from "@effect/sql-sqlite-do/SqliteMigrator";
import { DurableObject } from "cloudflare:workers";
import { Effect, ManagedRuntime } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { decodeDecisionInput, fingerprint, type DecisionInput } from "./fingerprint.ts";

const IDEMPOTENCY_TTL_MS = 24 * 3_600_000;
const SWEEP_BATCH = 50;
const DAILY_BUDGET = 2_000;

const migrations = SqliteMigrator.fromRecord({
  "1_init": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Minimal stand-in for the product table: only what the act path touches.
    yield* sql`CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL CHECK (state IN ('delivered', 'quarantined')),
      delivery_sequence INTEGER UNIQUE,
      agent_state TEXT NOT NULL DEFAULT 'new'
        CHECK (agent_state IN ('new', 'processed', 'ignored', 'needs_human')
               AND (agent_state = 'new' OR state = 'delivered')),
      version INTEGER NOT NULL DEFAULT 0
    )`;
    yield* sql`CREATE TABLE attachments (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      attachment_index INTEGER NOT NULL,
      PRIMARY KEY (message_id, attachment_index)
    )`;
    yield* sql`CREATE INDEX messages_agent_state ON messages(agent_state, delivery_sequence) WHERE state = 'delivered'`;
    yield* sql`CREATE INDEX messages_changed ON messages(version) WHERE version > 0`;
    yield* sql`CREATE TABLE change_counter (id INTEGER PRIMARY KEY CHECK (id = 1), last_value INTEGER NOT NULL)`;
    yield* sql`INSERT INTO change_counter (id, last_value) VALUES (1, 0)`;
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
    yield* sql`CREATE TABLE decisions (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      principal_id TEXT NOT NULL,
      key_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      recorded_at INTEGER NOT NULL,
      change_seq INTEGER NOT NULL,
      summary TEXT NOT NULL CHECK (length(CAST(summary AS BLOB)) BETWEEN 1 AND 4096),
      data TEXT CHECK (data IS NULL OR (json_valid(data) AND json_type(data) = 'object'
                                        AND length(CAST(data AS BLOB)) <= 16384)),
      supersedes TEXT REFERENCES decisions(id),
      applied TEXT NOT NULL CHECK (json_valid(applied))
    )`;
    yield* sql`CREATE INDEX decisions_message ON decisions(message_id, recorded_at)`;
    yield* sql`CREATE TRIGGER decisions_append_only BEFORE UPDATE ON decisions
      BEGIN SELECT RAISE(ABORT, 'decisions are append-only'); END`;
    yield* sql`CREATE TABLE idempotency_keys (
      principal_id TEXT NOT NULL,
      idem_key TEXT NOT NULL CHECK (length(idem_key) BETWEEN 1 AND 255),
      fingerprint TEXT NOT NULL,
      status INTEGER NOT NULL CHECK (status BETWEEN 200 AND 299),
      response TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY (principal_id, idem_key)
    ) WITHOUT ROWID`;
    yield* sql`CREATE INDEX idempotency_keys_expiry ON idempotency_keys(expires_at)`;
    yield* sql`CREATE TABLE act_budget (
      principal_id TEXT NOT NULL,
      day INTEGER NOT NULL,
      used INTEGER NOT NULL CHECK (used >= 0),
      PRIMARY KEY (principal_id, day)
    ) WITHOUT ROWID`;
    yield* sql`CREATE TABLE activity (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      principal_id TEXT NOT NULL,
      key_id TEXT NOT NULL,
      request_id TEXT,
      operation TEXT NOT NULL CHECK (operation IN ('set_state', 'labels', 'record_decision')),
      message_id TEXT,
      outcome TEXT NOT NULL CHECK (outcome IN
        ('ok', 'replayed', 'version_mismatch', 'budget_exhausted', 'invalid', 'not_found')),
      change_seq INTEGER,
      details TEXT CHECK (details IS NULL OR json_valid(details))
    )`;
    yield* sql`CREATE INDEX activity_at ON activity(at, id)`;
    yield* sql`CREATE TABLE message_reads (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      principal_id TEXT NOT NULL,
      first_read_at INTEGER NOT NULL, last_read_at INTEGER NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY (message_id, principal_id)
    ) WITHOUT ROWID`;
  }),
});

export interface Actor {
  readonly principalId: string;
  readonly keyId: string;
  readonly requestId: string;
}

type Scalar = string | number | boolean | null;
/** Two levels of JSON object: enough for these bodies, and shallow enough for RPC stub types. */
type Json = Record<string, Scalar | Record<string, Scalar>>;

export interface ActResult {
  readonly status: number;
  readonly body: Json;
  readonly replayed: boolean;
}

/**
 * How the probe runs the act. `transaction` is the note's design. The others
 * check what the design depends on:
 * - `fingerprintInside`: the SHA-256 is computed inside the transaction;
 * - `timerInside`: a real timer (`setTimeout`) after the checks and again after the decision insert, inside the transaction;
 * - `noTransaction`: the same steps and timers with no `withTransaction` (the control).
 */
export type ActMode = "transaction" | "fingerprintInside" | "timerInside" | "noTransaction";

const sleep = (ms: number) => Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

export class ActProbeDO extends DurableObject {
  private readonly runtime;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.runtime = ManagedRuntime.make(SqliteClient.layer({ storage: ctx.storage }));
  }

  initialise(): Promise<void> {
    return this.ctx.blockConcurrencyWhile(() => this.runtime.runPromise(SqliteMigrator.run({ loader: migrations }).pipe(Effect.asVoid)));
  }

  addMessage(id: string, state: "delivered" | "quarantined" = "delivered"): void {
    const sql = this.ctx.storage.sql;
    const [next] = sql.exec<{ n: number }>("SELECT coalesce(max(delivery_sequence), 0) + 1 AS n FROM messages").toArray();
    sql.exec("INSERT INTO messages (id, state, delivery_sequence) VALUES (?, ?, ?)", id, state, state === "delivered" ? next!.n : null);
  }

  /** Plain synchronous reads, outside the Effect client. */
  snapshot(messageId: string) {
    const sql = this.ctx.storage.sql;
    return {
      message: sql.exec("SELECT agent_state, version FROM messages WHERE id = ?", messageId).toArray()[0] ?? null,
      decisions: sql.exec<{ id: string; idempotency_key: string }>(
        "SELECT id, idempotency_key FROM decisions WHERE message_id = ? ORDER BY change_seq", messageId).toArray(),
      keys: sql.exec<{ idem_key: string }>("SELECT idem_key FROM idempotency_keys").toArray().length,
      activity: sql.exec<{ outcome: string; n: number }>(
        "SELECT outcome, count(*) AS n FROM activity WHERE message_id = ? GROUP BY outcome ORDER BY outcome", messageId).toArray(),
      counter: sql.exec<{ last_value: number }>("SELECT last_value FROM change_counter").toArray()[0]!.last_value,
    };
  }

  async recordDecision(actor: Actor, idemKey: string, messageId: string, rawInput: unknown, mode: ActMode = "transaction", pauseMs = 1): Promise<ActResult> {
    const decoded = decodeDecisionInput(rawInput);
    if (decoded._tag === "Failure") return { status: 400, body: { code: "invalid_request" }, replayed: false };
    const input = decoded.value;
    const fpOutside = mode === "fingerprintInside" ? undefined : await fingerprint("record_decision", messageId, input);
    const steps = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = Date.now();
      const fp = fpOutside ?? (yield* Effect.promise(() => fingerprint("record_decision", messageId, input)));
      // Lazy sweep: at most 50 expired keys, by row value (the note's form).
      yield* sql`DELETE FROM idempotency_keys WHERE (principal_id, idem_key) IN (
        SELECT principal_id, idem_key FROM idempotency_keys WHERE expires_at <= ${now} ORDER BY expires_at LIMIT ${SWEEP_BATCH})`;
      const [stored] = yield* sql<{ fingerprint: string; status: number; response: string }>`
        SELECT fingerprint, status, response FROM idempotency_keys
        WHERE principal_id = ${actor.principalId} AND idem_key = ${idemKey} AND expires_at > ${now}`;
      if (stored) {
        if (stored.fingerprint !== fp) return { status: 422, body: { code: "idempotency_key_reused" }, replayed: false };
        yield* sql`INSERT INTO activity (at, principal_id, key_id, request_id, operation, message_id, outcome)
          VALUES (${now}, ${actor.principalId}, ${actor.keyId}, ${actor.requestId}, 'record_decision', ${messageId}, 'replayed')`;
        return { status: stored.status, body: JSON.parse(stored.response) as Json, replayed: true };
      }
      const [message] = yield* sql<{ agent_state: string; version: number }>`
        SELECT agent_state, version FROM messages WHERE id = ${messageId} AND state = 'delivered'`;
      if (!message) return { status: 404, body: { code: "not_found" }, replayed: false };
      if (input.expected_version !== undefined && input.expected_version !== message.version) {
        yield* sql`INSERT INTO activity (at, principal_id, key_id, request_id, operation, message_id, outcome)
          VALUES (${now}, ${actor.principalId}, ${actor.keyId}, ${actor.requestId}, 'record_decision', ${messageId}, 'version_mismatch')`;
        return { status: 409, body: { code: "version_mismatch", agent_state: message.agent_state, version: message.version }, replayed: false };
      }
      // The timer modes pause between the checks and the writes, and again mid-write.
      if (mode === "timerInside" || mode === "noTransaction") yield* sleep(pauseMs);
      const day = Math.floor(now / 86_400_000);
      const [budget] = yield* sql<{ used: number }>`INSERT INTO act_budget (principal_id, day, used)
        VALUES (${actor.principalId}, ${day}, 1)
        ON CONFLICT (principal_id, day) DO UPDATE SET used = used + 1 RETURNING used`;
      if (budget!.used > DAILY_BUDGET) return { status: 429, body: { code: "daily_budget_exhausted" }, replayed: false };
      const [counter] = yield* sql<{ last_value: number }>`
        UPDATE change_counter SET last_value = last_value + 1 WHERE id = 1 RETURNING last_value`;
      const seq = counter!.last_value;
      const decisionId = crypto.randomUUID();
      const applied = JSON.stringify({ ...(input.state ? { state: input.state } : {}), ...(input.labels ?? {}) });
      yield* sql`INSERT INTO decisions (id, message_id, principal_id, key_id, idempotency_key, recorded_at, change_seq,
          summary, data, supersedes, applied)
        VALUES (${decisionId}, ${messageId}, ${actor.principalId}, ${actor.keyId}, ${idemKey}, ${now}, ${seq},
          ${input.summary}, ${input.data === undefined ? null : JSON.stringify(input.data)}, ${input.supersedes ?? null}, ${applied})`;
      if (mode === "timerInside" || mode === "noTransaction") yield* sleep(pauseMs);
      yield* sql`UPDATE messages SET version = ${seq}, agent_state = ${input.state ?? message.agent_state} WHERE id = ${messageId}`;
      for (const label of input.labels?.add ?? []) {
        yield* sql`INSERT OR IGNORE INTO message_labels (message_id, label, added_by, added_key_id, added_at)
          VALUES (${messageId}, ${label}, ${actor.principalId}, ${actor.keyId}, ${now})`;
      }
      for (const label of input.labels?.remove ?? []) {
        yield* sql`DELETE FROM message_labels WHERE message_id = ${messageId} AND label = ${label}`;
      }
      const body = { decision: { id: decisionId, change_seq: seq }, message: { id: messageId, version: seq, agent_state: input.state ?? message.agent_state } };
      yield* sql`INSERT INTO idempotency_keys (principal_id, idem_key, fingerprint, status, response, created_at, expires_at)
        VALUES (${actor.principalId}, ${idemKey}, ${fp}, 201, ${JSON.stringify(body)}, ${now}, ${now + IDEMPOTENCY_TTL_MS})`;
      yield* sql`INSERT INTO activity (at, principal_id, key_id, request_id, operation, message_id, outcome, change_seq)
        VALUES (${now}, ${actor.principalId}, ${actor.keyId}, ${actor.requestId}, 'record_decision', ${messageId}, 'ok', ${seq})`;
      return { status: 201, body, replayed: false } satisfies ActResult;
    });
    return this.runtime.runPromise(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const run = mode === "noTransaction" ? steps : sql.withTransaction(steps);
      // A constraint failure is reported, not thrown, so the test sees it.
      return yield* run.pipe(Effect.catchTag("SqlError", (e) =>
        Effect.succeed<ActResult>({ status: 500, body: { code: "sql_error", message: String(e.cause ?? e.message) }, replayed: false })));
    }));
  }
}

export type { DecisionInput };
