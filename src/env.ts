import type { Models } from "./attended-assistant.ts";
import type { InboxDeletionParams } from "./inbox-deletion.ts";
import type { InboxDO } from "./inbox-do.ts";

export interface IngestMessage {
  readonly inboxId: string;
  readonly localPart: string;
  readonly r2Key: string;
  readonly envelopeFrom: string;
  readonly envelopeTo: string;
  readonly rawSize: number;
  readonly receivedAt: number;
}

export interface IngestionLimits {
  readonly sizeCapBytes: number;
  readonly rateLimit: { readonly requests: number; readonly periodSeconds: 10 | 60 };
  readonly storageQuota: { readonly bytes: number; readonly messages: number };
  readonly quarantineBudget: { readonly bytes: number; readonly messages: number };
  readonly quarantineExpirySeconds: number;
}

/** Retention (ADR 0010). */
export interface RetentionLimits {
  /** An inbox's mail retention period: the default and the bounds `createInbox` and `updateInbox` accept. */
  readonly mailRetentionDays: { readonly default: number; readonly min: number; readonly max: number };
  /** At most this many messages deleted per inbox per scheduled run, oldest first. */
  readonly messagesPerRun: number;
  /** The bucket-wide R2 lifecycle rule deletes any object this long after upload. */
  readonly storageBackstopDays: number;
  /** Erasure-ledger entries are kept this long: past the platform's 30-day recovery window. */
  readonly erasureLedgerDays: number;
  /**
   * A message an agent deleted stays pending deletion this long, restorable,
   * then the maintenance call erases it (ADR 0018), `messagesPerRun` at most.
   */
  readonly pendingDeletionHours: number;
  /** A deleted inbox still unpurged this long after its delete logs `inbox.deletion-overdue` on every scheduled run. */
  readonly purgeOverdueHours: number;
  /** Service-wide periods, in days (ADR 0010); each is enforced by the scheduled run. */
  readonly servicePeriodsDays: ServicePeriodsDays;
  /** At most this many rows pruned or anonymised per table (per inbox, for an inbox's tables) per scheduled run. */
  readonly rowsPerRun: number;
  /** At most this many orphaned raw messages deleted per scheduled run. */
  readonly orphansPerRun: number;
}

/** The service-wide retention periods (ADR 0010), in whole days. */
export interface ServicePeriodsDays {
  /** An inbox's act audit, from each act. */
  readonly actAudit: number;
  /** An inbox's read counters, from their UTC day. */
  readonly readCounters: number;
  /** The acting user's id in an inbox's sender-policy changes, from the change; the change itself stays. */
  readonly policyChangeActingUser: number;
  /** The control audit, from each call. */
  readonly controlAudit: number;
  /** Dead letters, from their arrival in the dead-letter queue. */
  readonly deadLetters: number;
  /** A deleted principal's or a revoked or expired credential's name, description and hash, from deletion or end. */
  readonly endedPrincipalsAndCredentials: number;
  /** Raw mail the reconciliation sweep gave up on at its re-enqueue cap, from arrival. */
  readonly orphanedRawMail: number;
  /** A removed feed subscription's row, kept only to answer a late retry of its add, from the removal. */
  readonly removedFeedSubscriptions: number;
}

/** Inboxes, agent principals and credentials (ADR 0004, ADR 0006). */
export interface IdentityLimits {
  /** Inboxes not deleted, per organization. */
  readonly inboxesPerOrganization: number;
  /** Inbox creates per organization in any 24 hours, deleted inboxes included (ADR 0005: tombstones). */
  readonly inboxCreatesPerDay: number;
  /** Principals not deleted, per organization. */
  readonly principalsPerOrganization: number;
  /** Principal creates per organization in any 24 hours, deleted principals included. */
  readonly principalCreatesPerDay: number;
  /** Unexpired, unrevoked credentials per principal. */
  readonly liveCredentialsPerPrincipal: number;
  readonly credentialLifetimeDays: { readonly default: number; readonly max: number };
  readonly rotationOverlapSeconds: { readonly default: number; readonly max: number };
  /** `credentials.last_used_at` is written at most this often per credential (ADR 0006). */
  readonly lastUsedWriteIntervalSeconds: number;
}

/** Feed subscriptions (ADR 0016). */
export interface FeedLimits {
  /** Subscriptions per inbox. */
  readonly subscriptionsPerInbox: number;
  /** A feed URL's length, as given and once normalised. */
  readonly urlMaxLength: number;
  /** At most this many due subscriptions sent to the `feed-fetch` queue per scheduled run. */
  readonly subscriptionsPerRun: number;
  /** A subscription is due again this long after it was sent for fetching, and after a fetch unless its feed's `ttl` asks for longer. */
  readonly defaultIntervalMinutes: number;
  /** Never fetched more often than this. */
  readonly minIntervalMinutes: number;
  /** A feed's `ttl` counts up to this long. */
  readonly maxTtlHours: number;
  /** Exponential backoff after failures, and a `Retry-After`, wait at most this long. */
  readonly maxBackoffHours: number;
  /** `failing` from this many failed fetches in a row. */
  readonly failingAfterFailures: number;
  /** `disabled` (no longer fetched) once its failures in a row span this long. */
  readonly disabledAfterHours: number;
  /** One fetch, every redirect hop and the body included, at most this long. */
  readonly fetchTimeoutMs: number;
  /** At most this many new feed items delivered per fetch; the rest wait for a later fetch. */
  readonly itemsPerFetch: number;
  /** At most this many feed items delivered per subscription per UTC day. */
  readonly itemsPerSubscriptionPerDay: number;
  /** Items held back by a cap or a full inbox wait for a later fetch; at most this many per subscription, the oldest dropped. */
  readonly heldItemsPerSubscription: number;
  /** A feed body is read as a stream and abandoned past this many bytes. */
  readonly maxBodyBytes: number;
  /** A feed with more entries than this is refused before parsing (spike 0009). */
  readonly maxEntries: number;
  /** Redirects followed per fetch; one more is refused. */
  readonly maxRedirects: number;
}

/** One `feed-fetch` queue message: fetch this subscription's feed now (ADR 0016). */
export interface FeedFetchMessage {
  readonly subscriptionId: string;
  readonly inboxId: string;
}

/** Agent acts (spec #36): one service-wide default for every inbox. */
export interface AgentActionLimits {
  /** Exact budget of applied acts per principal per inbox per UTC day; replays, no-ops and failures spend none. */
  readonly dailyActsPerPrincipal: number;
  /** How long a successful act's idempotency key replays it. */
  readonly idempotencyRetentionSeconds: number;
}

export interface Env {
  readonly CONTROL: D1Database;
  readonly MAIL: R2Bucket;
  readonly INGEST: Queue<IngestMessage>;
  /** One message per due feed subscription (ADR 0016). */
  readonly FEED_FETCH: Queue<FeedFetchMessage>;
  /** People's answers and the alerts of attended inboxes (ADR 0019); sends only from the stage's `attendedAddresses`. */
  readonly STAFF_EMAIL: SendEmail;
  /** Workers AI, for the assistant of attended inboxes only (ADR 0020). */
  readonly AI: Models;
  /** The stage's `assistedAddresses`: the only inboxes whose mail a model may ever read, once an operator switches them on. */
  readonly ASSISTED_ADDRESSES: ReadonlyArray<string>;
  /** Banquinha's page where people read and answer attended mail; alerts link to it. */
  readonly STAFF_SCREEN_URL: string;
  /** Proof that privacy requests were dealt with (ADR 0019): written here, never read by the service, deleted by the bucket's own rules. */
  readonly PRIVACY_PROOF: R2Bucket;
  readonly INBOX_RATE_LIMIT: RateLimit;
  /** Agent API reads, keyed by principal id (ADR 0006). */
  readonly AGENT_READ_LIMIT: RateLimit;
  /** Agent API state changes, keyed by principal id (ADR 0006). */
  readonly AGENT_ACT_LIMIT: RateLimit;
  /** Failed agent authentications, keyed by client IP (ADR 0006). */
  readonly AUTH_FAIL_LIMIT: RateLimit;
  readonly INBOX: DurableObjectNamespace<InboxDO>;
  /** The deletion Workflow (ADR 0005), in the EU jurisdiction; instance id = inbox id. */
  readonly INBOX_DELETION: Workflow<InboxDeletionParams>;
  /**
   * The agent API's HTTPS hostname, serving `/v1` and `/mcp` (spec #36): the
   * MCP handler refuses any other `Host`. Production: `agent-inbox.bnq.pt`.
   */
  readonly AGENT_HOSTNAME: string;
  /** Private OpenAI connection, enabled per stage (ADR 0014). */
  readonly DOT_OAUTH?: SecretsStoreSecret;
  readonly DOT_INBOX_DIGEST?: string;
  /** Domain whose catch-all delivers here, for example `quickcloud.dev`. */
  readonly MAIL_DOMAIN: string;
  /** Name of the dead-letter queue, so `queue()` can tell batches apart. */
  readonly DEAD_LETTER_QUEUE: string;
  /** Names of the feed-fetch queue and its dead-letter queue, for the same reason. */
  readonly FEED_FETCH_QUEUE: string;
  readonly FEED_DEAD_LETTER_QUEUE: string;
  readonly INGESTION_LIMITS: IngestionLimits;
  readonly IDENTITY_LIMITS: IdentityLimits;
  readonly AGENT_ACTION_LIMITS: AgentActionLimits;
  readonly RETENTION_LIMITS: RetentionLimits;
  readonly FEED_LIMITS: FeedLimits;
  /** Zone id of `MAIL_DOMAIN`, for the host check on new addresses (ADR 0001). Not a secret. */
  readonly MAIL_ZONE_ID: string;
  /**
   * Cloudflare API token with DNS Read on the mail zone only, for the host
   * check (ADR 0001); a Secrets Store secret bound by reference (ADR 0008).
   */
  readonly DNS_READ_TOKEN: SecretsStoreSecret;
  /**
   * The Cloudflare DNS records API (`host-lookup.ts`). Bound only in tests, to
   * a fake; when absent the Worker calls `api.cloudflare.com`.
   */
  readonly DNS_RECORDS_API?: Fetcher;
  /**
   * Set to "1" only in `wrangler.test.jsonc`. Local workerd does not implement
   * Durable Object jurisdictions, so tests use the default namespace.
   */
  readonly LOCAL_TEST?: string;
}
