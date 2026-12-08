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
import type { AuthFailure } from "./authenticate.ts";
import type { ProvisioningMethodName } from "./contract/provisioning.ts";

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

type Failure<F> = { readonly level: "error"; readonly fields: F & { readonly error: LoggedError } };
type Info<F> = { readonly level: "info"; readonly fields: F };
type Warn<F> = { readonly level: "warn"; readonly fields: F };
type Fault<F> = { readonly level: "error"; readonly fields: F };

interface InboxField {
  readonly inboxId: string;
}
interface RawField extends InboxField {
  readonly r2Key: string;
}

/** Counts per scheduled job; `null` when the job failed before it could count. */
export interface ScheduledJobCounts {
  /** Over-quota inboxes whose quota state was refreshed. */
  readonly quotaRefresh: number | null;
  /** Raw messages re-enqueued by the reconciliation sweep. */
  readonly reconcile: number | null;
  /** Quarantined messages stubbed on expiry. */
  readonly quarantineExpiry: number | null;
  /** Half-created inboxes abandoned. */
  readonly abandonCreates: number | null;
  /** Deletion Workflows started or restarted. */
  readonly deletionResume: number | null;
}

/** Every event, by name: its level and fields. An event with two levels lists both. */
export interface LogEvents {
  // Ingestion: `email()` (ADR 0005). Never `to`; `reason` alone when the inbox is unknown.
  "email.accepted": Info<RawField & { readonly rawSize: number; readonly ms: number }>;
  "email.rejected":
    | Info<{ readonly reason: "size_cap" | "unknown_address" }>
    | Info<InboxField & { readonly reason: "address_inactive" }>;
  "email.deferred":
    | Warn<InboxField & { readonly reason: "rate_limit" | "storage_quota" }>
    | Failure<InboxField & { readonly reason: "r2_write"; readonly rawSize: number }>
    | Failure<RawField & { readonly reason: "queue_send" }>;
  "email.raw-cleanup-failed": Failure<RawField>;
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
  "consume.failed": Failure<RawField & { readonly attempts: number }>;
  "dlq.recorded": Fault<RawField & { readonly attempts: number }>;
  // The reconciliation sweep.
  "reconcile.invalid-metadata": Fault<RawField>;
  "reconcile.retry-limit": Fault<RawField & { readonly limit: number }>;
  "reconcile.release-attempt-failed": Failure<RawField>;
  "reconcile.inbox-failed": Failure<InboxField>;
  "reconcile.message-failed": Failure<RawField>;
  "reconcile.catch-up-finish-failed": Failure<InboxField>;
  // The scheduled run's other jobs.
  "quota.refresh-inbox-failed": Failure<InboxField>;
  "quarantine.expiry-inbox-failed": Failure<InboxField>;
  "quarantine.cleanup-failed": Failure<{ readonly prefix: string }>;
  "inbox.create-abandoned": Info<InboxField>;
  "inbox.abandon-failed": Failure<InboxField>;
  "inbox.deletion-resumed": Info<InboxField & { readonly outcome: "started" | "restarted" }>;
  "inbox.deletion-resume-failed": Failure<InboxField>;
  "inbox.deletion-late-objects": Info<InboxField & { readonly objects: number }>;
  "quota.refresh-failed": Failure<{}>;
  "reconcile.failed": Failure<{}>;
  "quarantine.expiry-failed": Failure<{}>;
  "inbox.abandon-run-failed": Failure<{}>;
  "inbox.deletion-resume-run-failed": Failure<{}>;
  /** Once per scheduled run: the heartbeat Monitor counts it. */
  "scheduled.completed": Info<{ readonly jobs: ScheduledJobCounts; readonly durationMs: number }>;
  // The agent front doors (ADR 0006).
  "agent_auth_failed":
    | Warn<{ readonly reason: Exclude<AuthFailure, "expired" | "revoked"> }>
    | Warn<{ readonly reason: "expired" | "revoked"; readonly keyId: string }>;
  /** A client IP went over the failed-authentication limit; the IP itself is not logged. */
  "agent_auth_blocked": Warn<{ readonly retryAfterSeconds: number }>;
  "agent_refused": Warn<{ readonly principalId: string; readonly kind: "read_rate" | "act_rate" | "daily_budget" }>;
  /** A defect the agent API answered with a server error. */
  "api.defect": Failure<{ readonly surface: "http" | "mcp" }>;
  /** The MCP transport's own errors; their messages can quote the request, so only the name. */
  "mcp_error": Info<{ readonly name: string }>;
  // Provisioning (ADR 0004).
  "control_audit_failed": Failure<{ readonly method: ProvisioningMethodName; readonly outcome: string }>;
  "provisioning_failed": Failure<{ readonly method: ProvisioningMethodName }>;
  "host_lookup_failed": Failure<{ readonly method: ProvisioningMethodName }>;
  "inbox_deletion_start_failed": Failure<InboxField>;
}

export type LogEvent = keyof LogEvents;
export type LevelOf<E extends LogEvent> = LogEvents[E]["level"];
export type FieldsOf<E extends LogEvent, L extends LevelOf<E> = LevelOf<E>> = Extract<LogEvents[E], { readonly level: L }>["fields"];

const WRITERS: Record<LogLevel, (entry: object) => void> = {
  error: (entry) => console.error(entry),
  warn: (entry) => console.warn(entry),
  info: (entry) => console.info(entry),
};

/** One event at its level, as an object. Unknown events and extra fields do not compile. */
export const log = <E extends LogEvent, L extends LevelOf<E>>(level: L, event: E, fields: FieldsOf<E, L>): void =>
  WRITERS[level]({ event, ...fields });
