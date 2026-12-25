/**
 * Our log events (ADR 0011): a closed list, each with its level and its own
 * field type. `log` writes one object through `console.error`, `console.warn`
 * or `console.info` (never `console.log`, whose level is empty in the SQL
 * API), so Workers Issues and Monitors can tell failures from normal events.
 *
 * No event takes an e-mail address, a client IP, a subject, a body, search
 * text or a token. Ids, counts and fixed reasons only; the one free text is
 * an error's `{ name, message }` from `loggedError`.
 */
import type { AuthFailureDetail } from "./authenticate.ts";
import { Cause } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { FeedErrorReasonV1, ProvisioningMethodName } from "./contract/provisioning.ts";
import type { PlatformRefusalCode } from "./feed-fetch.ts";
import type { FeedUrlRefusal } from "./feed-url.ts";

export type LogLevel = "error" | "warn" | "info";

/** An error reduced to its name and a short message, so library errors cannot carry mail into logs. */
export interface LoggedError {
  readonly name: string;
  readonly message: string;
}

export const MAX_ERROR_MESSAGE_LENGTH = 200;

/** Any thrown value as `{ name, message }`, the message cut at 200 characters. */
export const loggedError = (error: unknown): LoggedError => {
  const name = error instanceof Error ? error.name : typeof error;
  const message = error instanceof Error ? error.message : String(error);
  return { name, message: message.slice(0, MAX_ERROR_MESSAGE_LENGTH) };
};

type Info<F> = { readonly level: "info"; readonly fields: F };
type Warn<F> = { readonly level: "warn"; readonly fields: F };
/** Error level, from ids and counts alone (a dead letter, a sweep giving up). */
type ErrorLevel<F> = { readonly level: "error"; readonly fields: F };
/** Error level for a caught error, which it carries as `error`. */
type Caught<F> = ErrorLevel<F & { readonly error: LoggedError }>;

interface InboxField {
  readonly inboxId: string;
}
interface FeedField extends InboxField {
  readonly subscriptionId: string;
}
/**
 * A URL with no query, fragment or userinfo, which can hold a token: the
 * only kind of URL a log line takes, made by `loggableUrl`.
 */
export type LoggableUrl = string & { readonly __loggableUrl: true };

/** `raw` as a log line may show it; `undefined` for a value that is not a URL. */
export const loggableUrl = (raw: string): LoggableUrl | undefined => {
  if (!URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  return `${url.protocol}//${url.host}${url.pathname}` as LoggableUrl;
};

interface RawField extends InboxField {
  readonly r2Key: string;
}

/** Messages retention deleted: delivered mail and quarantine stubs. */
export interface RetentionCounts {
  readonly delivered: number;
  readonly stubs: number;
}

/** An inbox's own records the maintenance call pruned (ADR 0010), summed over inboxes. */
export interface InboxPruningCounts {
  readonly actAudit: number;
  readonly readCounters: number;
  readonly idempotencyKeys: number;
  /** Daily act-budget rows. */
  readonly actBudget: number;
  /** Sender-policy changes whose acting user's id was replaced. */
  readonly policyChangeActingUsers: number;
}

/** What the control-plane retention job removed or anonymised (ADR 0010). */
export interface ControlPlaneRetentionCounts {
  readonly controlAudit: number;
  readonly deadLetters: number;
  /** Deleted principals anonymised. */
  readonly principals: number;
  /** Revoked or expired credentials anonymised. */
  readonly credentials: number;
  /** Messages whose raw mail the reconciliation sweep gave up on, deleted. */
  readonly orphanedRawMail: number;
  /** Removed feed subscriptions deleted past their period. */
  readonly removedFeedSubscriptions: number;
}

/** Counts per scheduled job; `null` when the job failed before it could count. */
export interface ScheduledJobCounts {
  /** Over-quota inboxes whose quota state was refreshed. */
  readonly quotaRefresh: number | null;
  /** Raw messages re-enqueued by the reconciliation sweep. */
  readonly reconcile: number | null;
  /** Quarantined messages stubbed on expiry, by the maintenance call. */
  readonly quarantineExpiry: number | null;
  /** Delivered messages and quarantine stubs deleted by retention, by the maintenance call. */
  readonly retention: RetentionCounts | null;
  /** Act audit rows, read counters and idempotency keys pruned and policy-change actors replaced, by the maintenance call. */
  readonly inboxPruning: InboxPruningCounts | null;
  /** Control-plane rows pruned or anonymised, and orphaned raw mail deleted, by the control-plane retention job. */
  readonly controlPlaneRetention: ControlPlaneRetentionCounts | null;
  /** Half-created inboxes abandoned. */
  readonly abandonCreates: number | null;
  /** Deletion Workflows started or restarted. */
  readonly deletionResume: number | null;
  /** Erasure-ledger entries pruned past their period. */
  readonly erasureLedger: number | null;
  /** Messages agents deleted, erased once pending past `pendingDeletionHours`, by the maintenance call (ADR 0018). */
  readonly agentDeletions: number | null;
  /** Due feed subscriptions sent to the feed-fetch queue. */
  readonly feedFetches: number | null;
  /** Messages the assistant of an attended inbox finished with (ADR 0020). */
  readonly attendedAssisted: number | null;
  /** Alerts sent that mail waits for a person (ADR 0019). */
  readonly attendedAlerts: number | null;
}

/** Which agent budget refused a request: a burst Rate Limiting binding, or the exact daily act budget. */
export type AgentRefusalKind = "read_rate" | "act_rate" | "daily_budget";

/** Every event, by name: its level and fields. An event with two levels lists both. */
export interface LogEvents {
  // Ingestion: `email()` (ADR 0005). Never `to`; `reason` alone when the inbox is unknown.
  "email.accepted": Info<RawField & { readonly rawSize: number; readonly ms: number }>;
  "email.rejected":
    | Info<{ readonly reason: "size_cap" | "unknown_address" }>
    | Info<InboxField & { readonly reason: "address_inactive" }>;
  "email.deferred":
    | Warn<InboxField & { readonly reason: "rate_limit" | "storage_quota" }>
    | Caught<InboxField & { readonly reason: "r2_write"; readonly rawSize: number }>
    | Caught<RawField & { readonly reason: "queue_send" }>;
  "email.raw-cleanup-failed": Caught<RawField>;
  /** The hold switch is on (#134): deferred before any other step. The inbox when the recipient has one. */
  "email.held": Warn<Partial<InboxField>>;
  // The ingest consumer and the dead-letter queue.
  "consume.inbox-deleted": Info<RawField>;
  "consume.inbox-inactive": Info<RawField & { readonly status: "active" | "paused" | "deleted" }>;
  "consume.parsed": Info<InboxField & {
    readonly rawSize: number;
    readonly unparsed: string | null;
    readonly attachments: number | null;
    readonly ms: number;
  }>;
  "consume.stored": Info<InboxField & {
    readonly id: string;
    readonly stored: boolean;
    readonly duplicateOf: string | null;
    readonly quota: { readonly overQuota: boolean; readonly revision: number };
    readonly lagMs: number;
  }>;
  // Attended inboxes (ADR 0019): ids and counts, never an address or text.
  "attended.alerted": Info<InboxField & { readonly waiting: number; readonly reached: number }>;
  /** A person was not told that mail waits; with nobody reached, the next run tries again. */
  "attended.alert-failed": Caught<InboxField>;
  "attended.alerts-failed": Caught<{}>;
  /** An answer may or may not have gone out; the person sees it as unconfirmed. */
  "attended.answer-unconfirmed": Caught<InboxField & { readonly messageId: string }>;
  /** One run of an inbox's assistant (ADR 0020): counts only, never which message got which result. */
  "attended.assisted": Info<InboxField & {
    readonly setAside: number; readonly drafts: number; readonly waiting: number; readonly failed: number;
  }>;
  /** A model failed on a message, which keeps waiting for a person. Only our own code for the failure. */
  "attended.assist-failed": Caught<InboxField>;
  "attended.assist-run-failed": Caught<{}>;
  "consume.failed": Caught<RawField & { readonly attempts: number }>;
  "dlq.recorded": ErrorLevel<RawField & { readonly attempts: number }>;
  // The reconciliation sweep.
  "reconcile.invalid-metadata": ErrorLevel<RawField>;
  "reconcile.retry-limit": ErrorLevel<RawField & { readonly limit: number }>;
  "reconcile.release-attempt-failed": Caught<RawField>;
  "reconcile.inbox-failed": Caught<InboxField>;
  "reconcile.message-failed": Caught<RawField>;
  "reconcile.catch-up-finish-failed": Caught<InboxField>;
  // The scheduled run's other jobs.
  "quota.refresh-inbox-failed": Caught<InboxField>;
  /** One inbox's maintenance call (quarantine expiry and retention, ADR 0010) failed. */
  "maintenance.inbox-failed": Caught<InboxField>;
  "quarantine.cleanup-failed": Caught<{ readonly prefix: string }>;
  "inbox.create-abandoned": Info<InboxField>;
  "inbox.abandon-failed": Caught<InboxField>;
  "inbox.deletion-resumed": Info<InboxField & { readonly outcome: "started" | "restarted" }>;
  "inbox.deletion-resume-failed": Caught<InboxField>;
  "inbox.deletion-late-objects": Info<InboxField & { readonly objects: number }>;
  /** A deleted inbox still unpurged past `purgeOverdueHours`; once per scheduled run until purged. */
  "inbox.deletion-overdue": ErrorLevel<InboxField & { readonly deletedAt: number }>;
  "quota.refresh-failed": Caught<{}>;
  "reconcile.failed": Caught<{}>;
  "maintenance.failed": Caught<{}>;
  "retention.control-plane-failed": Caught<{}>;
  /** The control-plane retention job could not check or delete one inbox's orphaned raw mail. */
  "retention.orphan-inbox-failed": Caught<InboxField>;
  /** The control-plane retention job could not clear one inbox's records of its removed feed subscriptions. */
  "retention.feed-records-failed": Caught<InboxField>;
  "inbox.abandon-run-failed": Caught<{}>;
  "inbox.deletion-resume-run-failed": Caught<{}>;
  "erasure-ledger.prune-failed": Caught<{}>;
  /**
   * The maintenance call erased messages agents deleted (ADR 0018): ids, how
   * many, how many reader records went with them, and whether deletions past
   * their pending period were left for a later run.
   */
  "agent-deletions.erased": Info<InboxField & {
    readonly erased: number; readonly readers: number; readonly more: boolean; readonly messageIds: ReadonlyArray<string>;
  }>;
  /**
   * An owner or admin restored messages agents deleted (`restoreMessages`,
   * ADR 0018): the restored ids, and how many given ids were not pending.
   */
  "agent-deletions.restored": Info<InboxField & {
    readonly restored: number; readonly skipped: number; readonly messageIds: ReadonlyArray<string>;
  }>;
  /** Erased agent deletions could not be written to the erasure ledger; the inbox keeps them for the next run. */
  "agent-deletions.record-failed": Caught<InboxField & { readonly unrecorded: number }>;
  "feed.enqueue-failed": Caught<{}>;
  /** Once per scheduled run: the heartbeat Monitor counts it. */
  "scheduled.completed": Info<{ readonly jobs: ScheduledJobCounts; readonly durationMs: number }>;
  // Feeds (ADR 0016): one fetch per feed-fetch queue message. A URL only as a `LoggableUrl`, without its query.
  /**
   * A feed answered; `itemsNew` counts items stored as feed items, held ones released included (none on the
   * subscription's first fetch), `itemsOverCap` the new items held back by the per-fetch or per-day item cap, and
   * `itemsHeld` the held items still waiting.
   */
  "feed.fetched": Info<FeedField & {
    readonly status: number; readonly bytes: number; readonly itemsNew: number; readonly itemsOverCap: number; readonly itemsHeld: number;
  }>;
  /**
   * A feed answered while its inbox was over its storage quota: `itemsNew`
   * were stored before it filled up, `itemsPostponed` were held back for a
   * later fetch, `itemsOverCap` were held back by an item cap, and
   * `itemsHeld` held items wait in all.
   */
  "feed.postponed": Info<FeedField & {
    readonly itemsNew: number; readonly itemsPostponed: number; readonly itemsOverCap: number; readonly itemsHeld: number;
  }>;
  /** Held items dropped, oldest first, to keep at most `heldItemsPerSubscription`: they are never delivered. */
  "feed.held-dropped": Warn<FeedField & { readonly itemsDropped: number }>;
  /**
   * A fetch failed (no answer, an unexpected status, or a body that is no
   * feed). Info: it is the publisher's state, not ours; `status` is `null`
   * without an answer. `feed.failing` and `feed.disabled` mark the turns.
   */
  "feed.fetch-error": Info<FeedField & {
    readonly status: number | null; readonly reason: FeedErrorReasonV1; readonly consecutiveFailures: number;
  }>;
  /** The feed subscription turned `failing`: `failingAfterFailures` failures in a row. */
  "feed.failing": Warn<FeedField & { readonly reason: FeedErrorReasonV1; readonly consecutiveFailures: number }>;
  /** The feed subscription turned `disabled`: failures for `disabledAfterHours`; no longer fetched. */
  "feed.disabled": Warn<FeedField & {
    readonly reason: FeedErrorReasonV1; readonly consecutiveFailures: number; readonly firstFailureAt: number;
  }>;
  /** The feed answered `410 Gone`: status `gone`, no longer fetched. */
  "feed.gone": Info<FeedField>;
  "feed.fetch-failed": Caught<FeedField & { readonly attempts: number }>;
  /** A permanent redirect to another host: the subscription is now `moved` and no longer fetched. */
  "feed.moved": Info<FeedField & { readonly url: LoggableUrl; readonly movedTo: LoggableUrl }>;
  /**
   * A fetch we or Cloudflare refused: a redirect hop the URL rules refuse
   * (`urlRefusal`) or one too many, Cloudflare refusing the target
   * (`platformCode`), or a body or entry count over its cap. `url` is the
   * request or redirect target concerned. Follows the fetch's
   * `feed.fetch-error`, adding what was refused.
   */
  "feed.refused": Warn<FeedField & {
    readonly reason: Exclude<FeedErrorReasonV1, "timeout" | "network_error" | "http_status">;
    readonly url?: LoggableUrl;
    readonly platformCode?: PlatformRefusalCode;
    readonly urlRefusal?: FeedUrlRefusal;
  }>;
  "feed.dlq-recorded": ErrorLevel<FeedField & { readonly attempts: number }>;
  // The agent front doors (ADR 0006).
  "agent_auth_failed": Warn<AuthFailureDetail>;
  /** A client IP went over the failed-authentication limit; the IP itself is not logged. */
  "agent_auth_blocked": Warn<{ readonly retryAfterSeconds: number }>;
  "agent_refused": Warn<{ readonly principalId: string; readonly kind: AgentRefusalKind }>;
  /** An agent deleted a finished message (ADR 0018): ids only. Logged once, when it became pending deletion. */
  "agent_message_deleted": Info<InboxField & { readonly messageId: string; readonly principalId: string; readonly keyId: string }>;
  /** A defect the agent API answered with a server error. */
  "api.defect": Caught<{ readonly surface: "http" | "mcp" }>;
  /** The MCP transport's own errors; their messages can quote the request, so only the name. */
  "mcp_error": Info<{ readonly name: string }>;
  // Provisioning (ADR 0004).
  "control_audit_failed": Caught<{ readonly method: ProvisioningMethodName; readonly outcome: string }>;
  "provisioning_failed": Caught<{ readonly method: ProvisioningMethodName }>;
  "host_lookup_failed": Caught<{ readonly method: ProvisioningMethodName }>;
  "inbox_deletion_start_failed": Caught<InboxField>;
}

export type LogEvent = keyof LogEvents;
type LevelOf<E extends LogEvent> = LogEvents[E]["level"];
export type FieldsOf<E extends LogEvent, L extends LevelOf<E> = LevelOf<E>> = Extract<LogEvents[E], { readonly level: L }>["fields"];

const WRITERS: Record<LogLevel, (entry: object) => void> = {
  error: (entry) => console.error(entry),
  warn: (entry) => console.warn(entry),
  info: (entry) => console.info(entry),
};

/**
 * Logs `api.defect` when a failed agent request ended in a defect (`Die`), the
 * case each surface answers with a server error. Expected failures and
 * interrupts log nothing, and neither does a defect that is itself a response:
 * that is how Effect's router answers a path no route matches (`404`).
 */
export const logApiDefect = (surface: "http" | "mcp", cause: Cause.Cause<unknown>): void => {
  const defect = cause.reasons.filter(Cause.isDieReason).find((reason) => !HttpServerResponse.isHttpServerResponse(reason.defect));
  if (defect !== undefined) log("error", "api.defect", { surface, error: loggedError(defect.defect) });
};

/** One event at its level, as an object. Unknown events and extra fields do not compile. */
export const log = <E extends LogEvent, L extends LevelOf<E>>(level: L, event: E, fields: FieldsOf<E, L>): void =>
  WRITERS[level]({ event, ...fields });
