/**
 * One SQLite Durable Object per inbox (ADR 0002), always in the EU namespace.
 * SQL through `@effect/sql-sqlite-do`; schema through its `SqliteMigrator`.
 */
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import * as SqliteMigrator from "@effect/sql-sqlite-do/SqliteMigrator";
import { DurableObject } from "cloudflare:workers";
import { Effect, Layer, ManagedRuntime } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { addressParser, decodeWords } from "postal-mime";
import type { AttachmentRecord } from "./attachments.ts";
import type { AuthResultsOutcome } from "./auth-results.ts";
import { cleanDisplayName, cleanDisplayText, cleanFilename } from "./display.ts";
import type { Env, IngestionLimits } from "./env.ts";
import type { TextSource } from "./parse.ts";
import { decideSenderPolicy, matchesAllowlist, type AuthenticationVerdict, type PolicyMode, type QuarantineReason } from "./sender-policy.ts";
import { utf8Prefix } from "./text.ts";

const MAX_INDEXED_BODY_BYTES = 256 * 1024;

/**
 * No inbox Durable Object has been deployed yet, so the schema lives in one
 * initial migration; add numbered migrations only once real data exists.
 */
const migrations = SqliteMigrator.fromRecord({
  "1_init": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Every policy change is kept here, in the same object as the mail it
    // releases, so a change and its release are one transaction (ADR 0007).
    yield* sql`CREATE TABLE sender_policy_changes (
      id INTEGER PRIMARY KEY,
      client_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      changed_at INTEGER NOT NULL,
      change TEXT NOT NULL
    )`;
    yield* sql`CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      r2_key TEXT NOT NULL,
      envelope_from TEXT NOT NULL,
      envelope_to TEXT NOT NULL,
      from_header TEXT,
      to_header TEXT,
      cc_header TEXT,
      reply_to TEXT,
      subject TEXT,
      date_header TEXT,
      message_id TEXT,
      in_reply_to TEXT,
      references_header TEXT,
      auto_submitted TEXT,
      list_id TEXT,
      content_type TEXT,
      raw_size INTEGER NOT NULL,
      received_at INTEGER NOT NULL,
      dup_key TEXT NOT NULL,
      duplicate_of TEXT,
      state TEXT NOT NULL CHECK (state IN ('delivered', 'quarantined')),
      quarantine_reason TEXT,
      author_mailbox TEXT,
      authentication_verdict TEXT,
      auth_record TEXT NOT NULL,
      body_text TEXT,
      text_source TEXT NOT NULL CHECK (text_source IN ('text/plain', 'html_derived', 'none')),
      text_truncated INTEGER NOT NULL CHECK (text_truncated IN (0, 1)),
      unparsed_code TEXT,
      -- JSON list of header names whose stored value was cut (the raw MIME has them whole).
      headers_truncated TEXT NOT NULL,
      -- Assigned at delivery or release; unset while quarantined.
      delivery_sequence INTEGER UNIQUE,
      delivered_at INTEGER,
      release_policy_change_id INTEGER REFERENCES sender_policy_changes(id)
    )`;
    yield* sql`CREATE INDEX messages_dup_key ON messages(dup_key)`;
    yield* sql`CREATE INDEX messages_quarantine_arrival ON messages(received_at, id) WHERE state = 'quarantined'`;
    yield* sql`CREATE TABLE attachments (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      attachment_index INTEGER NOT NULL,
      r2_key TEXT NOT NULL,
      filename TEXT,
      declared_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      risky INTEGER NOT NULL CHECK (risky IN (0, 1)),
      scan_state TEXT NOT NULL,
      PRIMARY KEY (message_id, attachment_index)
    )`;
    // Keeps the high-water mark even if delivered messages are later deleted.
    yield* sql`CREATE TABLE delivery_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_value INTEGER NOT NULL
    )`;
    yield* sql`INSERT INTO delivery_counter (id, last_value) VALUES (1, 0)`;
    yield* sql`CREATE TABLE delivered_usage (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      bytes INTEGER NOT NULL,
      messages INTEGER NOT NULL,
      over_quota INTEGER NOT NULL CHECK (over_quota IN (0, 1)),
      quota_revision INTEGER NOT NULL
    )`;
    yield* sql`INSERT INTO delivered_usage (id, bytes, messages, over_quota, quota_revision) VALUES (1, 0, 0, 0, 0)`;
    yield* sql`CREATE TRIGGER count_delivered_insert AFTER INSERT ON messages WHEN NEW.state = 'delivered'
      BEGIN
        UPDATE delivered_usage SET bytes = bytes + NEW.raw_size, messages = messages + 1 WHERE id = 1;
      END`;
    yield* sql`CREATE TRIGGER count_delivered_release AFTER UPDATE OF state ON messages
      WHEN OLD.state = 'quarantined' AND NEW.state = 'delivered'
      BEGIN
        UPDATE delivered_usage SET bytes = bytes + NEW.raw_size, messages = messages + 1 WHERE id = 1;
      END`;
    yield* sql`CREATE TRIGGER count_delivered_delete AFTER DELETE ON messages WHEN OLD.state = 'delivered'
      BEGIN
        UPDATE delivered_usage SET bytes = bytes - OLD.raw_size, messages = messages - 1 WHERE id = 1;
      END`;
    yield* sql`CREATE VIRTUAL TABLE messages_fts USING fts5(
      id UNINDEXED, subject, body, author_address, author_name, attachment_filenames,
      tokenize = 'unicode61 remove_diacritics 2'
    )`;
    yield* sql`CREATE TABLE sender_policy (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      mode TEXT NOT NULL CHECK (mode IN ('allowlist', 'any_authenticated'))
    )`;
    yield* sql`INSERT INTO sender_policy (id, mode) VALUES (1, 'allowlist')`;
    yield* sql`CREATE TABLE sender_allowlist (entry TEXT NOT NULL PRIMARY KEY)`;
  }),
});

interface MessageHeaders {
  readonly from_header: string | null;
  readonly to_header: string | null;
  readonly cc_header: string | null;
  readonly reply_to: string | null;
  readonly subject: string | null;
  readonly date_header: string | null;
  readonly message_id: string | null;
  readonly in_reply_to: string | null;
  readonly references_header: string | null;
  readonly auto_submitted: string | null;
  readonly list_id: string | null;
  readonly content_type: string | null;
}

export interface IngestInput {
  readonly id: string;
  readonly r2Key: string;
  readonly envelopeFrom: string;
  readonly envelopeTo: string;
  readonly headers: MessageHeaders;
  /** Lower-case names of headers stored cut at the per-field cap. */
  readonly headersTruncated: ReadonlyArray<string>;
  readonly fromFields: ReadonlyArray<string>;
  readonly auth: AuthResultsOutcome;
  readonly spamScore: string | undefined;
  readonly rawSize: number;
  readonly receivedAt: number;
  readonly dupKey: string;
  readonly bodyText: string | null;
  readonly textSource: TextSource;
  readonly textTruncated: boolean;
  readonly unparsedCode: string | null;
  readonly attachments: ReadonlyArray<AttachmentRecord>;
}

export interface QuotaState {
  readonly overQuota: boolean;
  readonly revision: number;
}

export interface MessageSummary {
  readonly id: string;
  readonly subject: string | null;
  readonly from_header: string | null;
  readonly envelope_to: string;
  readonly received_at: number;
  readonly duplicate_of: string | null;
}

export interface MessageRecord extends MessageSummary, MessageHeaders {
  readonly r2_key: string;
  readonly envelope_from: string;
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
  readonly body_text: string | null;
  readonly text_source: TextSource;
  readonly text_truncated: boolean;
  readonly unparsed_code: string | null;
  readonly headers_truncated: ReadonlyArray<string>;
  readonly attachments: ReadonlyArray<AttachmentRecord>;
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

/** Use inside any transaction that changes delivered usage. Replays return the current revision. */
const refreshQuotaState = Effect.fnUntraced(function* (quota: IngestionLimits["storageQuota"]) {
  const sql = yield* SqlClient.SqlClient;
  const [usage] = yield* sql<{ bytes: number; messages: number; over_quota: 0 | 1; quota_revision: number }>`
    SELECT bytes, messages, over_quota, quota_revision FROM delivered_usage WHERE id = 1`;
  const overQuota = usage!.bytes > quota.bytes || usage!.messages > quota.messages;
  if (overQuota === Boolean(usage!.over_quota)) return { overQuota, revision: usage!.quota_revision };
  const revision = usage!.quota_revision + 1;
  yield* sql`UPDATE delivered_usage SET over_quota = ${overQuota ? 1 : 0}, quota_revision = ${revision} WHERE id = 1`;
  return { overQuota, revision };
});

const unfoldHeader = (value: string): string => value.replace(/\r?\n(?=[ \t])/g, "");

const indexMessage = Effect.fnUntraced(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  const [message] = yield* sql<Pick<MessageRecord, "from_header" | "subject" | "body_text" | "author_mailbox">>`
    SELECT from_header, subject, body_text, author_mailbox FROM messages WHERE id = ${id} AND state = 'delivered'`;
  if (!message) return;
  const [author] = addressParser(unfoldHeader(message.from_header ?? ""));
  const subject = cleanDisplayText(decodeWords(unfoldHeader(message.subject ?? ""))).value;
  // Keep control characters (line breaks, form feeds, tabs) as word boundaries
  // when the display clean-up strips them; invisible and bidi characters are
  // still removed, so they cannot split a word.
  const bodyPrefix = utf8Prefix(message.body_text ?? "", MAX_INDEXED_BODY_BYTES);
  const body = cleanDisplayText(bodyPrefix.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")).value;
  const authorAddress = cleanDisplayText(author?.address || message.author_mailbox || "").value;
  const authorName = cleanDisplayName(author?.name ?? "").value;
  const attachments = yield* sql<{ filename: string }>`
    SELECT filename FROM attachments WHERE message_id = ${id} AND filename IS NOT NULL ORDER BY attachment_index`;
  const attachmentFilenames = attachments.map(({ filename }) => cleanFilename(filename).value).join(" ");
  yield* sql`INSERT INTO messages_fts (id, subject, body, author_address, author_name, attachment_filenames)
    VALUES (${id}, ${subject}, ${body}, ${authorAddress}, ${authorName}, ${attachmentFilenames})`;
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

  setPolicyMode(mode: PolicyMode, actor: PolicyActor, quota: IngestionLimits["storageQuota"]): Promise<QuotaState> {
    return this.run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const [policy] = yield* sql<{ mode: PolicyMode }>`SELECT mode FROM sender_policy WHERE id = 1`;
        if (policy!.mode !== mode) {
          yield* sql`UPDATE sender_policy SET mode = ${mode} WHERE id = 1`;
          const recorded = yield* recordPolicyChange(actor, { kind: "set_mode", from: policy!.mode, to: mode });
          if (mode === "any_authenticated") yield* releaseMessages(recorded);
        }
        return yield* refreshQuotaState(quota);
      }));
    }));
  }

  changeAllowlist(
    change: AllowlistChange,
    entries: ReadonlyArray<string>,
    actor: PolicyActor,
    quota: IngestionLimits["storageQuota"],
  ): Promise<QuotaState> {
    return this.run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const values = JSON.stringify(entries);
        const changed = change === "add"
          ? yield* sql<{ entry: string }>`INSERT OR IGNORE INTO sender_allowlist (entry)
              SELECT value FROM json_each(${values}) RETURNING entry`
          : yield* sql<{ entry: string }>`DELETE FROM sender_allowlist
              WHERE entry IN (SELECT value FROM json_each(${values})) RETURNING entry`;
        if (changed.length > 0) {
          const changedEntries = changed.map(({ entry }) => entry).sort();
          const recorded = yield* recordPolicyChange(actor, { kind: change, entries: changedEntries });
          if (change === "add") yield* releaseMessages(recorded, changedEntries);
        }
        return yield* refreshQuotaState(quota);
      }));
    }));
  }

  /** Stores one message, its attachments and its search row atomically. */
  ingest(input: IngestInput, quota: IngestionLimits["storageQuota"]): Promise<{
    readonly stored: boolean;
    readonly duplicateOf: string | null;
    readonly quota: QuotaState;
  }> {
    return this.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const existing = yield* sql<{ id: string }>`SELECT id FROM messages WHERE id = ${input.id}`;
            if (existing.length > 0) return { stored: false, duplicateOf: null, quota: yield* refreshQuotaState(quota) };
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
              ...input.headers,
              headers_truncated: JSON.stringify(input.headersTruncated),
              raw_size: input.rawSize,
              received_at: input.receivedAt,
              delivery_sequence: deliverySequence,
              delivered_at: delivered ? Date.now() : null,
              body_text: input.bodyText,
              text_source: input.textSource,
              text_truncated: input.textTruncated ? 1 : 0,
              unparsed_code: input.unparsedCode,
              state: delivered ? "delivered" : "quarantined",
              quarantine_reason: decision.action === "quarantine" ? decision.reason : null,
              author_mailbox: decision.mailbox,
              authentication_verdict: decision.verdict,
              auth_record: compactAuthRecord(input),
              dup_key: input.dupKey,
              duplicate_of: duplicateOf,
            })}`;
            for (const attachment of input.attachments) {
              yield* sql`INSERT INTO attachments ${sql.insert({
                ...attachment,
                message_id: input.id,
                risky: attachment.risky ? 1 : 0,
              })}`;
            }
            if (delivered) yield* indexMessage(input.id);
            return { stored: true, duplicateOf, quota: yield* refreshQuotaState(quota) };
          }),
        );
      }),
    );
  }

  getMessage(id: string): Promise<MessageRecord | null> {
    return this.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<Omit<MessageRecord, "auth_record" | "release" | "text_truncated" | "headers_truncated" | "attachments"> & {
          auth_record: string;
          headers_truncated: string;
          release_policy_change_id: number | null;
          text_truncated: 0 | 1;
        }>`
          SELECT id, r2_key, envelope_from, envelope_to,
                 from_header, to_header, cc_header, reply_to, subject, date_header, message_id, in_reply_to,
                 references_header, auto_submitted, list_id, content_type,
                 raw_size, received_at, delivery_sequence, delivered_at, duplicate_of, state, quarantine_reason,
                 author_mailbox, authentication_verdict, auth_record, body_text, text_source, text_truncated, unparsed_code,
                 headers_truncated, release_policy_change_id
          FROM messages WHERE id = ${id}`;
        if (!rows[0]) return null;
        const { auth_record, release_policy_change_id, text_truncated, headers_truncated, ...message } = rows[0];
        const attachments = yield* sql<Omit<AttachmentRecord, "risky"> & { risky: 0 | 1 }>`
          SELECT attachment_index, r2_key, filename, declared_type, size, sha256, risky, scan_state
          FROM attachments WHERE message_id = ${id} ORDER BY attachment_index`;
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
        return {
          ...message,
          auth_record: JSON.parse(auth_record) as AuthRecord,
          text_truncated: text_truncated === 1,
          headers_truncated: JSON.parse(headers_truncated) as string[],
          attachments: attachments.map((attachment) => ({ ...attachment, risky: attachment.risky === 1 })),
          release,
        };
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
