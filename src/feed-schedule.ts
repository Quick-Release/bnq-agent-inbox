/**
 * Polite polling (ADR 0014, ticket #198): when a subscription is fetched
 * next, and what a failed fetch does to its status. Pure; the consumer
 * (`feed-consumer.ts`) reads the row, asks here, and writes the answer.
 */
import type { FeedErrorReasonV1, FeedSubscriptionStatusV1 } from "./contract/provisioning.ts";
import type { FeedLimits } from "./env.ts";
import { HOUR_MS, MINUTE_MS } from "./time.ts";

type ScheduleLimits = Pick<
  FeedLimits,
  "defaultIntervalMinutes" | "minIntervalMinutes" | "maxTtlHours" | "maxBackoffHours" | "failingAfterFailures" | "disabledAfterHours"
>;

/**
 * The regular interval in milliseconds: the default, never under the floor,
 * and at least the feed's own `ttl` (minutes; `null` for none), capped.
 */
export const regularIntervalMs = (ttlMinutes: number | null, limits: ScheduleLimits): number => {
  const ttl = ttlMinutes === null ? 0 : Math.min(ttlMinutes * MINUTE_MS, limits.maxTtlHours * HOUR_MS);
  return Math.max(limits.defaultIntervalMinutes * MINUTE_MS, limits.minIntervalMinutes * MINUTE_MS, ttl);
};

/**
 * A `Retry-After` header as the instant it names: delay seconds or an HTTP
 * date. `null` when absent or unreadable.
 */
export const retryAfterAt = (header: string | null, now: number): number | null => {
  if (header === null) return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) return now + Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : date;
};

/** The subscription's failure state, as read before the fetch. */
export interface FailureHistory {
  readonly status: FeedSubscriptionStatusV1;
  readonly consecutiveFailures: number;
  readonly firstFailureAt: number | null;
  readonly ttlMinutes: number | null;
}

export interface FailureOutcome {
  readonly status: FeedSubscriptionStatusV1;
  readonly consecutiveFailures: number;
  readonly firstFailureAt: number;
  readonly nextFetchAt: number;
  readonly reason: FeedErrorReasonV1;
}

/**
 * One more failure: the regular interval doubled per failure in a row, up to
 * the backoff cap, and never before a `Retry-After` (itself capped likewise).
 * `failing` from the `failingAfterFailures`th failure in a row, `disabled` once
 * the failures span `disabledAfterHours`.
 */
export const afterFailure = (
  history: FailureHistory, reason: FeedErrorReasonV1, now: number, retryAt: number | null, limits: ScheduleLimits,
): FailureOutcome => {
  const consecutiveFailures = history.consecutiveFailures + 1;
  const firstFailureAt = history.firstFailureAt ?? now;
  const maxBackoff = limits.maxBackoffHours * HOUR_MS;
  const backoff = Math.min(regularIntervalMs(history.ttlMinutes, limits) * 2 ** (consecutiveFailures - 1), maxBackoff);
  const asked = retryAt === null ? 0 : Math.min(retryAt - now, maxBackoff);
  const status: FeedSubscriptionStatusV1 = now - firstFailureAt >= limits.disabledAfterHours * HOUR_MS ? "disabled"
    : consecutiveFailures >= limits.failingAfterFailures ? "failing"
    : history.status;
  return { status, consecutiveFailures, firstFailureAt, nextFetchAt: now + Math.max(backoff, asked), reason };
};
