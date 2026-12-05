/**
 * Spike 0006 probe inbox DO (questions 7, 8, 10, 11). A cut-down copy of the
 * product schema (`src/inbox-do.ts`: messages, attachments, `messages_fts`)
 * plus the act tables sketched in docs/research/agent-actions-and-decisions.md
 * §7. Every method reports the SQLite `rowsRead` / `rowsWritten` it caused.
 * Synthetic data only. Not product code.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    r2_key TEXT NOT NULL,
    from_header TEXT,
    subject TEXT,
    body_text TEXT,
    raw_size INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('delivered', 'quarantined')),
    delivery_sequence INTEGER UNIQUE,
    agent_state TEXT NOT NULL DEFAULT 'new'
      CHECK (agent_state IN ('new', 'processed', 'ignored', 'needs_human') AND (agent_state = 'new' OR state = 'delivered')),
    version INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS messages_agent_state ON messages(agent_state, delivery_sequence) WHERE state = 'delivered'`,
  `CREATE INDEX IF NOT EXISTS messages_changed ON messages(version) WHERE version > 0`,
  `CREATE TABLE IF NOT EXISTS attachments (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    attachment_index INTEGER NOT NULL,
    r2_key TEXT NOT NULL,
    filename TEXT,
    declared_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    PRIMARY KEY (message_id, attachment_index)
  )`,
  // As the product: rowid = delivery sequence (spike question 2 / 10).
  `CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    id UNINDEXED, subject, body, author_address, author_name, attachment_filenames,
    tokenize = 'unicode61 remove_diacritics 2'
  )`,
  `CREATE TABLE IF NOT EXISTS change_counter (id INTEGER PRIMARY KEY CHECK (id = 1), last_value INTEGER NOT NULL)`,
  `INSERT OR IGNORE INTO change_counter (id, last_value) VALUES (1, 0)`,
  `CREATE TABLE IF NOT EXISTS message_labels (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 64 AND label GLOB '[a-z0-9]*' AND label NOT GLOB '*[^a-z0-9._:-]*'),
    added_by TEXT NOT NULL,
    added_key_id TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, label)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS message_labels_label ON message_labels(label, message_id)`,
  `CREATE TABLE IF NOT EXISTS decisions (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    principal_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,
    change_seq INTEGER NOT NULL,
    summary TEXT NOT NULL CHECK (length(CAST(summary AS BLOB)) BETWEEN 1 AND 4096),
    data TEXT CHECK (data IS NULL OR (json_valid(data) AND json_type(data) = 'object' AND length(CAST(data AS BLOB)) <= 16384)),
    supersedes TEXT REFERENCES decisions(id),
    applied TEXT NOT NULL CHECK (json_valid(applied))
  )`,
  `CREATE INDEX IF NOT EXISTS decisions_message ON decisions(message_id, recorded_at)`,
  `CREATE TRIGGER IF NOT EXISTS decisions_append_only BEFORE UPDATE ON decisions BEGIN SELECT RAISE(ABORT, 'decisions are append-only'); END`,
  `CREATE TABLE IF NOT EXISTS idempotency_keys (
    principal_id TEXT NOT NULL,
    idem_key TEXT NOT NULL CHECK (length(idem_key) BETWEEN 1 AND 255),
    fingerprint TEXT NOT NULL,
    status INTEGER NOT NULL CHECK (status BETWEEN 200 AND 299),
    response TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (principal_id, idem_key)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS idempotency_keys_expiry ON idempotency_keys(expires_at)`,
  `CREATE TABLE IF NOT EXISTS act_budget (
    principal_id TEXT NOT NULL, day INTEGER NOT NULL, used INTEGER NOT NULL CHECK (used >= 0),
    PRIMARY KEY (principal_id, day)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    principal_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    request_id TEXT,
    operation TEXT NOT NULL CHECK (operation IN ('set_state', 'labels', 'record_decision')),
    message_id TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'replayed', 'version_mismatch', 'budget_exhausted', 'invalid', 'not_found')),
    change_seq INTEGER,
    details TEXT CHECK (details IS NULL OR json_valid(details))
  )`,
  `CREATE INDEX IF NOT EXISTS activity_at ON activity(at, id)`,
  `CREATE TABLE IF NOT EXISTS message_reads (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    principal_id TEXT NOT NULL,
    first_read_at INTEGER NOT NULL, last_read_at INTEGER NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY (message_id, principal_id)
  ) WITHOUT ROWID`,
];

/** Word list for the synthetic corpus; a few marker words have fixed frequencies. */
const WORDS = (
  "the of and to in is for on with as by at from this that be are it an or was not have has will can " +
  "order delivery payment account update meeting report project team customer service request support " +
  "please thanks regards hello review schedule confirm attached document price quote shipment status " +
  "week month today tomorrow monday friday office contract renewal reminder balance receipt question " +
  "answer change cancel approve pending complete ready issue ticket number reference summary details"
).split(" ");

/** Deterministic PRNG so local and deployed corpora are identical. */
const rng = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

export interface Counts {
  rowsRead: number;
  rowsWritten: number;
}

export interface Actor {
  readonly principalId: string;
  readonly keyId: string;
  readonly requestId: string;
}

export interface DecisionInput {
  readonly state?: "processed" | "ignored" | "needs_human";
  readonly labelsAdd?: ReadonlyArray<string>;
  readonly summary?: string;
  /** Run the 50-key expiry sweep inside the transaction. */
  readonly sweep: boolean;
  readonly operation: "set_state" | "record_decision";
}

export class ProbeInbox extends DurableObject<Env> {
  private trace: { colo: string; loc?: string } | undefined;
  private counts: Counts = { rowsRead: 0, rowsWritten: 0 };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Probe only: the product runs migrations in initialise() (ADR 0005).
    for (const statement of SCHEMA) ctx.storage.sql.exec(statement);
  }

  /** Runs one statement and adds its row counts. */
  private q<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: Array<SqlStorageValue>): Array<T> {
    const cursor = this.ctx.storage.sql.exec<T>(query, ...bindings);
    const rows = cursor.toArray();
    this.counts.rowsRead += cursor.rowsRead;
    this.counts.rowsWritten += cursor.rowsWritten;
    return rows;
  }

  private measured<T>(f: () => T): T & { counts: Counts } {
    this.counts = { rowsRead: 0, rowsWritten: 0 };
    const out = f();
    return { ...out, counts: this.counts };
  }

  /** Where this object runs: the colo of its outbound requests (question 7/8). */
  async where() {
    if (this.trace === undefined) {
      const text = await (await fetch("https://www.cloudflare.com/cdn-cgi/trace")).text();
      const field = (name: string) => text.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1];
      this.trace = { colo: field("colo") ?? "?", loc: field("loc") };
    }
    return { ...this.trace, messages: Number(this.ctx.storage.sql.exec("SELECT count(*) AS n FROM messages").one().n) };
  }

  ping() {
    return { ok: true };
  }

  /** Synthetic messages `from`..`from+n-1`; marker words: invoice ~30 %, acme ~1 %, zebra ~0.1 %. */
  seed(from: number, n: number, readable: boolean) {
    return this.measured(() => {
      this.ctx.storage.transactionSync(() => {
        for (let i = from; i < from + n; i++) {
          const r = rng(i + 1);
          const pick = (k: number) => Array.from({ length: k }, () => WORDS[Math.floor(r() * WORDS.length)]).join(" ");
          const markers = [r() < 0.3 ? "invoice" : "", r() < 0.01 ? "acme" : "", r() < 0.001 ? "zebra" : ""].join(" ");
          const subject = readable ? `Invoice ${1000 + i} for order ${5000 + i}` : `${pick(5)} ${markers}`.trim();
          const body = readable
            ? `Hello,\n\nPlease find invoice ${1000 + i} attached. Amount due: ${(i * 37) % 900 + 100}.00 EUR by Friday.\n\nRegards,\nSynthetic Supplier ${i % 7}`
            : `${pick(60)} ${markers} ${pick(60)}`;
          const id = `m${String(i).padStart(6, "0")}`;
          const from = `sender${i % 50}@example.test`;
          const seq = i + 1;
          this.q(
            "INSERT INTO messages (id, r2_key, from_header, subject, body_text, raw_size, received_at, state, delivery_sequence) VALUES (?, ?, ?, ?, ?, ?, ?, 'delivered', ?)",
            id, `${this.ctx.id.toString()}/${id}/raw.eml`, `Sender ${i % 50} <${from}>`, subject, body, body.length + 400, 1_764_000_000_000 + i * 60_000, seq,
          );
          this.q("INSERT INTO messages_fts (rowid, id, subject, body, author_address, author_name, attachment_filenames) VALUES (?, ?, ?, ?, ?, ?, '')",
            seq, id, subject, body, from, `Sender ${i % 50}`);
        }
      });
      return { seeded: n };
    });
  }

  addAttachment(messageId: string, r2Key: string, size: number) {
    this.q("INSERT OR REPLACE INTO attachments VALUES (?, 0, ?, 'synthetic.bin', 'application/octet-stream', ?)", messageId, r2Key, size);
    return { ok: true };
  }

  attachment(messageId: string, index: number) {
    return this.q<{ r2_key: string; filename: string; declared_type: string; size: number }>(
      "SELECT r2_key, filename, declared_type, size FROM attachments WHERE message_id = ? AND attachment_index = ?", messageId, index)[0];
  }

  /**
   * One message for a read (question 7), with optional read accounting
   * (question 11): `none`, `upsert` on every read, or `throttled` (write only
   * when the last read is older than 5 minutes).
   */
  getMessage(id: string, principalId: string, accounting: "none" | "upsert" | "throttled") {
    return this.measured(() => {
      const message = this.q<Record<string, SqlStorageValue>>(
        "SELECT id, r2_key, from_header, subject, body_text, received_at, delivery_sequence, agent_state, version FROM messages WHERE id = ?", id)[0];
      if (message !== undefined && accounting !== "none") {
        const now = Date.now();
        const where = accounting === "throttled" ? " WHERE message_reads.last_read_at <= ?4" : "";
        this.q(
          `INSERT INTO message_reads (message_id, principal_id, first_read_at, last_read_at, count) VALUES (?1, ?2, ?3, ?3, 1)
           ON CONFLICT (message_id, principal_id) DO UPDATE SET last_read_at = ?3, count = count + 1${where}`,
          ...(accounting === "throttled" ? [id, principalId, now, now - 300_000] : [id, principalId, now]),
        );
      }
      return { message };
    });
  }

  list(limit: number, after: number) {
    return this.measured(() => ({
      messages: this.q<Record<string, SqlStorageValue>>(
        `SELECT id, from_header, subject, received_at, delivery_sequence, agent_state, version FROM messages
         WHERE state = 'delivered' AND delivery_sequence > ? ORDER BY delivery_sequence LIMIT ?`, after, limit),
    }));
  }

  /** Question 10: ranked vs newest-first search. `match` is a ready FTS5 query (probe input, quoted terms). */
  search(match: string, order: "rank" | "newest", limit: number) {
    return this.measured(() => {
      const orderBy = order === "rank" ? "ORDER BY f.rank" : "ORDER BY f.rowid DESC";
      const hits = this.q<{ id: string; subject: string }>(
        `SELECT m.id, m.subject FROM messages_fts f JOIN messages m ON m.delivery_sequence = f.rowid
         WHERE messages_fts MATCH ? ${orderBy} LIMIT ?`, match, limit);
      const total = this.q<{ n: number }>("SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH ?", match)[0]?.n;
      return { hits, totalMatches: total };
    });
  }

  /** Splits counts of the search alone from the count(*) above. */
  searchOnly(match: string, order: "rank" | "newest", limit: number) {
    return this.measured(() => {
      const orderBy = order === "rank" ? "ORDER BY f.rank" : "ORDER BY f.rowid DESC";
      const hits = this.q<{ id: string }>(
        `SELECT m.id FROM messages_fts f JOIN messages m ON m.delivery_sequence = f.rowid
         WHERE messages_fts MATCH ? ${orderBy} LIMIT ?`, match, limit);
      return { hits: hits.length };
    });
  }

  /** Question 11: expired idempotency keys for the sweep to find. */
  seedExpiredKeys(n: number, principalId: string) {
    return this.measured(() => {
      this.ctx.storage.transactionSync(() => {
        for (let i = 0; i < n; i++) {
          this.q("INSERT OR REPLACE INTO idempotency_keys VALUES (?, ?, 'x', 200, '{}', 0, ?)", principalId, `expired-${crypto.randomUUID()}`, i);
        }
      });
      return { seeded: n };
    });
  }

  /**
   * Question 11: one act, as R8 §5 lays it out, in one transaction:
   * idempotency lookup, budget check, apply state and labels, bump the change
   * counter, decision row, budget upsert, idempotency row, activity row, and a
   * sweep of up to 50 expired keys.
   */
  act(actor: Actor, idemKey: string, messageId: string, input: DecisionInput) {
    return this.measured(() => {
      const now = Date.now();
      const day = Math.floor(now / 86_400_000);
      return this.ctx.storage.transactionSync(() => {
        const replay = this.q<{ status: number; response: string }>(
          "SELECT status, response FROM idempotency_keys WHERE principal_id = ? AND idem_key = ? AND expires_at > ?", actor.principalId, idemKey, now)[0];
        if (replay !== undefined) {
          this.q("INSERT INTO activity (at, principal_id, key_id, request_id, operation, message_id, outcome) VALUES (?, ?, ?, ?, ?, ?, 'replayed')",
            now, actor.principalId, actor.keyId, actor.requestId, input.operation, messageId);
          return { status: replay.status, body: replay.response, replayed: true };
        }
        const used = this.q<{ used: number }>("SELECT used FROM act_budget WHERE principal_id = ? AND day = ?", actor.principalId, day)[0]?.used ?? 0;
        if (used >= 2000) {
          this.q("INSERT INTO activity (at, principal_id, key_id, request_id, operation, message_id, outcome) VALUES (?, ?, ?, ?, ?, ?, 'budget_exhausted')",
            now, actor.principalId, actor.keyId, actor.requestId, input.operation, messageId);
          return { status: 429, body: JSON.stringify({ error: "daily_budget_exhausted" }), replayed: false };
        }
        const message = this.q<{ agent_state: string }>("SELECT agent_state FROM messages WHERE id = ? AND state = 'delivered'", messageId)[0];
        if (message === undefined) {
          this.q("INSERT INTO activity (at, principal_id, key_id, request_id, operation, message_id, outcome) VALUES (?, ?, ?, ?, ?, ?, 'not_found')",
            now, actor.principalId, actor.keyId, actor.requestId, input.operation, messageId);
          return { status: 404, body: JSON.stringify({ error: "not_found" }), replayed: false };
        }
        const seq = this.q<{ last_value: number }>("UPDATE change_counter SET last_value = last_value + 1 WHERE id = 1 RETURNING last_value")[0]!.last_value;
        if (input.state !== undefined) this.q("UPDATE messages SET agent_state = ?, version = ? WHERE id = ?", input.state, seq, messageId);
        for (const label of input.labelsAdd ?? []) {
          this.q("INSERT OR IGNORE INTO message_labels VALUES (?, ?, ?, ?, ?)", messageId, label, actor.principalId, actor.keyId, now);
        }
        if ((input.labelsAdd?.length ?? 0) > 0 && input.state === undefined) this.q("UPDATE messages SET version = ? WHERE id = ?", seq, messageId);
        const applied = JSON.stringify({ state: input.state, labels_added: input.labelsAdd });
        if (input.operation === "record_decision") {
          this.q("INSERT INTO decisions (id, message_id, principal_id, key_id, idempotency_key, recorded_at, change_seq, summary, data, applied) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)",
            crypto.randomUUID(), messageId, actor.principalId, actor.keyId, idemKey, now, seq, input.summary ?? "decided", applied);
        }
        this.q("INSERT INTO act_budget (principal_id, day, used) VALUES (?, ?, 1) ON CONFLICT (principal_id, day) DO UPDATE SET used = used + 1", actor.principalId, day);
        const body = { message: { id: messageId, agent_state: input.state ?? message.agent_state, version: seq, labels: input.labelsAdd ?? [] } };
        this.q("INSERT INTO idempotency_keys VALUES (?, ?, ?, 200, ?, ?, ?)", actor.principalId, idemKey, "fingerprint-sha256-hex-placeholder-000000000000000000000000000000", JSON.stringify(body), now, now + 86_400_000);
        this.q("INSERT INTO activity (at, principal_id, key_id, request_id, operation, message_id, outcome, change_seq) VALUES (?, ?, ?, ?, ?, ?, 'ok', ?)",
          now, actor.principalId, actor.keyId, actor.requestId, input.operation, messageId, seq);
        if (input.sweep) {
          this.q("DELETE FROM idempotency_keys WHERE (principal_id, idem_key) IN (SELECT principal_id, idem_key FROM idempotency_keys WHERE expires_at <= ? LIMIT 50)", now);
        }
        return { status: 200, body: JSON.stringify(body), replayed: false };
      });
    });
  }
}
