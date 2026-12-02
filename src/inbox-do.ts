/**
 * One SQLite Durable Object per inbox (ADR 0002), always in the EU namespace.
 * SQL through `@effect/sql-sqlite-do`; schema through its `SqliteMigrator`.
 */
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import * as SqliteMigrator from "@effect/sql-sqlite-do/SqliteMigrator";
import { DurableObject } from "cloudflare:workers";
import { Effect, Layer, ManagedRuntime } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { AuthResultsOutcome } from "./auth-results.ts";
import type { Env } from "./env.ts";
import { decideSenderPolicy, matchesAllowlist, type AuthenticationVerdict, type PolicyMode, type QuarantineReason } from "./sender-policy.ts";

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
      duplicate_of TEXT,
      -- Assigned at delivery; quarantined messages leave it unset until release.
      delivery_sequence INTEGER UNIQUE
    )`;
    // Keeps the high-water mark even if delivered messages are later deleted.
    yield* sql`CREATE TABLE delivery_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_value INTEGER NOT NULL
    )`;
    yield* sql`INSERT INTO delivery_counter (id, last_value) VALUES (1, 0)`;
    yield* sql`CREATE INDEX messages_dup_key ON messages(dup_key)`;
    yield* sql`CREATE VIRTUAL TABLE messages_fts USING fts5(id UNINDEXED, subject, body)`;
  }),
  "2_sender_policy": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE messages ADD state TEXT NOT NULL DEFAULT 'quarantined' CHECK (state IN ('delivered', 'quarantined'))`;
    yield* sql`ALTER TABLE messages ADD quarantine_reason TEXT`;
    yield* sql`ALTER TABLE messages ADD author_mailbox TEXT`;
    yield* sql`ALTER TABLE messages ADD authentication_verdict TEXT`;
    yield* sql`ALTER TABLE messages ADD auth_record TEXT NOT NULL DEFAULT '{"dkim":[],"spf":[]}'`;
    yield* sql`UPDATE messages SET quarantine_reason = 'auth_unavailable', delivery_sequence = NULL`;
    yield* sql`DELETE FROM messages_fts`;
    yield* sql`CREATE TABLE sender_policy (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      mode TEXT NOT NULL CHECK (mode IN ('allowlist', 'any_authenticated'))
    )`;
    yield* sql`INSERT INTO sender_policy (id, mode) VALUES (1, 'allowlist')`;
    yield* sql`CREATE TABLE sender_allowlist (entry TEXT NOT NULL PRIMARY KEY)`;
  }),
  "3_policy_release": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE sender_policy_changes (
      id INTEGER PRIMARY KEY,
      client_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      changed_at INTEGER NOT NULL,
      change TEXT NOT NULL
    )`;
    yield* sql`ALTER TABLE messages ADD body_text TEXT`;
    yield* sql`ALTER TABLE messages ADD delivered_at INTEGER`;
    yield* sql`ALTER TABLE messages ADD release_policy_change_id INTEGER REFERENCES sender_policy_changes(id)`;
    yield* sql`CREATE INDEX messages_quarantine_arrival ON messages(received_at, id) WHERE state = 'quarantined'`;
  }),
});

export interface IngestInput {
  readonly id: string;
  readonly r2Key: string;
  readonly envelopeFrom: string;
  readonly envelopeTo: string;
  readonly fromHeader: string | undefined;
  readonly fromFields: ReadonlyArray<string>;
  readonly auth: AuthResultsOutcome;
  readonly spamScore: string | undefined;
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
  /** Unset for mail that was never delivered (quarantine, spec #5). */
  readonly delivery_sequence: number | null;
  readonly delivered_at: number | null;
  readonly release: { readonly released_at: number; readonly policy_change: PolicyChangeRecord } | null;
  readonly state: "delivered" | "quarantined";
  readonly quarantine_reason: QuarantineReason | null;
  readonly author_mailbox: string | null;
  readonly authentication_verdict: AuthenticationVerdict | null;
  readonly auth_record: AuthRecord;
}

export interface PolicyActor {
  readonly clientId: string;
  readonly userId: string;
}

type AllowlistChange = "add" | "remove";

type PolicyChange =
  | { readonly kind: "set_mode"; readonly from: PolicyMode; readonly to: PolicyMode }
  | { readonly kind: AllowlistChange; readonly entries: ReadonlyArray<string> };

interface PolicyChangeRecord {
  readonly id: number;
  readonly client_id: string;
  readonly user_id: string;
  readonly changed_at: number;
  readonly change: PolicyChange;
}

export interface QuarantineCursor {
  readonly receivedAt: number;
  readonly id: string;
}

type QuarantineMetadata = Pick<MessageRecord,
  "author_mailbox" | "authentication_verdict" | "quarantine_reason" | "raw_size" | "received_at"
>;

interface AuthRecord {
  readonly dmarc?: { readonly result: string; readonly policy?: string | undefined; readonly headerFrom?: string | undefined } | undefined;
  readonly dkim: ReadonlyArray<{ readonly result: string; readonly domain?: string | undefined }>;
  readonly spf: ReadonlyArray<{ readonly result: string; readonly mailfrom?: string | undefined; readonly helo?: string | undefined }>;
  readonly remoteIp?: string | undefined;
  readonly spamScore?: string | undefined;
}

const compactAuthRecord = ({ auth, spamScore }: IngestInput): string => {
  const results = auth.ok ? auth.results : undefined;
  const record: AuthRecord = {
    dmarc: results?.dmarc,
    dkim: results?.dkim.map(({ result, domain }) => ({ result, domain })) ?? [],
    spf: results?.spf ?? [],
    remoteIp: results?.remoteIp,
    spamScore,
  };
  return JSON.stringify(record);
};

const readSenderPolicy = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [policy] = yield* sql<{ mode: PolicyMode }>`SELECT mode FROM sender_policy WHERE id = 1`;
  const entries = yield* sql<{ entry: string }>`SELECT entry FROM sender_allowlist ORDER BY entry`;
  return { mode: policy!.mode, allowlist: entries.map(({ entry }) => entry) };
});

const recordPolicyChange = Effect.fnUntraced(function* (actor: PolicyActor, change: PolicyChange) {
  const sql = yield* SqlClient.SqlClient;
  const changedAt = Date.now();
  const [record] = yield* sql<{ id: number }>`INSERT INTO sender_policy_changes (client_id, user_id, changed_at, change)
    VALUES (${actor.clientId}, ${actor.userId}, ${changedAt}, ${JSON.stringify(change)}) RETURNING id`;
  return { id: record!.id, changedAt };
});

// ADR 0005: a delivered message may reference only delivered mail.
const findDuplicate = Effect.fnUntraced(function* (dupKey: string, deliveredOnly: boolean) {
  const sql = yield* SqlClient.SqlClient;
  const [duplicate] = yield* sql<{ id: string }>`
    SELECT id FROM messages WHERE dup_key = ${dupKey} AND (${deliveredOnly ? 0 : 1} OR state = 'delivered')
    ORDER BY received_at, id LIMIT 1`;
  return duplicate?.id ?? null;
});

const nextDeliverySequence = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [counter] = yield* sql<{ last_value: number }>`
    UPDATE delivery_counter SET last_value = last_value + 1 WHERE id = 1 RETURNING last_value`;
  return counter!.last_value;
});

const indexMessage = Effect.fnUntraced(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO messages_fts (id, subject, body)
    SELECT id, coalesce(subject, ''), coalesce(body_text, '') FROM messages WHERE id = ${id}`;
});

/** Called inside the policy transaction. An omitted allowlist releases every eligible author. */
const releaseMessages = Effect.fnUntraced(function* (
  policyChange: { readonly id: number; readonly changedAt: number },
  addedEntries?: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const candidates = yield* sql<{ id: string; author_mailbox: string; dup_key: string }>`
    SELECT id, author_mailbox, dup_key FROM messages
    WHERE state = 'quarantined' AND quarantine_reason = 'not_allowlisted' AND author_mailbox IS NOT NULL
    ORDER BY received_at, id`;
  for (const message of candidates) {
    if (addedEntries && !matchesAllowlist(message.author_mailbox, addedEntries)) continue;
    const duplicateOf = yield* findDuplicate(message.dup_key, true);
    const sequence = yield* nextDeliverySequence;
    yield* sql`UPDATE messages SET state = 'delivered', quarantine_reason = NULL,
      delivery_sequence = ${sequence}, delivered_at = ${policyChange.changedAt},
      release_policy_change_id = ${policyChange.id}, duplicate_of = ${duplicateOf}
      WHERE id = ${message.id}`;
    yield* indexMessage(message.id);
  }
});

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

  getSenderPolicy() {
    return this.run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(readSenderPolicy);
    }));
  }

  setPolicyMode(mode: PolicyMode, actor: PolicyActor): Promise<void> {
    return this.run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(Effect.gen(function* () {
        const [policy] = yield* sql<{ mode: PolicyMode }>`SELECT mode FROM sender_policy WHERE id = 1`;
        if (policy!.mode === mode) return;
        yield* sql`UPDATE sender_policy SET mode = ${mode} WHERE id = 1`;
        const recorded = yield* recordPolicyChange(actor, { kind: "set_mode", from: policy!.mode, to: mode });
        if (mode === "any_authenticated") yield* releaseMessages(recorded);
      }));
    }));
  }

  changeAllowlist(change: AllowlistChange, entries: ReadonlyArray<string>, actor: PolicyActor): Promise<void> {
    return this.run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(Effect.gen(function* () {
        const values = JSON.stringify(entries);
        const changed = change === "add"
          ? yield* sql<{ entry: string }>`INSERT OR IGNORE INTO sender_allowlist (entry)
              SELECT value FROM json_each(${values}) RETURNING entry`
          : yield* sql<{ entry: string }>`DELETE FROM sender_allowlist
              WHERE entry IN (SELECT value FROM json_each(${values})) RETURNING entry`;
        if (changed.length === 0) return;
        const changedEntries = changed.map(({ entry }) => entry).sort();
        const recorded = yield* recordPolicyChange(actor, { kind: change, entries: changedEntries });
        if (change === "add") yield* releaseMessages(recorded, changedEntries);
      }));
    }));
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
            const policy = yield* readSenderPolicy;
            const decision = decideSenderPolicy({ auth: input.auth, fromFields: input.fromFields, ...policy });
            const delivered = decision.action === "deliver";
            const duplicateOf = yield* findDuplicate(input.dupKey, delivered);
            const deliverySequence = delivered ? yield* nextDeliverySequence : null;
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
              delivery_sequence: deliverySequence,
              delivered_at: delivered ? Date.now() : null,
              body_text: input.bodyText,
              state: delivered ? "delivered" : "quarantined",
              quarantine_reason: decision.action === "quarantine" ? decision.reason : null,
              author_mailbox: decision.mailbox,
              authentication_verdict: decision.verdict,
              auth_record: compactAuthRecord(input),
              dup_key: input.dupKey,
              duplicate_of: duplicateOf,
            })}`;
            if (delivered) yield* indexMessage(input.id);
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
        const rows = yield* sql<Omit<MessageRecord, "auth_record" | "release"> & {
          auth_record: string;
          release_policy_change_id: number | null;
        }>`
          SELECT id, r2_key, envelope_from, envelope_to, from_header, subject, message_id,
                 raw_size, received_at, delivery_sequence, delivered_at, duplicate_of, state, quarantine_reason,
                 author_mailbox, authentication_verdict, auth_record, release_policy_change_id
          FROM messages WHERE id = ${id}`;
        if (!rows[0]) return null;
        const { auth_record, release_policy_change_id, ...message } = rows[0];
        let release: MessageRecord["release"] = null;
        if (release_policy_change_id !== null) {
          const [policyChange] = yield* sql<Omit<PolicyChangeRecord, "change"> & { change: string }>`
            SELECT id, client_id, user_id, changed_at, change FROM sender_policy_changes
            WHERE id = ${release_policy_change_id}`;
          release = {
            released_at: message.delivered_at!,
            policy_change: { ...policyChange!, change: JSON.parse(policyChange!.change) as PolicyChange },
          };
        }
        return { ...message, auth_record: JSON.parse(auth_record) as AuthRecord, release };
      }),
    );
  }

  listQuarantine(limit: number, cursor?: QuarantineCursor) {
    return this.run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const before = cursor ? sql`AND (received_at, id) < (${cursor.receivedAt}, ${cursor.id})` : sql``;
      const rows = yield* sql<QuarantineMetadata & { id: string }>`
        SELECT id, author_mailbox, authentication_verdict, quarantine_reason, raw_size, received_at
        FROM messages WHERE state = 'quarantined' ${before}
        ORDER BY received_at DESC, id DESC LIMIT ${limit + 1}`;
      const last = rows.length > limit ? rows[limit - 1] : undefined;
      return {
        messages: rows.slice(0, limit).map(({ id: _id, ...metadata }) => metadata),
        nextCursor: last ? { receivedAt: last.received_at, id: last.id } : null,
      };
    }));
  }

  list(): Promise<ReadonlyArray<MessageSummary>> {
    return this.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<MessageSummary>`
          SELECT id, subject, from_header, envelope_to, received_at, duplicate_of
          FROM messages WHERE state = 'delivered' ORDER BY delivery_sequence DESC LIMIT 50`;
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
