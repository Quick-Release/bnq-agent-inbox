/**
 * One SQLite Durable Object per inbox (ADR 0002), always in the EU namespace.
 * SQL through `@effect/sql-sqlite-do`; schema through its `SqliteMigrator`.
 */
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import * as SqliteMigrator from "@effect/sql-sqlite-do/SqliteMigrator";
import { DurableObject } from "cloudflare:workers";
import { Effect, ManagedRuntime } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import { addressParser, decodeWords } from "postal-mime";
import type { AttachmentRecord } from "./attachments.ts";
import { answerRecipient } from "./attended-mail.ts";
import type { AuthResultsOutcome } from "./auth-results.ts";
import { resolveRange, type RangeRequest } from "./byte-range.ts";
import { cleanDisplayName, cleanDisplayText, cleanFilename } from "./display.ts";
import type { Env, IngestionLimits, ServicePeriodsDays } from "./env.ts";
import { log, loggedError, type InboxPruningCounts, type RetentionCounts } from "./log.ts";
import { v7 as uuidv7 } from "uuid";
import { type FeedEnclosure, type FeedItem, normalisedFeedLink } from "./feed-items.ts";
import { feedItemObjectKey, messagePrefix, prefixFromObjectKey } from "./mail-keys.ts";
import { deletePrefix } from "./mail-storage.ts";
import type { TextSource } from "./parse.ts";
import {
  createActTables,
  decisionMutation,
  deleteMessageMutation,
  labelsMutation,
  pruneActBudget,
  readDecisions,
  readLabels,
  runAct,
  setStateMutation,
  widenActAuditOutcomes,
  type ActOutcome,
  type ActRequest,
  type DecisionBody,
  type DecisionInput,
  type DecisionRefusal,
  type DeletedMessageBody,
  type InvalidStateRefusal,
  type DecisionRecord,
  type LabelEdit,
  type LabelLimitRefusal,
  type LabelRecord,
  type MessageLabelsBody,
  type MessageStateBody,
} from "./inbox-acts.ts";
import { type AgentState, messageIdText } from "./message-view.ts";
import { readActivity, readUsage, type ActivityQuery, type UsageRange } from "./inbox-audit.ts";
import {
  clearAuditLabels, erasableMessages, findBySender, readersOf, redactPolicyEntries, redactPolicyHistory, restorePending,
  type ErasureTarget, type PolicyEntryRef, type FoundMessageCursor, type FoundMessagesPage, type MessageReader,
  type UnrecordedAgentDeletion,
} from "./inbox-erasure.ts";
import {
  addAssistantColumns, closeThread, countWaiting, createAttendedTables, dueAlert, finishAnswer, listThreads, markAlerted, markProofRecorded, openThread,
  readThread, releasedByPeople, saveAssistantResult, startAnswer, takeForAssistant, type AnswerRequest, type AnswerStart,
  type AssistantResult, type AttendedCursor, type AttendedView, type DueAlert, type MailForAssistant,
} from "./inbox-attended.ts";
import { decideSenderPolicy, matchesAllowlist, type AuthenticationVerdict, type PolicyMode, type QuarantineReason } from "./sender-policy.ts";
import { MAX_STORED_TEXT_BYTES, utf8Prefix } from "./text.ts";
import { DAY_MS, HOUR_MS } from "./time.ts";

const MAX_INDEXED_BODY_BYTES = 256 * 1024;
const QUARANTINE_EXPIRY_BATCH_SIZE = 50;
// Queue consumers have a 15-minute wall time limit. By this check any
// consumer that saw a full message before it was stubbed has finished.
const QUARANTINE_CLEANUP_GRACE_MS = 16 * 60_000;
const QUARANTINE_CLEANUP_RETRY_MS = 60_000;
const QUARANTINE_CLEANUP_BATCH_SIZE = 50;
/** Delay before the alarm takes the next batch when the last one fully succeeded. */
const QUARANTINE_CLEANUP_NEXT_BATCH_MS = 1_000;
/**
 * A new feed item's R2 object is recorded for cleanup this long before its
 * row exists (`#pendFeedObject`); storing or holding the item cancels the
 * record, so an object whose call died in between is still deleted.
 */
const FEED_OBJECT_PENDING_MS = 10 * 60_000;

/**
 * The inbox schema, as numbered migrations. `1_init` is deployed: never edit
 * a migration once deployed; add the next number.
 *
 * Migrations run in `initialise()` and, on a provisioned inbox, before the
 * first call after a deploy (ADR 0017); never in the constructor, so a stray
 * call to an unprovisioned id creates no schema (ADR 0005). Mutable only for
 * the tests' older-schema seam (`test/inbox-schema-helpers.ts`).
 */
export const inboxMigrations: Record<string, Effect.Effect<void, unknown, SqlClient.SqlClient>> = {
  "1_init": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // The provisioned marker (ADR 0005): one row, written by `initialise()`
    // after the migrations; it moves one way, provisioned → deleting, and a
    // missing row (or table) means not provisioned.
    yield* sql`CREATE TABLE provisioning_marker (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      state TEXT NOT NULL CHECK (state IN ('provisioned', 'deleting')),
      provisioned_at INTEGER NOT NULL,
      deleting_at INTEGER
    )`;
    // Every policy change is kept here, in the same object as the mail it
    // releases, so a change and its release are one transaction (ADR 0007).
    yield* sql`CREATE TABLE sender_policy_changes (
      id INTEGER PRIMARY KEY,
      organization_id TEXT NOT NULL,
      actor_user_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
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
      body_dropped INTEGER NOT NULL DEFAULT 0 CHECK (body_dropped IN (0, 1) AND (body_dropped = 0 OR state = 'quarantined')),
      text_source TEXT NOT NULL CHECK (text_source IN ('text/plain', 'html_derived', 'none')),
      text_truncated INTEGER NOT NULL CHECK (text_truncated IN (0, 1)),
      unparsed_code TEXT,
      -- JSON list of header names whose stored value was cut (the raw MIME has them whole).
      headers_truncated TEXT NOT NULL,
      -- Assigned at delivery or release; unset while quarantined.
      delivery_sequence INTEGER UNIQUE,
      delivered_at INTEGER,
      release_policy_change_id INTEGER REFERENCES sender_policy_changes(id),
      -- Shared agent state (spec #36): every delivery and every release starts
      -- at 'new', version 0; only effective agent changes move them.
      agent_state TEXT NOT NULL DEFAULT 'new' CHECK (agent_state IN ('new', 'processed', 'ignored', 'needs_human')),
      version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
      -- The Message-ID as agents see it (messageIdText in message-view.ts): what the list filter matches.
      message_id_shown TEXT
    )`;
    yield* sql`CREATE INDEX messages_dup_key ON messages(dup_key)`;
    yield* sql`CREATE INDEX messages_quarantine_arrival ON messages(received_at, id) WHERE state = 'quarantined'`;
    yield* sql`CREATE INDEX messages_quarantine_full_arrival ON messages(received_at, id)
      WHERE state = 'quarantined' AND body_dropped = 0`;
    yield* sql`CREATE INDEX messages_quarantine_releasable ON messages(received_at, id)
      WHERE state = 'quarantined' AND body_dropped = 0 AND quarantine_reason = 'not_allowlisted'`;
    yield* sql`CREATE INDEX messages_quarantine_evictable ON messages(received_at, id)
      WHERE state = 'quarantined' AND body_dropped = 0 AND quarantine_reason <> 'not_allowlisted'`;
    // The agent list filters (spec #36): sender by authenticated author
    // (mailbox or domain) and exact Message-ID, each inside the delivery
    // sequence keyset. `author_mailbox` holds one `@` (sender-policy.ts).
    yield* sql`ALTER TABLE messages ADD COLUMN author_domain TEXT
      GENERATED ALWAYS AS (substr(author_mailbox, instr(author_mailbox, '@') + 1)) VIRTUAL`;
    yield* sql`CREATE INDEX messages_delivered_author ON messages(author_mailbox, delivery_sequence) WHERE state = 'delivered'`;
    yield* sql`CREATE INDEX messages_delivered_author_domain ON messages(author_domain, delivery_sequence) WHERE state = 'delivered'`;
    yield* sql`CREATE INDEX messages_delivered_message_id ON messages(message_id_shown, delivery_sequence) WHERE state = 'delivered'`;
    // Banquinha's needs_human count (getInboxStatus) reads only this index, however large the inbox.
    yield* sql`CREATE INDEX messages_delivered_needs_human ON messages(id) WHERE state = 'delivered' AND agent_state = 'needs_human'`;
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
      rfc822_depth_exceeded INTEGER NOT NULL DEFAULT 0 CHECK (rfc822_depth_exceeded IN (0, 1)),
      PRIMARY KEY (message_id, attachment_index)
    )`;
    // Keeps the high-water mark even if delivered messages are later deleted.
    // `retention_floor` is the highest delivery sequence ever removed: only
    // retention deletes a delivered row (agents change state, never delete),
    // so the trigger below keeps it for the feed's `expired_since_cursor`.
    yield* sql`CREATE TABLE delivery_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_value INTEGER NOT NULL,
      retention_floor INTEGER NOT NULL DEFAULT 0
    )`;
    yield* sql`INSERT INTO delivery_counter (id, last_value) VALUES (1, 0)`;
    yield* sql`CREATE TRIGGER raise_retention_floor AFTER DELETE ON messages WHEN OLD.state = 'delivered'
      BEGIN
        UPDATE delivery_counter SET retention_floor = max(retention_floor, OLD.delivery_sequence) WHERE id = 1;
      END`;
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
    yield* sql`CREATE TABLE quarantine_usage (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      bytes INTEGER NOT NULL,
      messages INTEGER NOT NULL,
      evictions INTEGER NOT NULL,
      stubs INTEGER NOT NULL
    )`;
    yield* sql`INSERT INTO quarantine_usage (id, bytes, messages, evictions, stubs) VALUES (1, 0, 0, 0, 0)`;
    yield* sql`CREATE TRIGGER count_quarantine_insert AFTER INSERT ON messages
      WHEN NEW.state = 'quarantined' AND NEW.body_dropped = 0
      BEGIN
        UPDATE quarantine_usage SET bytes = bytes + NEW.raw_size, messages = messages + 1 WHERE id = 1;
      END`;
    yield* sql`CREATE TRIGGER count_quarantine_change AFTER UPDATE OF state, body_dropped ON messages
      WHEN OLD.state = 'quarantined' AND OLD.body_dropped = 0 AND (NEW.state = 'delivered' OR NEW.body_dropped = 1)
      BEGIN
        UPDATE quarantine_usage
        SET bytes = bytes - OLD.raw_size, messages = messages - 1, stubs = stubs + NEW.body_dropped WHERE id = 1;
      END`;
    yield* sql`CREATE TRIGGER count_quarantine_delete AFTER DELETE ON messages
      WHEN OLD.state = 'quarantined' AND OLD.body_dropped = 0
      BEGIN
        UPDATE quarantine_usage SET bytes = bytes - OLD.raw_size, messages = messages - 1 WHERE id = 1;
      END`;
    yield* sql`CREATE TABLE quarantine_cleanup (
      prefix TEXT PRIMARY KEY,
      ingest_id TEXT NOT NULL,
      recheck_at INTEGER NOT NULL
    )`;
    yield* sql`CREATE INDEX quarantine_cleanup_ingest ON quarantine_cleanup(ingest_id)`;
    yield* sql`CREATE INDEX quarantine_cleanup_due ON quarantine_cleanup(recheck_at, prefix)`;
    // The rowid is the message's delivery sequence (spec #36): newest-first
    // search pages by rowid, and the join back to `messages` uses its
    // unique `delivery_sequence`.
    yield* sql`CREATE VIRTUAL TABLE messages_fts USING fts5(
      subject, body, author_address, author_name, attachment_filenames,
      tokenize = 'unicode61 remove_diacritics 2'
    )`;
    // A relevance search's ranking, fixed on its first page so later pages
    // neither repeat nor skip a match when new mail moves the scores. Only
    // delivery sequences (no mail data); kept RELEVANCE_SNAPSHOT_SECONDS and
    // swept in bounded batches whenever a new one is stored.
    yield* sql`CREATE TABLE search_snapshots (
      id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      sequences TEXT NOT NULL CHECK (json_valid(sequences))
    )`;
    yield* sql`CREATE INDEX search_snapshots_expiry ON search_snapshots(expires_at)`;
    // Indexed text is mail data: it goes with its delivered message (retention).
    yield* sql`CREATE TRIGGER unindex_removed_message AFTER DELETE ON messages WHEN OLD.state = 'delivered'
      BEGIN
        DELETE FROM messages_fts WHERE rowid = OLD.delivery_sequence;
      END`;
    yield* sql`CREATE TABLE sender_policy (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      mode TEXT NOT NULL CHECK (mode IN ('allowlist', 'any_authenticated'))
    )`;
    yield* sql`INSERT INTO sender_policy (id, mode) VALUES (1, 'allowlist')`;
    yield* sql`CREATE TABLE sender_allowlist (entry TEXT NOT NULL PRIMARY KEY)`;
    // Read accounting (spec #36): one row per UTC day, principal and agent
    // operation, the same on HTTP and MCP; no row per request.
    yield* sql`CREATE TABLE read_counters (
      day TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      reads INTEGER NOT NULL CHECK (reads > 0),
      PRIMARY KEY (day, principal_id, operation)
    ) WITHOUT ROWID`;
    // First and last access to a message's body or attachments, by principal;
    // removed with the message, so it follows message retention.
    yield* sql`CREATE TABLE message_access (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      principal_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('body', 'attachment')),
      first_at INTEGER NOT NULL,
      last_at INTEGER NOT NULL,
      PRIMARY KEY (message_id, principal_id, kind)
    ) WITHOUT ROWID`;
    // Agent acts: change sequence, idempotency keys, daily budget, act audit (`inbox-acts.ts`).
    yield* createActTables;
    // `changed_since` (#46): delivered messages an agent has changed, by version.
    // Queries must include `state = 'delivered'` and `version > 0` literally.
    yield* sql`CREATE INDEX messages_delivered_changed ON messages(version) WHERE state = 'delivered' AND version > 0`;
  }),
  // Feed items (ADR 0016): a second message source in the same table, so
  // list, feed, search, state, labels, decisions, retention and erasure by id
  // work on them unchanged. A feed item's mail-only columns hold neutral
  // values: empty envelope, no headers but `subject` (the title) and
  // `date_header` (the publisher's date), an empty `auth_record`.
  "2_feed_items": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE messages ADD COLUMN source TEXT NOT NULL DEFAULT 'inbound_email'
      CHECK (source IN ('inbound_email', 'feed_item'))`;
    yield* sql`ALTER TABLE messages ADD COLUMN feed_subscription_id TEXT`;
    // The item's identity in its subscription (`feedItemKey` in feed-items.ts).
    yield* sql`ALTER TABLE messages ADD COLUMN feed_item_key TEXT`;
    // The subscription's URL when the item was fetched.
    yield* sql`ALTER TABLE messages ADD COLUMN feed_url TEXT`;
    yield* sql`ALTER TABLE messages ADD COLUMN feed_item_url TEXT`;
    // The author's name (publisher text), else the feed's title; mail keeps its author in `from_header`.
    yield* sql`ALTER TABLE messages ADD COLUMN feed_author TEXT`;
    // Every item key a subscription has seen, delivered or not: an item is stored at most once per subscription.
    yield* sql`CREATE TABLE feed_seen_items (
      subscription_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      seen_at INTEGER NOT NULL,
      PRIMARY KEY (subscription_id, item_key)
    ) WITHOUT ROWID`;
    // A subscription's first fetch, which records every key as seen and delivers nothing (spec #195, story 20).
    yield* sql`CREATE TABLE feed_baselines (
      subscription_id TEXT PRIMARY KEY,
      baselined_at INTEGER NOT NULL
    ) WITHOUT ROWID`;
  }),
  // Faithful feed items (ticket #200): enclosures, probable duplicates by link, and the daily item cap.
  "3_feed_item_details": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // The item's enclosures as JSON (`FeedEnclosure[]` in feed-items.ts); null on mail.
    yield* sql`ALTER TABLE messages ADD COLUMN feed_enclosures TEXT`;
    // The normalised item link (`normalisedFeedLink`): a later feed item with the same one is a probable duplicate.
    yield* sql`ALTER TABLE messages ADD COLUMN feed_item_link TEXT`;
    yield* sql`CREATE INDEX messages_feed_item_link ON messages(feed_item_link) WHERE feed_item_link IS NOT NULL`;
    // Feed items delivered per subscription on its latest UTC day with a delivery, for the daily cap: one row per subscription.
    yield* sql`CREATE TABLE feed_daily_deliveries (
      subscription_id TEXT PRIMARY KEY,
      day TEXT NOT NULL,
      delivered INTEGER NOT NULL
    ) WITHOUT ROWID`;
  }),
  // Held-back feed items (owner decision 5 on PR #206): entries past an item cap or the storage quota wait here,
  // seen but not delivered, until a fetch has room. The entry's JSON is already at its message's R2 key, and
  // `feed_url` is the subscription's URL when it was fetched, as a delivered item records it.
  "4_feed_held_items": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE feed_held_items (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      message_id TEXT NOT NULL UNIQUE,
      feed_url TEXT NOT NULL,
      held_at INTEGER NOT NULL,
      UNIQUE (subscription_id, item_key)
    )`;
    yield* sql`CREATE INDEX feed_held_items_order ON feed_held_items(subscription_id, seq)`;
  }),
  // Agent deletion (ADR 0018): a delivered message an agent deleted is pending deletion, with who deleted it and
  // when, until the maintenance call erases it (#215) or an owner restores it (#216). A marker beside `state`, not a
  // third state: widening `state`'s CHECK means rebuilding `messages`, whose drop would cascade to its attachments,
  // labels and decisions. So the row stays `delivered` for the usage counters (it keeps counting toward the storage
  // quota), the retention floor and the search index; every agent read path filters on `VISIBLE` instead.
  "5_agent_deletion": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE messages ADD COLUMN pending_deletion_at INTEGER CHECK (pending_deletion_at IS NULL OR state = 'delivered')`;
    // The deleting principal; set exactly when `pending_deletion_at` is.
    yield* sql`ALTER TABLE messages ADD COLUMN pending_deletion_by TEXT
      CHECK ((pending_deletion_by IS NULL) = (pending_deletion_at IS NULL))`;
    // The erasure 24 hours after deletion (#215) reads the oldest first.
    yield* sql`CREATE INDEX messages_pending_deletion ON messages(pending_deletion_at, id) WHERE pending_deletion_at IS NOT NULL`;
    yield* widenActAuditOutcomes;
  }),
  // Attended inboxes (ADR 0019): each message's thread, until a person answers or closes it, and the answers.
  "6_attended_mail": createAttendedTables,
  // The assistant of attended inboxes (ADR 0020).
  "7_attended_assistant": addAssistantColumns,
};

/**
 * The condition every agent read path puts on `messages`, as `alias` names it
 * in the query: delivered and not pending deletion (ADR 0018). Keeps
 * `state = 'delivered'` literally, so the partial indexes still apply.
 */
const visible = (alias: "" | "m." = "") => `${alias}state = 'delivered' AND ${alias}pending_deletion_at IS NULL`;
const VISIBLE = visible();
const VISIBLE_M = visible("m.");

/**
 * `duplicate_of` as agents see it, as `alias` names `messages` in the query
 * (an alias is needed: the subquery's own `messages` would take a bare name):
 * a reference to a message pending deletion reads as null, so a visible copy
 * never reveals a hidden message's id (ADR 0005, ADR 0018). The stored
 * reference stays, so a restore brings it back.
 */
const visibleDuplicateOf = (alias: "m.") =>
  `CASE WHEN EXISTS (SELECT 1 FROM messages d WHERE d.id = ${alias}duplicate_of AND d.pending_deletion_at IS NOT NULL)
    THEN NULL ELSE ${alias}duplicate_of END AS duplicate_of`;

/** The number of the newest migration in `inboxMigrations`; read on each call, as tests may change the record. */
const latestMigration = (): number =>
  Math.max(0, ...Object.keys(inboxMigrations).map((key) => Number(/^(\d+)_/.exec(key)?.[1] ?? 0)));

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

/**
 * What a sender-policy change keeps as its acting user once that id is past
 * its period (ADR 0010): the change itself still explains its releases.
 */
export const REMOVED_ACTING_USER = "removed";

/** What the scheduled run tells an inbox's maintenance call: config, and the inbox's own retention period. */
export interface MaintenancePolicy {
  readonly retentionDays: number;
  readonly messagesPerRun: number;
  readonly quarantineExpirySeconds: number;
  readonly storageQuota: IngestionLimits["storageQuota"];
  /** The service-wide periods of the inbox's own records (ADR 0010). */
  readonly periodsDays: Pick<ServicePeriodsDays, "actAudit" | "readCounters" | "policyChangeActingUser">;
  /** At most this many rows pruned per table. */
  readonly rowsPerRun: number;
  /** How long an agent's deletion stays pending before it is erased (ADR 0018). */
  readonly pendingDeletionHours: number;
}

export interface MaintenanceResult {
  /** Full quarantined messages stubbed on expiry. */
  readonly quarantineExpiry: number;
  readonly retention: RetentionCounts;
  readonly pruning: InboxPruningCounts;
  readonly agentDeletions: AgentDeletionErasure;
  readonly quota: QuotaState;
}

/**
 * The messages agents deleted (ADR 0018) that this maintenance call erased,
 * every such erasure not yet confirmed in the erasure ledger, this call's
 * included, for the caller to record (`erasuresRecorded`), and whether
 * deletions past their pending period were left for a later run.
 */
export interface AgentDeletionErasure {
  readonly erasedIds: ReadonlyArray<string>;
  readonly unrecorded: ReadonlyArray<UnrecordedAgentDeletion>;
  readonly more: boolean;
}

/**
 * Key-value storage, not a table: chosen when migrations ran only in
 * `initialise()` (ADR 0005), before ADR 0017 made them reach existing
 * inboxes; key-value storage needs none.
 */
const UNRECORDED_ERASURES_KEY = "erasure.unrecorded";
/** The readers of the unrecorded ids: their access records went with the messages. */
const UNRECORDED_READERS_KEY = "erasure.unrecorded-readers";
/** Allowlist-history entries erased but not yet confirmed in the erasure ledger. */
const UNRECORDED_POLICY_ENTRIES_KEY = "erasure.unrecorded-allowlist";
/**
 * Agent deletions erased but not yet confirmed in the erasure ledger, with
 * their readers: apart from an organization's erasures, whose next call
 * returns its unrecorded readers to Banquinha.
 */
const UNRECORDED_AGENT_DELETIONS_KEY = "erasure.unrecorded-agent-deletions";

export interface ErasureResult {
  readonly erased: number;
  /** Given ids that named no message. */
  readonly skipped: number;
  /** A by-sender erasure left messages from that sender. */
  readonly more: boolean;
  readonly readers: ReadonlyArray<MessageReader>;
  /** Erased ids not yet confirmed in the erasure ledger, this call's included. */
  readonly unrecorded: ReadonlyArray<string>;
  /** Allowlist-history entries this call erased: by sender only. */
  readonly allowlistEntriesErased: number;
  /** Erased allowlist-history entries not yet confirmed in the erasure ledger, this call's included. */
  readonly unrecordedPolicyEntries: ReadonlyArray<PolicyEntryRef>;
  readonly quota: QuotaState;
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

interface IngestResult {
  readonly stored: boolean;
  readonly duplicateOf: string | null;
  readonly quota: QuotaState;
  readonly cleanupPrefixes: ReadonlyArray<string>;
}

interface QuarantineUsage {
  readonly bytes: number;
  readonly messages: number;
  readonly evictions: number;
  readonly stubs: number;
}

/** Where a message came from (ADR 0016). */
export type MessageSource = "inbound_email" | "feed_item";

/** A feed item's subscription, feed URL and item link; null on mail. */
export interface FeedProvenance {
  readonly subscription_id: string;
  readonly feed_url: string;
  readonly item_url: string | null;
}

/** One new entry for `ingestFeedItems`. */
export interface FeedItemInput {
  /** `feedItemKey` of the entry. */
  readonly key: string;
  /** Stored as JSON in R2 under the message's prefix. */
  readonly item: FeedItem;
  /** The item's text as stored for agents, cut at the stored-text cap. */
  readonly bodyText: string | null;
  readonly textTruncated: boolean;
}

/** One fetch of one subscription, for `ingestFeedItems`. */
export interface FeedItemBatch {
  readonly inboxId: string;
  readonly subscriptionId: string;
  readonly feedUrl: string;
  readonly items: ReadonlyArray<FeedItemInput>;
  /**
   * New items past either cap, or past the storage quota, are held back and
   * delivered by a later fetch with room; at most `held` wait per subscription.
   */
  readonly caps: { readonly perFetch: number; readonly perDay: number; readonly held: number };
}

export interface FeedIngestResult {
  /** This was the subscription's first fetch: every key was recorded as seen and nothing delivered. */
  readonly baseline: boolean;
  /** Feed items delivered by this call, held ones included. */
  readonly stored: number;
  /**
   * New entries held back because the inbox is over its storage quota
   * (spec #195, story 32): a later fetch delivers them once there is room.
   */
  readonly postponed: number;
  /** New items held back by the per-fetch or per-day cap. */
  readonly overCap: number;
  /** Held items still waiting for this subscription after this call. */
  readonly held: number;
  /** The oldest held items dropped by this call to keep at most `caps.held`; they are never delivered. */
  readonly heldDropped: number;
  readonly quota: QuotaState;
}

/** The auth record of a feed item: no mail authentication applies. */
const FEED_ITEM_AUTH_RECORD = JSON.stringify({ dkim: [], spf: [] } satisfies AuthRecord);

export interface InboxUsageStatus {
  readonly delivered: { readonly messages: number; readonly bytes: number };
  /** Full quarantined messages only: stubs do not use the budget. */
  readonly quarantine: { readonly messages: number; readonly bytes: number };
  readonly overQuota: boolean;
  readonly lastDeliveredAt: number | null;
  /** Delivered messages whose agent state is `needs_human`. */
  readonly needsHuman: number;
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
  readonly body_dropped: boolean;
  readonly text_source: TextSource;
  readonly text_truncated: boolean;
  readonly unparsed_code: string | null;
  readonly headers_truncated: ReadonlyArray<string>;
  readonly attachments: ReadonlyArray<AttachmentRecord>;
}

/** Who changed a sender policy, from the provisioning context (ADR 0004, ADR 0007). */
export interface PolicyActor {
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly requestId: string;
}

type AllowlistChange = "add" | "remove";

type PolicyChange =
  | { readonly kind: "set_mode"; readonly from: PolicyMode; readonly to: PolicyMode }
  | { readonly kind: AllowlistChange; readonly entries: ReadonlyArray<string> };

interface PolicyChangeRecord {
  readonly id: number;
  readonly organization_id: string;
  readonly actor_user_id: string;
  readonly request_id: string;
  readonly changed_at: number;
  readonly change: PolicyChange;
}


/** Who reads, for the read accounting: the principal from the credential and the agent operation's name. */
export interface AgentReader {
  readonly principalId: string;
  readonly operation: string;
}

/** A page of a message's decision history: after this version (0 for the first page), at most `limit`. */
export interface DecisionPageQuery {
  readonly afterVersion: number;
  readonly limit: number;
}

export interface DecisionPage {
  readonly decisions: ReadonlyArray<DecisionRecord>;
  /** The last version on the page when more follow; null on the last page. */
  readonly next: number | null;
}

/**
 * An attachment opened for download, with the bytes to serve: `null` all of
 * them; `"unsatisfiable"` none (the range is outside it, or there was more
 * than one).
 */
export interface OpenedAttachment {
  readonly attachment: AttachmentRecord;
  readonly range: { readonly offset: number; readonly length: number } | "unsatisfiable" | null;
}

/**
 * A delivered message as the agent read operations shape it. Internal only:
 * the Worker builds the agent response from an allowlist of these fields
 * (`message-view.ts`). Leaves out storage and deduplication keys, arrival
 * time, quarantine and release metadata.
 */
export interface DeliveredMessage extends MessageHeaders {
  readonly id: string;
  readonly envelope_from: string;
  readonly envelope_to: string;
  readonly raw_size: number;
  readonly delivery_sequence: number;
  readonly delivered_at: number;
  readonly duplicate_of: string | null;
  readonly author_mailbox: string | null;
  readonly authentication_verdict: AuthenticationVerdict | null;
  readonly auth_record: AuthRecord;
  readonly body_text: string | null;
  readonly text_source: TextSource;
  readonly text_truncated: boolean;
  readonly unparsed_code: string | null;
  readonly headers_truncated: ReadonlyArray<string>;
  readonly agent_state: AgentState;
  readonly version: number;
  /** Agent labels by name, with who added them. */
  readonly labels: ReadonlyArray<LabelRecord>;
  readonly attachments: ReadonlyArray<Omit<AttachmentRecord, "r2_key">>;
  readonly source: MessageSource;
  readonly feed: FeedProvenance | null;
  /** A feed item's author name (or feed title); null on mail. */
  readonly feed_author: string | null;
  /** A feed item's enclosures, as declared; empty on mail. */
  readonly feed_enclosures: ReadonlyArray<FeedEnclosure>;
}

/** One delivered message for agent lists: no body, recipients or attachment details (`message-view.ts`). */
export type DeliveredSummary = Pick<DeliveredMessage,
  | "id" | "delivery_sequence" | "delivered_at" | "agent_state" | "version" | "duplicate_of" | "raw_size" | "unparsed_code"
  | "author_mailbox" | "authentication_verdict" | "auth_record" | "labels" | "source" | "feed" | "feed_author"
> & {
  /** The raw `Subject` and `From` header, each cut to its first `SUMMARY_PREVIEW_CHARS` characters. */
  readonly subject: string | null;
  readonly from_header: string | null;
  /** True when the header was longer than the preview. */
  readonly subject_cut: boolean;
  readonly from_header_cut: boolean;
  readonly attachment_count: number;
  readonly has_risky_attachment: boolean;
};

/**
 * Most characters of the raw `Subject` and `From` a summary carries. A
 * header can be stored at hundreds of KiB, and a page holds up to 100
 * summaries: this keeps every page far below the 32 MiB RPC limit. The full
 * value is in the message read.
 */
export const SUMMARY_PREVIEW_CHARS = 1024;

/** A page of the delivered-mail list, newest delivery first (spec #36). Every filter set must match. */
export interface ListQuery {
  readonly limit: number;
  /** Only deliveries with a lower sequence: the previous page's last one. */
  readonly beforeSequence?: number | undefined;
  readonly agentState?: AgentState | undefined;
  /** Normalised authenticated author mailbox (`local@domain`). */
  readonly authorMailbox?: string | undefined;
  /** Normalised authenticated author domain. */
  readonly authorDomain?: string | undefined;
  /** The `Message-ID` exactly as a message read shows it (`untrusted.message_id.value`). */
  readonly messageId?: string | undefined;
  /** The filters can match no message (a `from` that names no author): an empty page, still counted. */
  readonly matchesNothing?: boolean | undefined;
  /** Epoch ms, exclusive. */
  readonly deliveredAfter?: number | undefined;
  /** Epoch ms, exclusive. */
  readonly deliveredBefore?: number | undefined;
  readonly hasAttachments?: boolean | undefined;
  /** Only messages carrying this agent label. */
  readonly label?: string | undefined;
  /** Only mail, or only feed items. */
  readonly source?: MessageSource | undefined;
  /**
   * Only messages an agent changed after this version, in version order
   * (oldest change first) instead of newest delivery first. `beforeSequence`
   * does not apply: page on by passing the previous page's `next` here.
   */
  readonly changedSince?: number | undefined;
}

/** A page of the delivery feed, oldest delivery first (spec #36). */
export interface FeedQuery {
  readonly limit: number;
  /** Only deliveries with a higher sequence: the agent's position. */
  readonly afterSequence: number;
  /** Only mail, or only feed items. */
  readonly source?: MessageSource | undefined;
}

export interface FeedPage {
  readonly messages: ReadonlyArray<DeliveredSummary>;
  readonly hasMore: boolean;
  /** The highest delivery sequence assigned so far: the inbox's current feed position. */
  readonly head: number;
  /** The highest delivery sequence removed by retention; 0 when none was. */
  readonly retentionFloor: number;
}

export interface ListPage {
  readonly messages: ReadonlyArray<DeliveredSummary>;
  /**
   * Set when more matching messages follow: the position to continue from,
   * the delivery sequence to continue before, or with `changedSince` the
   * version to continue after.
   */
  readonly next: number | null;
}

/** How many of the best-ranked matches a relevance search pages through. */
export const RELEVANCE_WINDOW = 200;

/** How long a relevance search's stored ranking (and so its cursor) lasts. */
export const RELEVANCE_SNAPSHOT_SECONDS = 3600;

/** Expired rankings removed per new one, at most. */
const SNAPSHOT_SWEEP_BATCH = 20;

/** A page of search results; `match` comes from `search-query.ts`, never from the caller as is. */
export type SearchQuery = {
  readonly match: string;
  readonly limit: number;
} & (
  | {
    readonly sort: "newest";
    /** Only deliveries with a lower sequence: the previous page's last one. */
    readonly beforeSequence?: number | undefined;
  }
  | {
    readonly sort: "relevance";
    /** The ranking stored with the first page (`search_snapshots`); absent on the first page. */
    readonly snapshot?: string | undefined;
    /** Ranked matches already returned. */
    readonly offset?: number | undefined;
  }
);

export interface SearchPage {
  readonly messages: ReadonlyArray<DeliveredSummary>;
  /** Where the next page starts; null on the last page (or at the end of the relevance window). */
  readonly next: { readonly sequence: number; readonly offset?: number; readonly snapshot?: string } | null;
}

export interface QuarantineCursor {
  readonly receivedAt: number;
  readonly id: string;
}

type QuarantineMetadata = Pick<MessageRecord,
  "author_mailbox" | "authentication_verdict" | "quarantine_reason" | "raw_size" | "received_at" | "body_dropped"
>;

export interface AuthRecord {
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
  const [record] = yield* sql<{ id: number }>`INSERT INTO sender_policy_changes
    (organization_id, actor_user_id, request_id, changed_at, change)
    VALUES (${actor.organizationId}, ${actor.actorUserId}, ${actor.requestId}, ${changedAt}, ${JSON.stringify(change)})
    RETURNING id`;
  return { id: record!.id, changedAt };
});

// ADR 0005: a delivered message may reference only delivered mail.
/**
 * The earliest matching message. `before` limits it to mail received earlier,
 * so a released original is never flagged as a copy of a later message.
 */
const findDuplicate = Effect.fnUntraced(function* (
  dupKey: string, deliveredOnly: boolean, before?: { readonly receivedAt: number; readonly id: string },
) {
  const sql = yield* SqlClient.SqlClient;
  const earlier = before ? sql`AND (received_at, id) < (${before.receivedAt}, ${before.id})` : sql``;
  const [duplicate] = yield* sql<{ id: string }>`
    SELECT id FROM messages WHERE dup_key = ${dupKey} AND (${deliveredOnly ? 0 : 1} OR state = 'delivered') ${earlier}
    ORDER BY received_at, id LIMIT 1`;
  return duplicate?.id ?? null;
});

/** Feed items delivered for `subscriptionId` on the UTC day of `now`. */
const deliveredToday = Effect.fnUntraced(function* (subscriptionId: string, now: number) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ delivered: number }>`
    SELECT delivered FROM feed_daily_deliveries WHERE subscription_id = ${subscriptionId} AND day = ${utcDay(now)}`;
  return row?.delivered ?? 0;
});

/** Counts one more delivery for the day of `now`; a new day replaces the previous day's row. */
const countDeliveredToday = Effect.fnUntraced(function* (subscriptionId: string, now: number) {
  const sql = yield* SqlClient.SqlClient;
  const day = utcDay(now);
  yield* sql`INSERT INTO feed_daily_deliveries (subscription_id, day, delivered) VALUES (${subscriptionId}, ${day}, 1)
    ON CONFLICT (subscription_id) DO UPDATE SET
      delivered = CASE WHEN day = excluded.day THEN delivered + 1 ELSE 1 END, day = excluded.day`;
});

/** The earliest delivered feed item with the same normalised link, in any subscription of the inbox: a probable duplicate. */
const findFeedDuplicate = Effect.fnUntraced(function* (link: string) {
  const sql = yield* SqlClient.SqlClient;
  const [duplicate] = yield* sql<{ id: string }>`
    SELECT id FROM messages WHERE feed_item_link = ${link} AND state = 'delivered' ORDER BY delivery_sequence LIMIT 1`;
  return duplicate?.id ?? null;
});

/** An entry as `ingestFeedItems` takes it: its key, and its text cut at the stored-text cap. */
export const feedItemInput = (key: string, item: FeedItem): FeedItemInput => {
  const bodyText = item.text === null ? null : utf8Prefix(item.text, MAX_STORED_TEXT_BYTES);
  return { key, item, bodyText, textTruncated: bodyText !== item.text };
};

/** Whether the subscription has seen this key: delivered it, held it back, or listed it on its first fetch. */
const feedItemSeen = Effect.fnUntraced(function* (subscriptionId: string, key: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`SELECT 1 FROM feed_seen_items WHERE subscription_id = ${subscriptionId} AND item_key = ${key}`;
  return row !== undefined;
});

/**
 * Inserts one entry as a delivered feed item, in one transaction: the
 * message, its search index entry, its key as seen (or, for a held item,
 * the end of its hold) and the day's count. `gone` when the key was seen
 * meanwhile (or the held item already released or dropped); `over_quota`
 * or `over_cap` when a concurrent call used the room. The entry's JSON is
 * already at `r2Key`.
 */
const insertFeedItem = Effect.fnUntraced(function* (
  batch: Omit<FeedItemBatch, "items">, input: FeedItemInput, quota: IngestionLimits["storageQuota"],
  stored: { readonly id: string; readonly r2Key: string; readonly rawSize: number; readonly held: boolean },
) {
  const sql = yield* SqlClient.SqlClient;
  const { subscriptionId } = batch;
  return yield* sql.withTransaction(Effect.gen(function* () {
    if (stored.held) {
      const [row] = yield* sql`SELECT 1 FROM feed_held_items WHERE subscription_id = ${subscriptionId} AND item_key = ${input.key}`;
      if (row === undefined) return "gone" as const;
    } else if (yield* feedItemSeen(subscriptionId, input.key)) {
      return "gone" as const;
    }
    if (yield* usageOverQuota(quota)) return "over_quota" as const;
    const now = Date.now();
    // Checked again here: a concurrent fetch may have used the day's allowance meanwhile.
    if ((yield* deliveredToday(subscriptionId, now)) >= batch.caps.perDay) return "over_cap" as const;
    const link = normalisedFeedLink(input.item.link);
    yield* sql`INSERT INTO messages ${sql.insert({
      id: stored.id,
      r2_key: stored.r2Key,
      envelope_from: "",
      envelope_to: "",
      subject: input.item.title,
      date_header: input.item.date,
      headers_truncated: "[]",
      raw_size: stored.rawSize,
      received_at: now,
      delivery_sequence: yield* nextDeliverySequence,
      delivered_at: now,
      body_text: input.bodyText,
      text_source: input.bodyText === null ? "none" : input.item.textSource,
      text_truncated: input.textTruncated ? 1 : 0,
      state: "delivered",
      auth_record: FEED_ITEM_AUTH_RECORD,
      // Never matches mail: a mail key is a bare hash (mime.ts).
      dup_key: `feed:${input.key}`,
      source: "feed_item",
      feed_subscription_id: subscriptionId,
      feed_item_key: input.key,
      feed_url: batch.feedUrl,
      feed_item_url: input.item.link,
      feed_author: input.item.author,
      feed_enclosures: input.item.enclosures.length === 0 ? null : JSON.stringify(input.item.enclosures),
      feed_item_link: link,
      duplicate_of: link === null ? null : yield* findFeedDuplicate(link),
    })}`;
    yield* indexMessage(stored.id, { author: input.item.author });
    if (stored.held) {
      yield* sql`DELETE FROM feed_held_items WHERE subscription_id = ${subscriptionId} AND item_key = ${input.key}`;
    } else {
      yield* sql`INSERT INTO feed_seen_items (subscription_id, item_key, seen_at) VALUES (${subscriptionId}, ${input.key}, ${now})`;
      yield* sql`DELETE FROM quarantine_cleanup WHERE prefix = ${prefixFromObjectKey(stored.r2Key)}`;
    }
    yield* countDeliveredToday(subscriptionId, now);
    return "stored" as const;
  }));
});

/**
 * Holds an entry back: its key is recorded as seen, so the feed listing it
 * again changes nothing, and it waits in `feed_held_items` for a fetch with
 * room. Its JSON is already at the message's R2 key. False when the key was
 * seen meanwhile.
 */
const holdFeedItem = Effect.fnUntraced(function* (
  subscriptionId: string, key: string, held: { readonly messageId: string; readonly r2Key: string; readonly feedUrl: string },
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(Effect.gen(function* () {
    if (yield* feedItemSeen(subscriptionId, key)) return false;
    const now = Date.now();
    yield* sql`INSERT INTO feed_seen_items (subscription_id, item_key, seen_at) VALUES (${subscriptionId}, ${key}, ${now})`;
    yield* sql`INSERT INTO feed_held_items (subscription_id, item_key, message_id, feed_url, held_at)
      VALUES (${subscriptionId}, ${key}, ${held.messageId}, ${held.feedUrl}, ${now})`;
    yield* sql`DELETE FROM quarantine_cleanup WHERE prefix = ${prefixFromObjectKey(held.r2Key)}`;
    return true;
  }));
});

const dropHeldFeedItem = Effect.fnUntraced(function* (subscriptionId: string, key: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM feed_held_items WHERE subscription_id = ${subscriptionId} AND item_key = ${key}`;
});

/**
 * Drops the subscription's oldest held items beyond `limit`; returns how
 * many are left and the message ids dropped. Their R2 prefixes go to the
 * cleanup records in the same transaction, so the alarm deletes any object
 * the caller's immediate delete misses. A dropped item stays seen: it is
 * never delivered.
 */
const trimHeldFeedItems = Effect.fnUntraced(function* (inboxId: string, subscriptionId: string, limit: number, recheckAt: number) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(Effect.gen(function* () {
    const dropped = yield* sql<{ seq: number; message_id: string }>`SELECT seq, message_id FROM feed_held_items
      WHERE subscription_id = ${subscriptionId} ORDER BY seq DESC LIMIT -1 OFFSET ${limit}`;
    yield* sql`DELETE FROM feed_held_items WHERE seq IN (SELECT value FROM json_each(${JSON.stringify(dropped.map(({ seq }) => seq))}))`;
    for (const { message_id } of dropped) {
      yield* sql`INSERT INTO quarantine_cleanup (prefix, ingest_id, recheck_at)
        VALUES (${messagePrefix(inboxId, message_id)}, ${message_id}, ${recheckAt}) ON CONFLICT (prefix) DO NOTHING`;
    }
    const [count] = yield* sql<{ left: number }>`SELECT COUNT(*) AS "left" FROM feed_held_items WHERE subscription_id = ${subscriptionId}`;
    return { left: count!.left, dropped: dropped.map(({ message_id }) => message_id) };
  }));
});

const nextDeliverySequence = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [counter] = yield* sql<{ last_value: number }>`
    UPDATE delivery_counter SET last_value = last_value + 1 WHERE id = 1 RETURNING last_value`;
  return counter!.last_value;
});

/** Delivered usage over the quota: the one rule for mail and feed items alike. */
const exceedsQuota = (usage: { readonly bytes: number; readonly messages: number }, quota: IngestionLimits["storageQuota"]) =>
  usage.bytes > quota.bytes || usage.messages > quota.messages;

/** Whether delivered usage is over the quota now, read without changing the stored quota state. */
const usageOverQuota = Effect.fnUntraced(function* (quota: IngestionLimits["storageQuota"]) {
  const sql = yield* SqlClient.SqlClient;
  const [usage] = yield* sql<{ bytes: number; messages: number }>`SELECT bytes, messages FROM delivered_usage WHERE id = 1`;
  return exceedsQuota(usage!, quota);
});

/** Use inside any transaction that changes delivered usage. Replays return the current revision. */
const refreshQuotaState = Effect.fnUntraced(function* (quota: IngestionLimits["storageQuota"]) {
  const sql = yield* SqlClient.SqlClient;
  const [usage] = yield* sql<{ bytes: number; messages: number; over_quota: 0 | 1; quota_revision: number }>`
    SELECT bytes, messages, over_quota, quota_revision FROM delivered_usage WHERE id = 1`;
  const overQuota = exceedsQuota(usage!, quota);
  if (overQuota === Boolean(usage!.over_quota)) return { overQuota, revision: usage!.quota_revision };
  const revision = usage!.quota_revision + 1;
  yield* sql`UPDATE delivered_usage SET over_quota = ${overQuota ? 1 : 0}, quota_revision = ${revision} WHERE id = 1`;
  return { overQuota, revision };
});

const readQuarantineUsage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [usage] = yield* sql<QuarantineUsage>`SELECT bytes, messages, evictions, stubs FROM quarantine_usage WHERE id = 1`;
  return usage!;
});

/** Converts a full quarantined message to a stub and records its R2 cleanup in the same transaction. */
const stubQuarantinedMessage = Effect.fnUntraced(function* (
  id: string, cleanup: { readonly ingestId: string; readonly recheckAt: number }, evicted: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const [stub] = yield* sql<{ r2_key: string }>`UPDATE messages
    SET body_dropped = 1, body_text = NULL, text_source = 'none', text_truncated = 0
    WHERE id = ${id} AND state = 'quarantined' AND body_dropped = 0 RETURNING r2_key`;
  if (!stub) return;
  yield* sql`DELETE FROM attachments WHERE message_id = ${id}`;
  const prefix = prefixFromObjectKey(stub.r2_key);
  yield* sql`INSERT INTO quarantine_cleanup (prefix, ingest_id, recheck_at)
    VALUES (${prefix}, ${cleanup.ingestId}, ${cleanup.recheckAt})`;
  if (evicted) yield* sql`UPDATE quarantine_usage SET evictions = evictions + 1 WHERE id = 1`;
  return prefix;
});

const scheduleQuarantineCleanup = Effect.fnUntraced(function* (storage: DurableObjectStorage, recheckAt: number) {
  const alarm = yield* Effect.promise(() => storage.getAlarm());
  if (alarm === null || alarm > recheckAt) {
    yield* Effect.promise(() => storage.setAlarm(recheckAt));
  }
});

const makeQuarantineRoom = Effect.fnUntraced(function* (
  rawSize: number,
  budget: IngestionLimits["quarantineBudget"],
  cleanup: { readonly ingestId: string; readonly recheckAt: number },
) {
  const sql = yield* SqlClient.SqlClient;
  const usage = yield* readQuarantineUsage;
  let bytes = usage.bytes + rawSize;
  let messages = usage.messages + 1;
  if (bytes <= budget.bytes && messages <= budget.messages) return true;
  // A message bigger than the whole budget can never fit: evict nothing.
  if (rawSize > budget.bytes) return false;
  const candidates = yield* sql<{ id: string; raw_size: number }>`SELECT id, raw_size FROM messages
    WHERE state = 'quarantined' AND body_dropped = 0 AND quarantine_reason <> 'not_allowlisted' AND ${sql.literal(releasedByPeople(Date.now()))}
    ORDER BY received_at, id`;
  // Find the shortest run of oldest candidates that makes room before
  // touching any of them, so eviction never drops content without admitting
  // the new message (ADR 0007).
  let needed = 0;
  while (needed < candidates.length && (bytes > budget.bytes || messages > budget.messages)) {
    bytes -= candidates[needed]!.raw_size;
    messages--;
    needed++;
  }
  if (bytes > budget.bytes || messages > budget.messages) return false;
  for (const candidate of candidates.slice(0, needed)) yield* stubQuarantinedMessage(candidate.id, cleanup, true);
  return true;
});

/**
 * Deletes messages: the one path that removes a message, which any later
 * deletion (such as erasure) should also take. The row's cascades and triggers take everything derived from it:
 * attachments, labels, decisions, access records, the search row, replay
 * content and, for delivered mail, the usage counters and the feed's
 * retention floor. Its R2 prefix goes to the cleanup records for this
 * object's alarm. Call inside a transaction, then schedule the alarm when
 * anything was deleted.
 */
const deleteMessages = Effect.fnUntraced(function* (ids: ReadonlyArray<string>, recheckAt: number) {
  const sql = yield* SqlClient.SqlClient;
  if (ids.length === 0) return 0;
  const deleted = yield* sql<{ id: string; r2_key: string }>`DELETE FROM messages
    WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)})) RETURNING id, r2_key`;
  for (const { id, r2_key } of deleted) {
    // A stub's prefix may still be waiting for its own cleanup.
    yield* sql`INSERT INTO quarantine_cleanup (prefix, ingest_id, recheck_at)
      VALUES (${prefixFromObjectKey(r2_key)}, ${id}, ${recheckAt}) ON CONFLICT (prefix) DO NOTHING`;
  }
  return deleted.length;
});

/**
 * Erasure by ids (ADR 0010), inside the caller's transaction: captures the
 * messages' readers before their access records go, clears label names in
 * their act-audit rows, deletes them through `deleteMessages` and schedules
 * the cleanup alarm, which deletes their R2 content.
 */
const eraseByIds = Effect.fnUntraced(function* (storage: DurableObjectStorage, ids: ReadonlyArray<string>, recheckAt: number) {
  const readers = yield* readersOf(ids);
  yield* clearAuditLabels(ids);
  const erased = yield* deleteMessages(ids, recheckAt);
  if (erased > 0) yield* scheduleQuarantineCleanup(storage, recheckAt);
  return { erased, readers };
});

/**
 * Erases the messages pending deletion since before `cutoff`, oldest
 * deletion first (ADR 0018), and keeps each with its deleting principal and
 * readers until the erasure ledger holds it. At most `limit` wait unrecorded,
 * this call's included, so while the ledger cannot be written the backlog
 * stays one batch and the rest stay pending, hidden and counted in the quota.
 */
const eraseDueAgentDeletions = Effect.fnUntraced(function* (
  storage: DurableObjectStorage, now: number, cutoff: number, limit: number, recheckAt: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const held = storage.kv.get<ReadonlyArray<UnrecordedAgentDeletion>>(UNRECORDED_AGENT_DELETIONS_KEY) ?? [];
  const room = Math.max(0, limit - held.length);
  const due = yield* sql<{ id: string; deleted_by: string }>`SELECT id, pending_deletion_by AS deleted_by FROM messages
    WHERE pending_deletion_at IS NOT NULL AND pending_deletion_at < ${cutoff} AND ${sql.literal(releasedByPeople(now))}
    ORDER BY pending_deletion_at, id LIMIT ${room + 1}`;
  const erasing = due.slice(0, room);
  const ids = erasing.map(({ id }) => id);
  const { readers } = yield* eraseByIds(storage, ids, recheckAt);
  const unrecorded = [
    ...held,
    ...erasing.map(({ id, deleted_by }): UnrecordedAgentDeletion => ({
      messageId: id,
      deletedBy: deleted_by,
      readers: readers.filter(({ messageId }) => messageId === id).map(({ messageId: _id, ...reader }) => reader),
    })),
  ];
  if (ids.length > 0) storage.kv.put(UNRECORDED_AGENT_DELETIONS_KEY, unrecorded);
  return { erasedIds: ids, unrecorded, more: due.length > room };
});

/** Stubs one batch of expired quarantine, oldest first; returns how many. */
const stubExpiredQuarantine = Effect.fnUntraced(function* (now: number, cutoff: number, recheckAt: number) {
  const sql = yield* SqlClient.SqlClient;
  const candidates = yield* sql<{ id: string }>`SELECT id FROM messages
    WHERE state = 'quarantined' AND body_dropped = 0 AND received_at < ${cutoff} AND ${sql.literal(releasedByPeople(now))}
    ORDER BY received_at, id LIMIT ${QUARANTINE_EXPIRY_BATCH_SIZE}`;
  let stubbed = 0;
  for (const { id } of candidates) {
    // The cleanup record is keyed by the message's own id, so a replayed
    // queue pointer for it also finds and finishes the cleanup.
    const prefix = yield* stubQuarantinedMessage(id, { ingestId: id, recheckAt }, false);
    if (prefix !== undefined) stubbed++;
  }
  return stubbed;
});

/**
 * The oldest messages past the retention cutoff, at most `limit`: delivered
 * mail by delivery time (a release is a delivery) and quarantine stubs by
 * arrival. Delivery sequences and delivery times rise together (both are set
 * in the same serial transaction), so the oldest deliveries are the lowest
 * sequences and the read stays on the sequence index, never the whole inbox.
 */
const messagesPastRetention = Effect.fnUntraced(function* (now: number, cutoff: number, limit: number) {
  const sql = yield* SqlClient.SqlClient;
  const delivered = yield* sql<{ id: string; aged_from: number }>`SELECT id, delivered_at AS aged_from FROM (
      SELECT id, delivered_at FROM messages WHERE delivery_sequence IS NOT NULL AND ${sql.literal(releasedByPeople(now))}
      ORDER BY delivery_sequence LIMIT ${limit}
    ) WHERE delivered_at < ${cutoff}`;
  const stubs = yield* sql<{ id: string; aged_from: number }>`SELECT id, received_at AS aged_from FROM messages
    WHERE state = 'quarantined' AND body_dropped = 1 AND received_at < ${cutoff} AND ${sql.literal(releasedByPeople(now))}
    ORDER BY received_at, id LIMIT ${limit}`;
  return [...delivered.map((row) => ({ ...row, delivered: true })), ...stubs.map((row) => ({ ...row, delivered: false }))]
    .sort((a, b) => a.aged_from - b.aged_from || (a.id < b.id ? -1 : 1))
    .slice(0, limit);
});

/**
 * The inbox's own records past their service-wide periods (ADR 0010), at most
 * `rowsPerRun` per table: act audit rows by act time, read counters by UTC
 * day, expired idempotency keys and daily act-budget rows, and the acting user's id in old
 * sender-policy changes is replaced by `REMOVED_ACTING_USER`.
 */
const pruneInboxRecords = Effect.fnUntraced(function* (now: number, policy: MaintenancePolicy) {
  const sql = yield* SqlClient.SqlClient;
  const { periodsDays, rowsPerRun } = policy;
  const actAudit = yield* sql<{ id: number }>`DELETE FROM act_audit WHERE id IN (
      SELECT id FROM act_audit WHERE at < ${now - periodsDays.actAudit * DAY_MS} ORDER BY at, id LIMIT ${rowsPerRun})
    RETURNING id`;
  const readCounters = yield* sql<{ day: string }>`DELETE FROM read_counters WHERE (day, principal_id, operation) IN (
      SELECT day, principal_id, operation FROM read_counters WHERE day < ${utcDay(now - periodsDays.readCounters * DAY_MS)}
      ORDER BY day LIMIT ${rowsPerRun})
    RETURNING day`;
  // The act pipeline sweeps keys too, but only when an act comes.
  const idempotencyKeys = yield* sql<{ idem_key: string }>`DELETE FROM idempotency_keys WHERE (principal_id, idem_key) IN (
      SELECT principal_id, idem_key FROM idempotency_keys WHERE expires_at <= ${now} ORDER BY expires_at LIMIT ${rowsPerRun})
    RETURNING idem_key`;
  // The act pipeline sweeps budget rows too, but only when an act comes.
  const actBudget = yield* pruneActBudget(now, rowsPerRun);
  // Ids rise with change time, so the oldest changes come first; the table is small.
  const policyChangeActingUsers = yield* sql<{ id: number }>`UPDATE sender_policy_changes SET actor_user_id = ${REMOVED_ACTING_USER}
    WHERE id IN (SELECT id FROM sender_policy_changes
      WHERE changed_at < ${now - periodsDays.policyChangeActingUser * DAY_MS} AND actor_user_id <> ${REMOVED_ACTING_USER}
      ORDER BY id LIMIT ${rowsPerRun})
    RETURNING id`;
  return {
    actAudit: actAudit.length,
    readCounters: readCounters.length,
    idempotencyKeys: idempotencyKeys.length,
    actBudget,
    policyChangeActingUsers: policyChangeActingUsers.length,
  };
});

const readCleanupPrefixes = Effect.fnUntraced(function* (ingestId: string, stubKey?: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ prefix: string }>`SELECT prefix FROM quarantine_cleanup WHERE ingest_id = ${ingestId}`;
  const prefixes = rows.map(({ prefix }) => prefix);
  if (stubKey) {
    const prefix = prefixFromObjectKey(stubKey);
    if (!prefixes.includes(prefix)) prefixes.push(prefix);
  }
  return prefixes;
});

const unfoldHeader = (value: string): string => value.replace(/\r?\n(?=[ \t])/g, "");

/**
 * Indexes a delivered message for search. `feedItem` carries a feed item's
 * author: its title and author are publisher text, not mail headers, so no
 * header decoding. Mail reads no feed column, so a mail path never depends
 * on the feeds migration having run.
 */
const indexMessage = Effect.fnUntraced(function* (id: string, feedItem?: { readonly author: string | null }) {
  const sql = yield* SqlClient.SqlClient;
  const [message] = yield* sql<
    Pick<MessageRecord, "from_header" | "subject" | "body_text" | "author_mailbox"> & { delivery_sequence: number }
  >`SELECT from_header, subject, body_text, author_mailbox, delivery_sequence
    FROM messages WHERE id = ${id} AND state = 'delivered'`;
  if (!message) return;
  const [author] = feedItem ? [{ name: feedItem.author ?? "", address: "" }] : addressParser(unfoldHeader(message.from_header ?? ""));
  const subject = cleanDisplayText(feedItem ? message.subject ?? "" : decodeWords(unfoldHeader(message.subject ?? ""))).value;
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
  yield* sql`INSERT INTO messages_fts (rowid, subject, body, author_address, author_name, attachment_filenames)
    VALUES (${message.delivery_sequence}, ${subject}, ${body}, ${authorAddress}, ${authorName}, ${attachmentFilenames})`;
});

const readAttachments = Effect.fnUntraced(function* (messageId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<Omit<AttachmentRecord, "risky" | "rfc822_depth_exceeded"> & { risky: 0 | 1; rfc822_depth_exceeded: 0 | 1 }>`
    SELECT attachment_index, r2_key, filename, declared_type, size, sha256, risky, scan_state, rfc822_depth_exceeded
    FROM attachments WHERE message_id = ${messageId} ORDER BY attachment_index`;
  return rows.map((row): AttachmentRecord => ({ ...row, risky: row.risky === 1, rfc822_depth_exceeded: row.rfc822_depth_exceeded === 1 }));
});

/** A `DeliveredSummary` row as SQLite returns it, from `summaryColumns` over `messages m`. */
type SummaryRow = Omit<DeliveredSummary, "auth_record" | "has_risky_attachment" | "labels" | "subject_cut" | "from_header_cut" | "feed"> & FeedColumns & {
  readonly subject_cut: 0 | 1;
  readonly from_header_cut: 0 | 1;
  readonly auth_record: string;
  /** JSON array of `LabelRecord`, by name. */
  readonly labels: string;
  readonly has_risky_attachment: 0 | 1;
};

/** A message's feed columns as SQLite returns them. */
interface FeedColumns {
  readonly feed_subscription_id: string | null;
  readonly feed_url: string | null;
  readonly feed_item_url: string | null;
}

const feedProvenance = ({ feed_subscription_id, feed_url, feed_item_url }: FeedColumns): FeedProvenance | null =>
  feed_subscription_id === null || feed_url === null ? null : { subscription_id: feed_subscription_id, feed_url, item_url: feed_item_url };

/** The columns of a `DeliveredSummary`, selected from `messages m`; shared by list and search. */
const summaryColumns = (sql: SqlClient.SqlClient) =>
  sql`m.id, m.delivery_sequence, m.delivered_at, m.agent_state, m.version, ${sql.literal(visibleDuplicateOf("m."))}, m.raw_size,
    m.unparsed_code, m.author_mailbox, m.authentication_verdict, m.auth_record,
    m.source, m.feed_subscription_id, m.feed_url, m.feed_item_url, m.feed_author,
    substr(m.subject, 1, ${SUMMARY_PREVIEW_CHARS}) AS subject, length(m.subject) > ${SUMMARY_PREVIEW_CHARS} AS subject_cut,
    substr(m.from_header, 1, ${SUMMARY_PREVIEW_CHARS}) AS from_header,
    length(m.from_header) > ${SUMMARY_PREVIEW_CHARS} AS from_header_cut,
    (SELECT count(*) FROM attachments a WHERE a.message_id = m.id) AS attachment_count,
    EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.risky = 1) AS has_risky_attachment,
    (SELECT json_group_array(json_object('name', l.label, 'added_by', l.added_by, 'added_at', l.added_at))
      FROM (SELECT label, added_by, added_at FROM message_labels WHERE message_id = m.id ORDER BY label) l) AS labels`;

const toDeliveredSummary = ({ feed_subscription_id, feed_url, feed_item_url, ...row }: SummaryRow): DeliveredSummary => ({
  ...row,
  feed: feedProvenance({ feed_subscription_id, feed_url, feed_item_url }),
  auth_record: JSON.parse(row.auth_record) as AuthRecord,
  has_risky_attachment: row.has_risky_attachment === 1,
  subject_cut: row.subject_cut === 1,
  from_header_cut: row.from_header_cut === 1,
  // json_group_array keeps the subquery's order in practice; sort to rely on nothing.
  labels: (JSON.parse(row.labels) as LabelRecord[]).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
});

const readDeliveryCounter = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [counter] = yield* sql<{ last_value: number; retention_floor: number }>`
    SELECT last_value, retention_floor FROM delivery_counter WHERE id = 1`;
  return counter!;
});

/**
 * Agent summaries (`DeliveredSummary`) of the messages matching
 * `conditions`, in delivery (or version) order. The conditions must include
 * `VISIBLE_M` (which holds `m.state = 'delivered'` literally, for the partial indexes).
 */
const selectSummaries = Effect.fnUntraced(function* (
  conditions: ReadonlyArray<Statement.Fragment>, order: "ASC" | "DESC", limit: number,
  by: "delivery_sequence" | "version" = "delivery_sequence",
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<SummaryRow>`
    SELECT ${summaryColumns(sql)} FROM messages m WHERE ${sql.and(conditions)}
    ORDER BY m.${sql.literal(by)} ${sql.literal(order)} LIMIT ${limit}`;
  return rows.map(toDeliveredSummary);
});

/** The attachment at `index` of a delivered message (never of a quarantined one), with its storage key. */
const deliveredAttachment = Effect.fnUntraced(function* (messageId: string, index: number) {
  const sql = yield* SqlClient.SqlClient;
  const [visible] = yield* sql`SELECT 1 FROM messages WHERE id = ${messageId} AND ${sql.literal(VISIBLE)}`;
  if (!visible) return null;
  return (yield* readAttachments(messageId)).find((attachment) => attachment.attachment_index === index) ?? null;
});

/** The UTC day of a timestamp, `YYYY-MM-DD`: the period of the read counters and of the daily feed item cap. */
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

/** Counts one successful agent read; inside the read's transaction. */
const countRead = Effect.fnUntraced(function* (reader: AgentReader, at: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO read_counters (day, principal_id, operation, reads)
    VALUES (${utcDay(at)}, ${reader.principalId}, ${reader.operation}, 1)
    ON CONFLICT (day, principal_id, operation) DO UPDATE SET reads = reads + 1`;
});

/** Records a principal's access to one message's body or attachments; inside the read's transaction. */
const recordAccess = Effect.fnUntraced(function* (messageId: string, principalId: string, kind: "body" | "attachment", at: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO message_access (message_id, principal_id, kind, first_at, last_at)
    VALUES (${messageId}, ${principalId}, ${kind}, ${at}, ${at})
    ON CONFLICT (message_id, principal_id, kind) DO UPDATE SET last_at = excluded.last_at`;
});

/** Called inside the policy transaction. An omitted allowlist releases every eligible author. */
const releaseMessages = Effect.fnUntraced(function* (
  policyChange: { readonly id: number; readonly changedAt: number },
  addedEntries?: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const candidates = yield* sql<{ id: string; author_mailbox: string; dup_key: string; received_at: number }>`
    SELECT id, author_mailbox, dup_key, received_at FROM messages
    WHERE state = 'quarantined' AND body_dropped = 0 AND quarantine_reason = 'not_allowlisted' AND author_mailbox IS NOT NULL
    ORDER BY received_at, id`;
  for (const message of candidates) {
    if (addedEntries && !matchesAllowlist(message.author_mailbox, addedEntries)) continue;
    const duplicateOf = yield* findDuplicate(message.dup_key, true, { receivedAt: message.received_at, id: message.id });
    const sequence = yield* nextDeliverySequence;
    // A release is a new delivery (feed), not an agent change: the message
    // starts at 'new', version 0, so `changed_since` never lists it until an
    // agent acts on it. Agents cannot act on quarantined mail, so nothing is lost.
    yield* sql`UPDATE messages SET state = 'delivered', quarantine_reason = NULL, agent_state = 'new', version = 0,
      delivery_sequence = ${sequence}, delivered_at = ${policyChange.changedAt},
      release_policy_change_id = ${policyChange.id}, duplicate_of = ${duplicateOf}
      WHERE id = ${message.id}`;
    yield* indexMessage(message.id);
  }
});

/**
 * Why the inbox's Durable Object refused a call. A refusal is thrown, not
 * returned: a call that meets it is a bug or a race with a deletion, and the
 * queue consumer retries it. Within one Worker a throw across RPC logs `ok`
 * (spike 0005, question 8). The `code` survives RPC.
 */
export type InboxRefusalCode = "inbox_not_provisioned" | "inbox_deleting" | "inbox_not_deleting";

const refusal = (code: InboxRefusalCode, message: string) => Object.assign(new Error(message), { code });

/** True for a refusal with one of `codes`, as it arrives across RPC. */
export const isInboxRefusal = (error: unknown, codes: ReadonlyArray<InboxRefusalCode>): boolean =>
  typeof error === "object" && error !== null && codes.includes((error as { readonly code?: unknown }).code as InboxRefusalCode);

/** Where an inbox's Durable Object is in its life (ADR 0005); it only moves forward. */
export type ProvisioningState = "not_provisioned" | "provisioned" | "deleting";

export class InboxDO extends DurableObject<Env> {
  // Only the SQL client: migrations run in `initialise()` and on a provisioned
  // inbox's first call (ADR 0017), so a stray call to an id that was never
  // provisioned (or was purged) creates no schema. Rebuilt by `purge()`.
  private runtime;
  /** The newest migration this instance knows the schema has; 0 until it checks. Reset by `purge()`. */
  #migratedThrough = 0;
  /** The migration run in progress, which concurrent calls wait for. */
  #migrating: Promise<void> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.runtime = InboxDO.#sqlRuntime(ctx);
  }

  static #sqlRuntime(ctx: DurableObjectState) {
    return ManagedRuntime.make(SqliteClient.layer({ storage: ctx.storage }));
  }

  /** Refuse to serve unless this object lives in the EU jurisdiction (ADR 0002). */
  #assertEu(): void {
    if (this.ctx.id.jurisdiction !== "eu" && this.env.LOCAL_TEST !== "1") {
      throw new Error(`InboxDO outside EU jurisdiction: ${String(this.ctx.id.jurisdiction)}`);
    }
  }

  /** Reads the marker without writing anything, not even the schema. */
  #state(): ProvisioningState {
    const sql = this.ctx.storage.sql;
    const table = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'provisioning_marker'").toArray();
    if (table.length === 0) return "not_provisioned";
    const [marker] = sql.exec<{ state: "provisioned" | "deleting" }>("SELECT state FROM provisioning_marker WHERE id = 1").toArray();
    return marker?.state ?? "not_provisioned";
  }

  /** Whether any of our tables exist (the runtime's own `_cf_` and `sqlite_` tables aside). */
  #hasTables(): boolean {
    return this.ctx.storage.sql.exec(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' LIMIT 1",
    ).toArray().length > 0;
  }

  /** Every method except the lifecycle ones runs only on a provisioned inbox. */
  #assertProvisioned(): void {
    this.#assertEu();
    const state = this.#state();
    if (state === "not_provisioned") throw refusal("inbox_not_provisioned", "inbox not provisioned");
    if (state === "deleting") throw refusal("inbox_deleting", "inbox is being deleted");
  }

  /**
   * Gates every call but the lifecycle ones: refuses unless provisioned, then
   * applies any pending migrations before the call is served (ADR 0017).
   */
  async #provisionedAndMigrated(): Promise<void> {
    this.#assertProvisioned();
    if (this.#migratedThrough >= latestMigration()) return;
    // One run at a time; calls that arrive meanwhile are held by
    // blockConcurrencyWhile, and calls already in flight wait on the promise.
    this.#migrating ??= this.ctx.blockConcurrencyWhile(() => this.#migrate(Effect.void)).finally(() => {
      this.#migrating = undefined;
    });
    await this.#migrating;
  }

  /** Applies the pending migrations, then `andThen` (in the same run); records how far the schema now goes. */
  async #migrate<E>(andThen: Effect.Effect<void, E, SqlClient.SqlClient>): Promise<void> {
    const latest = latestMigration();
    await this.runtime.runPromise(SqliteMigrator.run({ loader: SqliteMigrator.fromRecord(inboxMigrations) }).pipe(Effect.andThen(andThen)));
    this.#migratedThrough = latest;
  }

  async #run<A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>): Promise<A> {
    await this.#provisionedAndMigrated();
    return await this.runtime.runPromise(effect);
  }

  #transaction<A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>): Promise<A> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(effect);
    }));
  }

  /**
   * Runs the migrations and writes the provisioned marker; `createInbox`
   * calls it after its D1 batch. Calling it again is harmless, and it never
   * moves an inbox back from deleting. `policyMode` is the initial sender
   * policy mode: applied only by the call that writes the marker, before any
   * mail can arrive, so it releases nothing.
   */
  async initialise(policyMode?: PolicyMode): Promise<void> {
    this.#assertEu();
    // A deleting inbox stays as it is: not migrated, not provisioned again.
    if (this.#state() === "deleting") return;
    // The migrations yield between statements; hold other calls until the marker is written.
    await this.ctx.blockConcurrencyWhile(() => this.#migrate(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(Effect.gen(function* () {
        const marked = yield* sql`INSERT OR IGNORE INTO provisioning_marker (id, state, provisioned_at)
          VALUES (1, 'provisioned', ${Date.now()}) RETURNING id`;
        if (marked.length === 1 && policyMode !== undefined) yield* sql`UPDATE sender_policy SET mode = ${policyMode} WHERE id = 1`;
      }));
    })));
  }

  /**
   * The agent deletions erased but not yet in the erasure ledger (ADR 0018).
   * The scheduled run leaves deleted inboxes out, so the deletion Workflow
   * records these itself before the purge removes them. Read-only; answers
   * in any state, as the inbox is marked deleting by then.
   */
  unrecordedAgentDeletions(): ReadonlyArray<UnrecordedAgentDeletion> {
    this.#assertEu();
    if (this.#state() === "not_provisioned") return [];
    return this.ctx.storage.kv.get<ReadonlyArray<UnrecordedAgentDeletion>>(UNRECORDED_AGENT_DELETIONS_KEY) ?? [];
  }

  /** First step of a deletion (ADR 0005): from here on the inbox refuses ingestion and policy writes. */
  markDeleting(): void {
    this.#assertEu();
    if (this.#state() !== "provisioned") return;
    this.ctx.storage.sql.exec("UPDATE provisioning_marker SET state = 'deleting', deleting_at = ? WHERE id = 1", Date.now());
  }

  /**
   * Deletes all of this object's storage (alarm included, from compatibility
   * date 2026-02-24) and resolves once the deletion is confirmed on disk.
   * A purged or never-provisioned object has nothing to purge, except tables
   * an `initialise()` left when it failed before writing the marker (an
   * abandoned create). Safe to retry.
   *
   * Never `ctx.abort()` here: on the platform a reset straight after
   * `deleteAll()` discarded the unconfirmed deletion, so every purge found
   * the storage back and the deletion Workflow never finished (#58).
   */
  async purge(): Promise<void> {
    this.#assertEu();
    const state = this.#state();
    if (state === "not_provisioned" && !this.#hasTables()) return;
    if (state === "provisioned") throw refusal("inbox_not_deleting", "inbox must be marked deleting before purge");
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.sync();
      // The SQL client outlives the storage; start it afresh.
      const stale = this.runtime;
      this.runtime = InboxDO.#sqlRuntime(this.ctx);
      this.#migratedThrough = 0;
      await stale.dispose();
    });
  }

  getSenderPolicy() {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(readSenderPolicy);
    }));
  }

  setPolicyMode(mode: PolicyMode, actor: PolicyActor, quota: IngestionLimits["storageQuota"]): Promise<QuotaState> {
    return this.#run(Effect.gen(function* () {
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
    return this.#run(Effect.gen(function* () {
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

  /**
   * The scheduled run's one call per active or paused inbox (ADR 0010), in
   * one transaction: stubs one batch of expired quarantine, then deletes the
   * oldest messages past the retention period, delivered mail and stubs
   * together, at most `messagesPerRun`, then erases the messages agents
   * deleted more than `pendingDeletionHours` ago (ADR 0018), at most
   * `messagesPerRun`, through the erasure by ids, then prunes the inbox's own records
   * past their service-wide periods (act audit, read counters, idempotency
   * keys, policy-change acting users), at most `rowsPerRun` each. Returns the
   * counts and the quota state for the caller to publish (ADR 0005), and
   * the erased agent deletions for the caller to write to the erasure ledger.
   *
   * R2 content is deleted by this object's cleanup alarm, through the same
   * cleanup records as eviction (#12), not by the scheduled run: usage drops
   * when the rows go, and the scheduled run keeps its subrequests for the
   * other jobs.
   */
  maintain(now: number, policy: MaintenancePolicy): Promise<MaintenanceResult> {
    const storage = this.ctx.storage;
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        // Ages are measured against the scheduled time; the cleanup time is real time.
        // Mail this old has no ingest still writing to it, so no grace period.
        const recheckAt = Date.now();
        const quarantineExpiry = yield* stubExpiredQuarantine(now, now - policy.quarantineExpirySeconds * 1000, recheckAt);
        const pastRetention = yield* messagesPastRetention(now, now - policy.retentionDays * DAY_MS, policy.messagesPerRun);
        const deleted = yield* deleteMessages(pastRetention.map(({ id }) => id), recheckAt);
        if (quarantineExpiry > 0 || deleted > 0) yield* scheduleQuarantineCleanup(storage, recheckAt);
        const delivered = pastRetention.filter((message) => message.delivered).length;
        // After retention: a pending message past its retention period is already gone.
        const agentDeletions = yield* eraseDueAgentDeletions(
          storage, now, now - policy.pendingDeletionHours * HOUR_MS, policy.messagesPerRun, recheckAt,
        );
        const pruning = yield* pruneInboxRecords(now, policy);
        return {
          quarantineExpiry,
          retention: { delivered, stubs: deleted - delivered },
          pruning,
          agentDeletions,
          quota: yield* refreshQuotaState(policy.storageQuota),
        };
      }));
    }));
  }

  refreshQuota(quota: IngestionLimits["storageQuota"]): Promise<QuotaState> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(refreshQuotaState(quota));
    }));
  }

  /**
   * Stores one message, applies its budget and records any R2 cleanup atomically.
   * On an attended inbox (ADR 0019) it also opens the message's thread,
   * and quarantined mail is kept whole whatever the budget: a person must see it.
   */
  ingest(
    input: IngestInput, limits: Pick<IngestionLimits, "storageQuota" | "quarantineBudget">, attended = false,
  ): Promise<IngestResult> {
    const { storageQuota, quarantineBudget } = limits;
    const storage = this.ctx.storage;
    return this.#run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            const [existing] = yield* sql<{ body_dropped: 0 | 1 }>`SELECT body_dropped FROM messages WHERE id = ${input.id}`;
            if (existing) return {
              stored: false, duplicateOf: null, quota: yield* refreshQuotaState(storageQuota),
              cleanupPrefixes: yield* readCleanupPrefixes(input.id, existing.body_dropped ? input.r2Key : undefined),
            };
            // A cleanup record without a row is a deleted message (retention or
            // erasure) whose R2 content is still waiting for the alarm: a replayed
            // pointer must not store it again, and can finish the cleanup itself.
            const prefix = prefixFromObjectKey(input.r2Key);
            const [deleted] = yield* sql`SELECT 1 FROM quarantine_cleanup WHERE prefix = ${prefix}`;
            if (deleted) return {
              stored: false, duplicateOf: null, quota: yield* refreshQuotaState(storageQuota), cleanupPrefixes: [prefix],
            };
            const policy = yield* readSenderPolicy;
            const decision = decideSenderPolicy({ auth: input.auth, fromFields: input.fromFields, ...policy });
            const delivered = decision.action === "deliver";
            const cleanup = { ingestId: input.id, recheckAt: Date.now() + QUARANTINE_CLEANUP_GRACE_MS };
            const keepBody = delivered || attended || (yield* makeQuarantineRoom(input.rawSize, quarantineBudget, cleanup));
            const duplicateOf = yield* findDuplicate(input.dupKey, delivered);
            const deliverySequence = delivered ? yield* nextDeliverySequence : null;
            yield* sql`INSERT INTO messages ${sql.insert({
              id: input.id,
              r2_key: input.r2Key,
              envelope_from: input.envelopeFrom,
              envelope_to: input.envelopeTo,
              ...input.headers,
              message_id_shown: messageIdText(input.headers.message_id)?.value ?? null,
              headers_truncated: JSON.stringify(input.headersTruncated),
              raw_size: input.rawSize,
              received_at: input.receivedAt,
              delivery_sequence: deliverySequence,
              delivered_at: delivered ? Date.now() : null,
              body_text: keepBody ? input.bodyText : null,
              text_source: keepBody ? input.textSource : "none",
              text_truncated: keepBody && input.textTruncated ? 1 : 0,
              unparsed_code: input.unparsedCode,
              state: delivered ? "delivered" : "quarantined",
              quarantine_reason: decision.action === "quarantine" ? decision.reason : null,
              author_mailbox: decision.mailbox,
              authentication_verdict: decision.verdict,
              auth_record: compactAuthRecord(input),
              dup_key: input.dupKey,
              duplicate_of: duplicateOf,
            })}`;
            if (!keepBody) yield* stubQuarantinedMessage(input.id, cleanup, false);
            for (const attachment of keepBody ? input.attachments : []) {
              yield* sql`INSERT INTO attachments ${sql.insert({
                ...attachment,
                message_id: input.id,
                risky: attachment.risky ? 1 : 0,
                rfc822_depth_exceeded: attachment.rfc822_depth_exceeded ? 1 : 0,
              })}`;
            }
            if (delivered) yield* indexMessage(input.id);
            if (attended) yield* openThread(input.id, answerRecipient(input.headers.reply_to, decision.mailbox, input.envelopeTo));
            const cleanupPrefixes = delivered ? [] : yield* readCleanupPrefixes(input.id);
            if (cleanupPrefixes.length > 0) yield* scheduleQuarantineCleanup(storage, cleanup.recheckAt);
            return {
              stored: true, duplicateOf, quota: yield* refreshQuotaState(storageQuota),
              cleanupPrefixes,
            };
          }),
        );
      }),
    );
  }

  /** One page of an attended inbox's messages, and how many wait in all (ADR 0019). */
  listAttended(view: AttendedView, limit: number, cursor?: AttendedCursor) {
    return this.#run(Effect.gen(function* () {
      return { rows: yield* listThreads(view, limit, cursor), ...yield* countWaiting };
    }));
  }

  attendedWaiting() {
    return this.#run(countWaiting);
  }

  readAttended(messageId: string) {
    return this.#run(readThread(messageId));
  }

  /** Reserves a person's answer before it is sent, in one transaction. */
  startAttendedAnswer(request: AnswerRequest): Promise<AnswerStart> {
    return this.#transaction(startAnswer(request, Date.now()));
  }

  finishAttendedAnswer(requestId: string, sent: boolean): Promise<void> {
    return this.#transaction(finishAnswer(requestId, sent, Date.now()));
  }

  /** False when there is no such message. Closing a handled message changes nothing. */
  closeAttended(messageId: string, userId: string): Promise<boolean> {
    return this.#transaction(closeThread(messageId, userId, Date.now()));
  }

  attendedProofRecorded(messageId: string, userId: string): Promise<void> {
    return this.#transaction(markProofRecorded(messageId, userId, Date.now()));
  }

  /** The next message the assistant may read, with this try counted (ADR 0020). */
  takeForAssistant(since: number, now: number): Promise<MailForAssistant | null> {
    return this.#transaction(takeForAssistant(since, now));
  }

  /** The assistant's one write. False when a person got there first, or the message is gone. */
  saveAssistantResult(messageId: string, result: AssistantResult): Promise<boolean> {
    return this.#transaction(saveAssistantResult(messageId, result, Date.now()));
  }

  dueAttendedAlert(now: number): Promise<DueAlert | null> {
    return this.#run(dueAlert(now));
  }

  attendedAlerted(messageIds: ReadonlyArray<string>, now: number): Promise<void> {
    return this.#run(markAlerted(messageIds, now));
  }

  /** A replay of a stub can finish cleanup even after its raw object is gone. */
  replayQuarantineStub(id: string, quota: IngestionLimits["storageQuota"]): Promise<IngestResult | null> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [stub] = yield* sql<{ r2_key: string }>`SELECT r2_key FROM messages WHERE id = ${id} AND body_dropped = 1`;
      if (!stub) return null;
      return yield* sql.withTransaction(Effect.gen(function* () {
        return {
          stored: false, duplicateOf: null, quota: yield* refreshQuotaState(quota),
          cleanupPrefixes: yield* readCleanupPrefixes(id, stub.r2_key),
        };
      }));
    }));
  }

  /**
   * Stores one fetch of a subscription's entries (ADR 0016). On the
   * subscription's first fetch every key is recorded as seen and nothing is
   * delivered. Afterwards the subscription's held items are delivered first,
   * oldest first, then each new entry, while there is room: a new entry
   * whose key is already seen is skipped, and one that finds no room is held
   * back (`#holdFeedItem`).
   *
   * There is room while this call has delivered fewer than `caps.perFetch`
   * items, the subscription fewer than `caps.perDay` today, and the inbox is
   * not over its storage quota (ADR 0005). A held item is kept in the inbox,
   * not shown to agents, and delivered by a later fetch even if the feed no
   * longer lists it; at most `caps.held` wait per subscription, and the
   * oldest beyond that are dropped.
   *
   * Each delivery writes the entry to R2 as JSON under a new message prefix,
   * then, in one transaction, inserts it as a delivered feed item with the
   * next delivery sequence and state `new`, indexes it for search and
   * records its key. A retried fetch therefore stores nothing twice; an
   * entry that lost a race with a concurrent call has its R2 object deleted
   * again.
   */
  async ingestFeedItems(batch: FeedItemBatch, quota: IngestionLimits["storageQuota"]): Promise<FeedIngestResult> {
    const { subscriptionId } = batch;
    const baseline = await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const [done] = yield* sql`SELECT 1 FROM feed_baselines WHERE subscription_id = ${subscriptionId}`;
        if (done) return false;
        const now = Date.now();
        yield* sql`INSERT OR IGNORE INTO feed_seen_items (subscription_id, item_key, seen_at)
          SELECT ${subscriptionId}, value, ${now} FROM json_each(${JSON.stringify(batch.items.map(({ key }) => key))})`;
        yield* sql`INSERT INTO feed_baselines (subscription_id, baselined_at) VALUES (${subscriptionId}, ${now})`;
        return true;
      }));
    }));
    if (baseline) {
      return { baseline, stored: 0, postponed: 0, overCap: 0, held: 0, heldDropped: 0, quota: await this.refreshQuota(quota) };
    }
    return this.#deliverFeedItems(batch, quota);
  }

  /**
   * Delivers a subscription's held items while there is room, as
   * `ingestFeedItems` does before the new entries: for a fetch that brought
   * nothing new (`304`). Does nothing before the subscription's first fetch.
   */
  async releaseHeldFeedItems(
    batch: Omit<FeedItemBatch, "items">, quota: IngestionLimits["storageQuota"],
  ): Promise<FeedIngestResult> {
    const { subscriptionId } = batch;
    const baselined = await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [done] = yield* sql`SELECT 1 FROM feed_baselines WHERE subscription_id = ${subscriptionId}`;
      return done !== undefined;
    }));
    if (!baselined) {
      return { baseline: false, stored: 0, postponed: 0, overCap: 0, held: 0, heldDropped: 0, quota: await this.refreshQuota(quota) };
    }
    return this.#deliverFeedItems({ ...batch, items: [] }, quota);
  }

  /** Records a new feed item's R2 prefix for cleanup before its object is written (`FEED_OBJECT_PENDING_MS`). */
  async #pendFeedObject(r2Key: string, messageId: string): Promise<void> {
    const recheckAt = Date.now() + FEED_OBJECT_PENDING_MS;
    const storage = this.ctx.storage;
    await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO quarantine_cleanup (prefix, ingest_id, recheck_at)
        VALUES (${prefixFromObjectKey(r2Key)}, ${messageId}, ${recheckAt}) ON CONFLICT (prefix) DO NOTHING`;
      yield* scheduleQuarantineCleanup(storage, recheckAt);
    }));
  }

  /**
   * Deletes a feed item's R2 prefix that no row needs, and its cleanup
   * record; on failure the record stays, for the alarm.
   */
  async #discardFeedObject(prefix: string): Promise<void> {
    try {
      await deletePrefix(this.env.MAIL, prefix);
    } catch (error) {
      log("error", "quarantine.cleanup-failed", { prefix, error: loggedError(error) });
      return;
    }
    await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM quarantine_cleanup WHERE prefix = ${prefix}`;
    }));
  }

  async #deliverFeedItems(batch: FeedItemBatch, quota: IngestionLimits["storageQuota"]): Promise<FeedIngestResult> {
    const { subscriptionId, caps } = batch;
    let stored = 0;
    let postponed = 0;
    let overCap = 0;
    let full = false;
    const room = async (): Promise<"ok" | "over_cap" | "over_quota"> => {
      if (full) return "over_quota";
      if (stored >= caps.perFetch || await this.#run(deliveredToday(subscriptionId, Date.now())) >= caps.perDay) return "over_cap";
      if (await this.#run(usageOverQuota(quota))) {
        full = true;
        return "over_quota";
      }
      return "ok";
    };

    // Held items first, oldest first: they were new before anything this fetch lists.
    const waiting = await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql<{ item_key: string; message_id: string; feed_url: string }>`SELECT item_key, message_id, feed_url FROM feed_held_items
        WHERE subscription_id = ${subscriptionId} ORDER BY seq LIMIT ${caps.perFetch}`;
    }));
    for (const held of waiting) {
      if (await room() !== "ok") break;
      const r2Key = feedItemObjectKey(batch.inboxId, held.message_id);
      const object = await this.env.MAIL.get(r2Key);
      if (object === null) {
        // Its object is gone (never expected): nothing left to deliver.
        await this.#run(dropHeldFeedItem(subscriptionId, held.item_key));
        continue;
      }
      const json = await object.text();
      const input = feedItemInput(held.item_key, JSON.parse(json) as FeedItem);
      // Delivered with the URL it was fetched from, as if it had not waited.
      const outcome = await this.#run(insertFeedItem({ ...batch, feedUrl: held.feed_url }, input, quota, {
        id: held.message_id, r2Key, rawSize: new TextEncoder().encode(json).byteLength, held: true,
      }));
      if (outcome === "stored") stored++;
      else if (outcome !== "gone") break;
    }

    for (const input of batch.items) {
      if (await this.#run(feedItemSeen(subscriptionId, input.key))) continue;
      const id = uuidv7();
      const r2Key = feedItemObjectKey(batch.inboxId, id);
      const json = JSON.stringify(input.item);
      await this.#pendFeedObject(r2Key, id);
      await this.env.MAIL.put(r2Key, json, { httpMetadata: { contentType: "application/json" } });
      let reason = await room();
      if (reason === "ok") {
        const outcome = await this.#run(insertFeedItem(batch, input, quota, {
          id, r2Key, rawSize: new TextEncoder().encode(json).byteLength, held: false,
        }));
        if (outcome === "stored") {
          stored++;
          continue;
        }
        if (outcome === "over_quota") full = true;
        reason = outcome === "gone" ? reason : outcome;
        if (outcome === "gone") {
          await this.#discardFeedObject(messagePrefix(batch.inboxId, id));
          continue;
        }
      }
      if (await this.#run(holdFeedItem(subscriptionId, input.key, { messageId: id, r2Key, feedUrl: batch.feedUrl }))) {
        if (reason === "over_quota") postponed++;
        else overCap++;
      } else {
        await this.#discardFeedObject(messagePrefix(batch.inboxId, id));
      }
    }

    const recheckAt = Date.now() + QUARANTINE_CLEANUP_RETRY_MS;
    const { left, dropped } = await this.#run(trimHeldFeedItems(batch.inboxId, subscriptionId, caps.held, recheckAt));
    if (dropped.length > 0) await this.#run(scheduleQuarantineCleanup(this.ctx.storage, recheckAt));
    for (const messageId of dropped) await this.#discardFeedObject(messagePrefix(batch.inboxId, messageId));
    return {
      baseline: false, stored, postponed, overCap, held: left, heldDropped: dropped.length, quota: await this.refreshQuota(quota),
    };
  }

  /**
   * Forgets removed subscriptions (ADR 0010): their held items (rows and R2
   * objects) and seen keys, at most `limit` of each per call, then the
   * first-fetch record and daily delivery count of each subscription with
   * none left. Called once the control plane drops their tombstones, a
   * day after removal; no fetch can come by then, as the consumer reads the
   * subscription in D1 first. Feed items they delivered stay until retention
   * or erasure. Idempotent; returns the subscriptions fully forgotten, so the
   * rest wait for the next run.
   */
  async forgetFeedSubscriptions(inboxId: string, subscriptionIds: ReadonlyArray<string>, limit: number): Promise<ReadonlyArray<string>> {
    const ids = JSON.stringify(subscriptionIds);
    const held = await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql<{ seq: number; message_id: string }>`SELECT seq, message_id FROM feed_held_items
        WHERE subscription_id IN (SELECT value FROM json_each(${ids})) LIMIT ${limit}`;
    }));
    // Objects first: a row whose object delete failed is found again by the next run.
    for (const { message_id } of held) await deletePrefix(this.env.MAIL, messagePrefix(inboxId, message_id));
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        yield* sql`DELETE FROM feed_held_items WHERE seq IN (SELECT value FROM json_each(${JSON.stringify(held.map(({ seq }) => seq))}))`;
        yield* sql`DELETE FROM feed_seen_items WHERE (subscription_id, item_key) IN (
          SELECT subscription_id, item_key FROM feed_seen_items
          WHERE subscription_id IN (SELECT value FROM json_each(${ids})) LIMIT ${limit})`;
        const left = yield* sql<{ id: string }>`SELECT subscription_id AS id FROM feed_seen_items
          WHERE subscription_id IN (SELECT value FROM json_each(${ids}))
          UNION SELECT subscription_id AS id FROM feed_held_items WHERE subscription_id IN (SELECT value FROM json_each(${ids}))`;
        const kept = new Set(left.map(({ id }) => id));
        const done = subscriptionIds.filter((id) => !kept.has(id));
        const forgotten = JSON.stringify(done);
        yield* sql`DELETE FROM feed_baselines WHERE subscription_id IN (SELECT value FROM json_each(${forgotten}))`;
        yield* sql`DELETE FROM feed_daily_deliveries WHERE subscription_id IN (SELECT value FROM json_each(${forgotten}))`;
        return done;
      }));
    }));
  }

  /** Queue cleanup is immediate. The alarm also covers exhausted retries and late attachment writes. */
  async alarm(): Promise<void> {
    this.#assertEu();
    const storage = this.ctx.storage;
    // A deleting inbox's R2 prefix is purged by the deletion; nothing to clean up.
    if (this.#state() !== "provisioned") return;
    // Keep an alarm scheduled even if R2 stays unavailable beyond the platform's automatic retries.
    await storage.setAlarm(Date.now() + QUARANTINE_CLEANUP_RETRY_MS);
    const batch = await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql<{ prefix: string }>`SELECT prefix FROM quarantine_cleanup
        WHERE recheck_at <= ${Date.now()} ORDER BY recheck_at, prefix LIMIT ${QUARANTINE_CLEANUP_BATCH_SIZE}`;
    }));
    const deleted: string[] = [];
    const failed: string[] = [];
    for (const { prefix } of batch) {
      try {
        await deletePrefix(this.env.MAIL, prefix);
        deleted.push(prefix);
      } catch (error) {
        // Push only this prefix back, so one failing prefix cannot block the rest.
        log("error", "quarantine.cleanup-failed", { prefix, error: loggedError(error) });
        failed.push(prefix);
      }
    }
    await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(Effect.gen(function* () {
        if (deleted.length > 0) {
          yield* sql`DELETE FROM quarantine_cleanup WHERE prefix IN (SELECT value FROM json_each(${JSON.stringify(deleted)}))`;
        }
        if (failed.length > 0) {
          yield* sql`UPDATE quarantine_cleanup SET recheck_at = ${Date.now() + QUARANTINE_CLEANUP_RETRY_MS}
            WHERE prefix IN (SELECT value FROM json_each(${JSON.stringify(failed)}))`;
        }
        const [next] = yield* sql<{ recheck_at: number }>`SELECT recheck_at FROM quarantine_cleanup ORDER BY recheck_at LIMIT 1`;
        if (!next) {
          yield* Effect.promise(() => storage.deleteAlarm());
          return;
        }
        yield* Effect.promise(() => storage.setAlarm(Math.max(Date.now() + QUARANTINE_CLEANUP_NEXT_BATCH_MS, next.recheck_at)));
      }));
    }));
  }

  missingMessages(ids: string[]): Promise<string[]> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const missing: string[] = [];
      // Bound the size of each SQLite parameter even for a large inbox.
      const batchSize = 1000;
      for (let offset = 0; offset < ids.length; offset += batchSize) {
        const batch = JSON.stringify(ids.slice(offset, offset + batchSize));
        const rows = yield* sql<{ id: string }>`
          SELECT candidate.value AS id FROM json_each(${batch}) AS candidate
          WHERE NOT EXISTS (SELECT 1 FROM messages WHERE id = candidate.value)
            -- Deleted, its R2 content waiting for the cleanup alarm: not missing.
            AND NOT EXISTS (SELECT 1 FROM quarantine_cleanup WHERE substr(prefix, -length(candidate.value) - 1) = candidate.value || '/')
            -- A held feed item: its R2 object waits for delivery.
            AND NOT EXISTS (SELECT 1 FROM feed_held_items WHERE message_id = candidate.value)`;
        for (const { id } of rows) missing.push(id);
      }
      return missing;
    }));
  }

  getMessage(id: string): Promise<MessageRecord | null> {
    return this.#run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<Omit<MessageRecord, "auth_record" | "release" | "body_dropped" | "text_truncated" | "headers_truncated" | "attachments"> & {
          auth_record: string;
          headers_truncated: string;
          release_policy_change_id: number | null;
          text_truncated: 0 | 1;
          body_dropped: 0 | 1;
        }>`
          SELECT id, r2_key, envelope_from, envelope_to,
                 from_header, to_header, cc_header, reply_to, subject, date_header, message_id, in_reply_to,
                 references_header, auto_submitted, list_id, content_type,
                 raw_size, received_at, delivery_sequence, delivered_at, duplicate_of, state, quarantine_reason,
                 author_mailbox, authentication_verdict, auth_record, body_text, text_source, text_truncated, unparsed_code,
                 headers_truncated, release_policy_change_id, body_dropped
          FROM messages WHERE id = ${id}`;
        if (!rows[0]) return null;
        const { auth_record, release_policy_change_id, body_dropped, text_truncated, headers_truncated, ...message } = rows[0];
        const attachments = yield* readAttachments(id);
        let release: MessageRecord["release"] = null;
        if (release_policy_change_id !== null) {
          const [policyChange] = yield* sql<Omit<PolicyChangeRecord, "change"> & { change: string }>`
            SELECT id, organization_id, actor_user_id, request_id, changed_at, change FROM sender_policy_changes
            WHERE id = ${release_policy_change_id}`;
          release = {
            released_at: message.delivered_at!,
            policy_change: { ...policyChange!, change: JSON.parse(policyChange!.change) as PolicyChange },
          };
        }
        return {
          ...message,
          auth_record: JSON.parse(auth_record) as AuthRecord,
          body_dropped: body_dropped === 1,
          text_truncated: text_truncated === 1,
          headers_truncated: JSON.parse(headers_truncated) as string[],
          attachments,
          release,
        };
      }),
    );
  }

  /**
   * One delivered message for an agent, and its read accounting, in one
   * transaction: the composite call of a message read (one DO request per
   * agent read). Null for an unknown or quarantined message, without
   * accounting. A deleting or unprovisioned inbox throws its refusal.
   */
  readMessage(id: string, reader: AgentReader): Promise<DeliveredMessage | null> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const [row] = yield* sql<Omit<DeliveredMessage, "auth_record" | "text_truncated" | "headers_truncated" | "attachments" | "labels" | "feed" | "feed_enclosures"> & FeedColumns & {
          feed_enclosures: string | null;
          auth_record: string;
          text_truncated: 0 | 1;
          headers_truncated: string;
        }>`
          SELECT id, envelope_from, envelope_to,
                 from_header, to_header, cc_header, reply_to, subject, date_header, message_id, in_reply_to,
                 references_header, auto_submitted, list_id, content_type,
                 raw_size, delivery_sequence, delivered_at, ${sql.literal(visibleDuplicateOf("m."))}, author_mailbox, authentication_verdict,
                 auth_record, body_text, text_source, text_truncated, unparsed_code, headers_truncated, agent_state, version,
                 source, feed_subscription_id, feed_url, feed_item_url, feed_author, feed_enclosures
          FROM messages m WHERE id = ${id} AND ${sql.literal(VISIBLE)}`;
        if (!row) return null;
        const { feed_subscription_id, feed_url, feed_item_url, ...fields } = row;
        const attachments = (yield* readAttachments(id)).map(({ r2_key: _key, ...attachment }) => attachment);
        const labels = yield* readLabels(id);
        const now = Date.now();
        yield* countRead(reader, now);
        yield* recordAccess(id, reader.principalId, "body", now);
        return {
          ...fields,
          feed: feedProvenance({ feed_subscription_id, feed_url, feed_item_url }),
          feed_enclosures: row.feed_enclosures === null ? [] : JSON.parse(row.feed_enclosures) as FeedEnclosure[],
          auth_record: JSON.parse(row.auth_record) as AuthRecord,
          text_truncated: row.text_truncated === 1,
          headers_truncated: JSON.parse(row.headers_truncated) as string[],
          labels,
          attachments,
        };
      }));
    }));
  }

  /**
   * One page of delivered mail matching `query`, newest delivery first, and
   * its read accounting, in one transaction. Keyset on the delivery
   * sequence, with the `limit + 1` probe: new mail never shifts later pages.
   */
  listMessages(query: ListQuery, reader: AgentReader): Promise<ListPage> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const conditions = [sql.literal(VISIBLE_M)];
        if (query.beforeSequence !== undefined) conditions.push(sql`m.delivery_sequence < ${query.beforeSequence}`);
        if (query.agentState !== undefined) conditions.push(sql`m.agent_state = ${query.agentState}`);
        if (query.authorMailbox !== undefined) conditions.push(sql`m.author_mailbox = ${query.authorMailbox}`);
        if (query.authorDomain !== undefined) conditions.push(sql`m.author_domain = ${query.authorDomain}`);
        if (query.messageId !== undefined) conditions.push(sql`m.message_id_shown = ${query.messageId}`);
        if (query.deliveredAfter !== undefined) conditions.push(sql`m.delivered_at > ${query.deliveredAfter}`);
        if (query.deliveredBefore !== undefined) conditions.push(sql`m.delivered_at < ${query.deliveredBefore}`);
        if (query.hasAttachments !== undefined) {
          const exists = sql`EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)`;
          conditions.push(query.hasAttachments ? exists : sql`NOT ${exists}`);
        }
        if (query.label !== undefined) {
          conditions.push(sql`m.id IN (SELECT l.message_id FROM message_labels l WHERE l.label = ${query.label})`);
        }
        if (query.source !== undefined) conditions.push(sql`m.source = ${query.source}`);
        const changes = query.changedSince !== undefined;
        if (changes) conditions.push(sql`m.version > 0`, sql`m.version > ${query.changedSince}`);
        const rows = query.matchesNothing === true
          ? []
          : changes
          ? yield* selectSummaries(conditions, "ASC", query.limit + 1, "version")
          : yield* selectSummaries(conditions, "DESC", query.limit + 1);
        yield* countRead(reader, Date.now());
        const page = rows.slice(0, query.limit);
        const last = page[page.length - 1];
        return {
          messages: page,
          next: rows.length > query.limit ? (changes ? last!.version : last!.delivery_sequence) : null,
        };
      }));
    }));
  }

  /**
   * One page of the delivery feed: retained deliveries after the agent's
   * position (of one `source`, when the query names one), oldest first,
   * with their current agent state, the inbox's head and retention floor,
   * and its read accounting, in one transaction.
   * A sequence is taken in the transaction that makes mail visible, so no
   * delivery with a lower one can commit after this read.
   */
  readFeed(query: FeedQuery, reader: AgentReader): Promise<FeedPage> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const conditions = [sql.literal(VISIBLE_M), sql`m.delivery_sequence > ${query.afterSequence}`];
        if (query.source !== undefined) conditions.push(sql`m.source = ${query.source}`);
        const rows = yield* selectSummaries(conditions, "ASC", query.limit + 1);
        const counter = yield* readDeliveryCounter;
        yield* countRead(reader, Date.now());
        return {
          messages: rows.slice(0, query.limit),
          hasMore: rows.length > query.limit,
          head: counter.last_value,
          retentionFloor: counter.retention_floor,
        };
      }));
    }));
  }

  /** The inbox's current feed position (its highest delivery sequence), counted as one read by `reader`. */
  feedHead(reader: AgentReader): Promise<number> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const counter = yield* readDeliveryCounter;
        yield* countRead(reader, Date.now());
        return counter.last_value;
      }));
    }));
  }

  /**
   * One attachment's metadata (no storage key) of a delivered message, and
   * the read counted in the same transaction; metadata is not an attachment
   * access. Null when the message is unknown or quarantined or has no
   * attachment at `index`, without accounting.
   */
  readAttachmentInfo(messageId: string, index: number, reader: AgentReader): Promise<Omit<AttachmentRecord, "r2_key"> | null> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const attachment = yield* deliveredAttachment(messageId, index);
        if (attachment === null) return null;
        yield* countRead(reader, Date.now());
        const { r2_key: _key, ...info } = attachment;
        return info;
      }));
    }));
  }

  /**
   * One attachment of a delivered message, with its storage key, for an
   * agent's download, and the bytes `range` selects of it. A download that
   * will be served is counted and recorded as the reader's attachment access
   * once R2 is confirmed to still hold its bytes, in a second transaction
   * that checks the message again (no R2 call inside a transaction). Null
   * when the message is unknown or quarantined, has no attachment at
   * `index`, or its bytes are gone, without accounting.
   */
  async openAttachment(messageId: string, index: number, range: RangeRequest, reader: AgentReader): Promise<OpenedAttachment | null> {
    const opened = await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const attachment = yield* deliveredAttachment(messageId, index);
        if (attachment === null) return null;
        const served: OpenedAttachment["range"] = range.kind === "full"
          ? null
          : range.kind === "single"
          ? resolveRange(range.range, attachment.size) ?? "unsatisfiable"
          : "unsatisfiable";
        return { attachment, range: served };
      }));
    }));
    if (opened === null || opened.range === "unsatisfiable") return opened;
    if ((await this.env.MAIL.head(opened.attachment.r2_key)) === null) return null;
    const counted = await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        if ((yield* deliveredAttachment(messageId, index)) === null) return false;
        const now = Date.now();
        yield* countRead(reader, now);
        yield* recordAccess(messageId, reader.principalId, "attachment", now);
        return true;
      }));
    }));
    return counted ? opened : null;
  }

  /**
   * Sets a delivered message's shared agent state: one act through the
   * pipeline in `inbox-acts.ts` (idempotency, precondition, budget, audit),
   * in one transaction.
   */
  setState(request: ActRequest, state: AgentState): Promise<ActOutcome<MessageStateBody>> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(runAct(request, setStateMutation(request.messageId, state)));
    }));
  }

  /** Adds and removes a delivered message's agent labels: one act through the pipeline, in one transaction. */
  editLabels(request: ActRequest, edit: LabelEdit): Promise<ActOutcome<MessageLabelsBody, LabelLimitRefusal>> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(runAct(request, labelsMutation(request.messageId, edit, request)));
    }));
  }

  /**
   * Appends a decision to a delivered message, with its state and label
   * edits: one act through the pipeline, in one transaction.
   */
  recordDecision(request: ActRequest, input: DecisionInput): Promise<ActOutcome<DecisionBody, DecisionRefusal>> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(runAct(request, decisionMutation(request.messageId, input, request)));
    }));
  }

  /**
   * Agent deletion (ADR 0018): marks a finished message pending deletion, one
   * act through the pipeline, in one transaction. Logs the deletion once it
   * is committed; a replay or a repeated deletion logs nothing.
   */
  async deleteMessage(request: ActRequest, inboxId: string): Promise<ActOutcome<DeletedMessageBody, InvalidStateRefusal>> {
    const outcome = await this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(runAct(request, deleteMessageMutation(request.messageId, request)));
    }));
    if (outcome.ok && outcome.applied) {
      log("info", "agent_message_deleted", { inboxId, messageId: request.messageId, principalId: request.principalId, keyId: request.keyId });
    }
    return outcome;
  }

  /**
   * One page of a delivered message's decisions after `afterVersion`, oldest
   * first, and its read accounting, in one transaction. Null for an unknown
   * or quarantined message, without accounting.
   */
  listDecisions(messageId: string, page: DecisionPageQuery, reader: AgentReader): Promise<DecisionPage | null> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const [visible] = yield* sql`SELECT 1 FROM messages WHERE id = ${messageId} AND ${sql.literal(VISIBLE)}`;
        if (visible === undefined) return null;
        const rows = yield* readDecisions(messageId, page.afterVersion, page.limit + 1);
        yield* countRead(reader, Date.now());
        const decisions = rows.slice(0, page.limit);
        return { decisions, next: rows.length > page.limit ? decisions[decisions.length - 1]!.version : null };
      }));
    }));
  }

  listQuarantine(limit: number, cursor?: QuarantineCursor) {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const before = cursor ? sql`AND (received_at, id) < (${cursor.receivedAt}, ${cursor.id})` : sql``;
        const rows = yield* sql<Omit<QuarantineMetadata, "body_dropped"> & { id: string; body_dropped: 0 | 1 }>`
          SELECT id, author_mailbox, authentication_verdict, quarantine_reason, raw_size, received_at, body_dropped
          FROM messages WHERE state = 'quarantined' ${before}
          ORDER BY received_at DESC, id DESC LIMIT ${limit + 1}`;
        const last = rows.length > limit ? rows[limit - 1] : undefined;
        return {
          messages: rows.slice(0, limit).map(({ id: _id, body_dropped, ...metadata }): QuarantineMetadata =>
            ({ ...metadata, body_dropped: body_dropped === 1 })),
          nextCursor: last ? { receivedAt: last.received_at, id: last.id } : null,
          usage: yield* readQuarantineUsage,
        };
      }));
    }));
  }

  /** The act audit, newest first, for Banquinha (`inbox-audit.ts`). */
  listActivity(query: ActivityQuery) {
    return this.#run(readActivity(query));
  }

  /** Read counts and applied acts per UTC day and principal, for Banquinha (`inbox-audit.ts`). */
  usage(range: UsageRange) {
    return this.#run(readUsage(range));
  }

  /** One sender's messages, metadata only, for an access request (`inbox-erasure.ts`). */
  findMessages(sender: string, limit: number, cursor?: FoundMessageCursor): Promise<FoundMessagesPage> {
    return this.#run(findBySender(sender, limit, cursor));
  }

  /**
   * Erases at most `batch` messages (ADR 0010) in one transaction: captures
   * their readers, clears label names in their act-audit rows, then deletes
   * them through `deleteMessages`; the cleanup alarm deletes their R2 content.
   * By sender, the same transaction also erases that address from the
   * allowlist history (`redactPolicyHistory`), on every call, even when the
   * sender has no messages left; the current allowlist entry stays.
   *
   * The erased ids, their readers and the erased history entries are also
   * kept here until `erasuresRecorded` confirms the ledger holds them, and
   * `unrecorded`, `readers` and `unrecordedPolicyEntries` return everything
   * so kept: a repeated by-sender call resolves to no ids and no entries, and
   * the access records are gone, so without this a failed ledger write would
   * lose them for good.
   */
  eraseMessages(target: ErasureTarget, batch: number, quota: IngestionLimits["storageQuota"]): Promise<ErasureResult> {
    const storage = this.ctx.storage;
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const recheckAt = Date.now();
        const { ids, skipped, more } = yield* erasableMessages(target, batch);
        const { erased, readers: newReaders } = yield* eraseByIds(storage, ids, recheckAt);
        const policyEntries = "sender" in target ? yield* redactPolicyHistory(target.sender) : [];
        const unrecorded = [...storage.kv.get<ReadonlyArray<string>>(UNRECORDED_ERASURES_KEY) ?? [], ...ids];
        const readers = [...storage.kv.get<ReadonlyArray<MessageReader>>(UNRECORDED_READERS_KEY) ?? [], ...newReaders];
        const unrecordedPolicyEntries = [
          ...storage.kv.get<ReadonlyArray<PolicyEntryRef>>(UNRECORDED_POLICY_ENTRIES_KEY) ?? [], ...policyEntries,
        ];
        if (ids.length > 0) storage.kv.put(UNRECORDED_ERASURES_KEY, unrecorded);
        if (newReaders.length > 0) storage.kv.put(UNRECORDED_READERS_KEY, readers);
        if (policyEntries.length > 0) storage.kv.put(UNRECORDED_POLICY_ENTRIES_KEY, unrecordedPolicyEntries);
        return {
          erased, skipped, more, readers, unrecorded,
          allowlistEntriesErased: policyEntries.length, unrecordedPolicyEntries,
          quota: yield* refreshQuotaState(quota),
        };
      }));
    }));
  }

  /**
   * Restores messages pending deletion (ADR 0018) in one transaction. The
   * maintenance call's erasure runs in its own transaction in this object, so
   * the two never interleave: a message is either restored before the
   * erasure selects it, or erased first and skipped here.
   */
  restoreMessages(messageIds: ReadonlyArray<string>): Promise<{ readonly restored: ReadonlyArray<string>; readonly skipped: number }> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(restorePending(messageIds));
    }));
  }

  /** The erasure ledger now holds these ids and allowlist-history entries. */
  async erasuresRecorded(ids: ReadonlyArray<string>, policyEntries: ReadonlyArray<PolicyEntryRef> = []): Promise<void> {
    await this.#provisionedAndMigrated();
    const kv = this.ctx.storage.kv;
    /** Keeps only the values under `key` that `keep` accepts; no key once none is left. */
    const keepUnrecorded = <T>(key: string, keep: (value: T) => boolean) => {
      const left = (kv.get<ReadonlyArray<T>>(key) ?? []).filter(keep);
      if (left.length > 0) kv.put(key, left);
      else kv.delete(key);
    };
    const recorded = new Set(ids);
    const pairKey = ([changeId, position]: PolicyEntryRef) => `${changeId}:${position}`;
    const recordedEntries = new Set(policyEntries.map(pairKey));
    keepUnrecorded<string>(UNRECORDED_ERASURES_KEY, (id) => !recorded.has(id));
    keepUnrecorded<MessageReader>(UNRECORDED_READERS_KEY, ({ messageId }) => !recorded.has(messageId));
    keepUnrecorded<PolicyEntryRef>(UNRECORDED_POLICY_ENTRIES_KEY, (ref) => !recordedEntries.has(pairKey(ref)));
    keepUnrecorded<UnrecordedAgentDeletion>(UNRECORDED_AGENT_DELETIONS_KEY, ({ messageId }) => !recorded.has(messageId));
  }

  /**
   * Re-applies the erasure ledger's `allowlist` entries after a restore of
   * this object (ADR 0010, docs/runbooks/point-in-time-restore.md): each
   * `[changeId, position]` entry of the allowlist history becomes `<erased>`
   * again. Called only by the reviewed change a restore needs; Banquinha has
   * no method for it. Idempotent; returns how many entries it erased.
   */
  redactPolicyEntries(refs: ReadonlyArray<PolicyEntryRef>): Promise<number> {
    for (const ref of refs) {
      if (!Array.isArray(ref) || ref.length !== 2 || !ref.every((n) => Number.isSafeInteger(n) && n >= 0)) {
        throw new TypeError("each entry is a [changeId, position] pair of non-negative integers");
      }
    }
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(redactPolicyEntries(refs));
    }));
  }

  /**
   * Counts and bytes from the usage counters, the stored over-quota flag and
   * the newest delivery time: no attacker-written text (ADR 0007).
   */
  status(): Promise<InboxUsageStatus> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const [delivered] = yield* sql<{ bytes: number; messages: number; over_quota: 0 | 1 }>`
          SELECT bytes, messages, over_quota FROM delivered_usage WHERE id = 1`;
        const quarantine = yield* readQuarantineUsage;
        const [last] = yield* sql<{ delivered_at: number }>`
          SELECT delivered_at FROM messages WHERE state = 'delivered' ORDER BY delivery_sequence DESC LIMIT 1`;
        // Never a message pending deletion: only `processed` and `ignored` ones can be deleted, and no act reaches them after.
        const [needsHuman] = yield* sql<{ count: number }>`
          SELECT count(*) AS count FROM messages WHERE state = 'delivered' AND agent_state = 'needs_human'`;
        return {
          delivered: { messages: delivered!.messages, bytes: delivered!.bytes },
          quarantine: { messages: quarantine.messages, bytes: quarantine.bytes },
          overQuota: delivered!.over_quota === 1,
          lastDeliveredAt: last?.delivered_at ?? null,
          needsHuman: needsHuman!.count,
        };
      }));
    }));
  }

  list(): Promise<ReadonlyArray<MessageSummary>> {
    return this.#run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<MessageSummary>`
          SELECT id, subject, from_header, envelope_to, received_at, ${sql.literal(visibleDuplicateOf("m."))}
          FROM messages m WHERE ${sql.literal(VISIBLE)} ORDER BY delivery_sequence DESC LIMIT 50`;
      }),
    );
  }

  /**
   * One page of delivered mail matching an FTS5 expression built by
   * `search-query.ts` (never the caller's text), and its read accounting, in
   * one transaction. `newest`: keyset on the FTS rowid (the delivery
   * sequence), `limit + 1` probe. `relevance`: the first page ranks the best
   * `RELEVANCE_WINDOW` matches by bm25 once; when more than a page matched,
   * it stores that order (`search_snapshots`) and later pages read it by
   * offset, so neither new mail nor moved scores repeat or skip a match. Mail
   * removed since leaves its place empty. Null when the stored ranking has
   * expired (not counted). No totals: counting costs a row per match.
   */
  searchMessages(query: SearchQuery, reader: AgentReader): Promise<SearchPage | null> {
    return this.#run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(Effect.gen(function* () {
        const join = sql`messages_fts JOIN messages m ON m.delivery_sequence = messages_fts.rowid`;
        const match = sql`messages_fts MATCH ${query.match} AND ${sql.literal(VISIBLE_M)}`;
        const now = Date.now();
        let page: SearchPage;
        if (query.sort === "newest") {
          const before = query.beforeSequence === undefined ? sql`` : sql`AND messages_fts.rowid < ${query.beforeSequence}`;
          const rows = yield* sql<SummaryRow>`
            SELECT ${summaryColumns(sql)} FROM ${join} WHERE ${match} ${before}
            ORDER BY messages_fts.rowid DESC LIMIT ${query.limit + 1}`;
          const messages = rows.slice(0, query.limit).map(toDeliveredSummary);
          page = {
            messages,
            next: rows.length > query.limit ? { sequence: messages[messages.length - 1]!.delivery_sequence } : null,
          };
        } else {
          let ranking: ReadonlyArray<number>;
          let snapshot = query.snapshot;
          if (snapshot === undefined) {
            const ranked = yield* sql<{ sequence: number }>`
              SELECT messages_fts.rowid AS sequence FROM ${join} WHERE ${match}
              ORDER BY messages_fts.rank, messages_fts.rowid DESC LIMIT ${RELEVANCE_WINDOW}`;
            ranking = ranked.map(({ sequence }) => sequence);
            if (ranking.length > query.limit) {
              yield* sql`DELETE FROM search_snapshots WHERE id IN (
                SELECT id FROM search_snapshots WHERE expires_at <= ${now} ORDER BY expires_at LIMIT ${SNAPSHOT_SWEEP_BATCH})`;
              snapshot = crypto.randomUUID();
              yield* sql`INSERT INTO search_snapshots (id, expires_at, sequences)
                VALUES (${snapshot}, ${now + RELEVANCE_SNAPSHOT_SECONDS * 1000}, ${JSON.stringify(ranking)})`;
            }
          } else {
            const [stored] = yield* sql<{ sequences: string }>`
              SELECT sequences FROM search_snapshots WHERE id = ${snapshot} AND expires_at > ${now}`;
            if (stored === undefined) return null;
            ranking = JSON.parse(stored.sequences) as number[];
          }
          const offset = query.offset ?? 0;
          const wanted = ranking.slice(offset, offset + query.limit);
          const rows = wanted.length === 0 ? [] : yield* selectSummaries(
            [sql.literal(VISIBLE_M), sql`m.delivery_sequence IN (SELECT value FROM json_each(${JSON.stringify(wanted)}))`],
            "ASC", wanted.length);
          const bySequence = new Map(rows.map((row) => [row.delivery_sequence, row]));
          const end = offset + wanted.length;
          page = {
            messages: wanted.flatMap((sequence) => bySequence.get(sequence) ?? []),
            next: snapshot !== undefined && end < ranking.length ? { sequence: 0, offset: end, snapshot } : null,
          };
        }
        yield* countRead(reader, now);
        return page;
      }));
    }));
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
