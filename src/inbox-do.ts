/**
 * One SQLite Durable Object per inbox (ADR 0002), always in the EU namespace.
 * SQL through `@effect/sql-sqlite-do`; schema through its `SqliteMigrator`.
 */
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import * as SqliteMigrator from "@effect/sql-sqlite-do/SqliteMigrator";
import { DurableObject } from "cloudflare:workers";
import { Effect, Layer, ManagedRuntime } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { Env } from "./env.ts";

const migrations = SqliteMigrator.fromRecord({
  "1_init": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      r2_key TEXT NOT NULL,
      envelope_from TEXT NOT NULL,
      envelope_to TEXT NOT NULL,
      from_header TEXT,
      subject TEXT,
      message_id TEXT,
      raw_size INTEGER NOT NULL,
      received_at INTEGER NOT NULL,
      dup_key TEXT NOT NULL,
      duplicate_of TEXT
    )`;
    yield* sql`CREATE INDEX messages_dup_key ON messages(dup_key)`;
    yield* sql`CREATE VIRTUAL TABLE messages_fts USING fts5(id UNINDEXED, subject, body)`;
  }),
  "2_delivery_sequence": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Future quarantined messages can leave the sequence unset until release.
    yield* sql`ALTER TABLE messages ADD COLUMN delivery_sequence INTEGER`;
    yield* sql`WITH ordered AS (
      SELECT id, ROW_NUMBER() OVER (ORDER BY received_at, id) AS sequence FROM messages
    )
    UPDATE messages SET delivery_sequence = ordered.sequence FROM ordered WHERE messages.id = ordered.id`;
    yield* sql`CREATE UNIQUE INDEX messages_delivery_sequence ON messages(delivery_sequence)`;
    // Keep the high-water mark even if delivered messages are later deleted.
    yield* sql`CREATE TABLE delivery_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_value INTEGER NOT NULL
    )`;
    yield* sql`INSERT INTO delivery_counter (id, last_value) SELECT 1, COUNT(*) FROM messages`;
  }),
});

export interface IngestInput {
  readonly id: string;
  readonly r2Key: string;
  readonly envelopeFrom: string;
  readonly envelopeTo: string;
  readonly fromHeader: string | undefined;
  readonly subject: string | undefined;
  readonly messageId: string | undefined;
  readonly rawSize: number;
  readonly receivedAt: number;
  readonly dupKey: string;
  readonly bodyText: string;
}

export interface MessageSummary {
  readonly id: string;
  readonly subject: string | null;
  readonly from_header: string | null;
  readonly envelope_to: string;
  readonly received_at: number;
  readonly duplicate_of: string | null;
}

export interface MessageRecord extends MessageSummary {
  readonly r2_key: string;
  readonly envelope_from: string;
  readonly message_id: string | null;
  readonly raw_size: number;
  readonly delivery_sequence: number;
}

export class InboxDO extends DurableObject<Env> {
  private readonly runtime;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const client = SqliteClient.layer({ storage: ctx.storage });
    this.runtime = ManagedRuntime.make(
      SqliteMigrator.layer({ loader: migrations }).pipe(Layer.provideMerge(client), Layer.orDie),
    );
    // Build the layer (and run migrations) before the first RPC is served.
    ctx.blockConcurrencyWhile(() => this.runtime.runPromise(Effect.void));
  }

  /** Refuse to serve unless this object lives in the EU jurisdiction (ADR 0002). */
  private assertEu(): void {
    if (this.ctx.id.jurisdiction !== "eu" && this.env.LOCAL_TEST !== "1") {
      throw new Error(`InboxDO outside EU jurisdiction: ${String(this.ctx.id.jurisdiction)}`);
    }
  }

  private run<A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>): Promise<A> {
    this.assertEu();
    return this.runtime.runPromise(effect);
  }

  /** Stores one message and its search row atomically. Duplicates are flagged, never dropped. */
  ingest(input: IngestInput): Promise<{ readonly stored: boolean; readonly duplicateOf: string | null }> {
    return this.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const existing = yield* sql<{ id: string }>`SELECT id FROM messages WHERE id = ${input.id}`;
            if (existing.length > 0) return { stored: false, duplicateOf: null };
            const dup = yield* sql<{ id: string }>`
              SELECT id FROM messages WHERE dup_key = ${input.dupKey} ORDER BY received_at LIMIT 1`;
            const duplicateOf = dup[0]?.id ?? null;
            const counter = yield* sql<{ last_value: number }>`
              UPDATE delivery_counter SET last_value = last_value + 1 WHERE id = 1 RETURNING last_value`;
            yield* sql`INSERT INTO messages ${sql.insert({
              id: input.id,
              r2_key: input.r2Key,
              envelope_from: input.envelopeFrom,
              envelope_to: input.envelopeTo,
              from_header: input.fromHeader ?? null,
              subject: input.subject ?? null,
              message_id: input.messageId ?? null,
              raw_size: input.rawSize,
              received_at: input.receivedAt,
              delivery_sequence: counter[0]!.last_value,
              dup_key: input.dupKey,
              duplicate_of: duplicateOf,
            })}`;
            yield* sql`INSERT INTO messages_fts (id, subject, body)
              VALUES (${input.id}, ${input.subject ?? ""}, ${input.bodyText})`;
            return { stored: true, duplicateOf };
          }),
        );
      }),
    );
  }

  getMessage(id: string): Promise<MessageRecord | null> {
    return this.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<MessageRecord>`
          SELECT id, r2_key, envelope_from, envelope_to, from_header, subject, message_id,
                 raw_size, received_at, delivery_sequence, duplicate_of
          FROM messages WHERE id = ${id}`;
        return rows[0] ?? null;
      }),
    );
  }

  list(): Promise<ReadonlyArray<MessageSummary>> {
    return this.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<MessageSummary>`
          SELECT id, subject, from_header, envelope_to, received_at, duplicate_of
          FROM messages ORDER BY received_at DESC LIMIT 50`;
      }),
    );
  }

  search(query: string): Promise<ReadonlyArray<{ readonly id: string; readonly subject: string }>> {
    return this.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{ id: string; subject: string }>`
          SELECT id, subject FROM messages_fts WHERE messages_fts MATCH ${query} ORDER BY rank LIMIT 20`;
      }),
    );
  }

  whereAmI(): { readonly jurisdiction: string | undefined; readonly name: string | undefined } {
    return { jurisdiction: this.ctx.id.jurisdiction, name: this.ctx.id.name };
  }
}

/** The only way to reach an inbox: always through the EU namespace (ADR 0002). */
export const inboxStub = (env: Env, inboxId: string) => {
  const ns = env.LOCAL_TEST === "1" ? env.INBOX : env.INBOX.jurisdiction("eu");
  return ns.get(ns.idFromName(inboxId));
};
