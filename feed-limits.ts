import type { FeedLimits } from "./src/env.ts";

/** Feed subscriptions (ADR 0014): every number is config. */
export const feedLimits = {
  subscriptionsPerInbox: 10,
  urlMaxLength: 2_048,
  subscriptionsPerRun: 100,
  defaultIntervalMinutes: 60,
  minIntervalMinutes: 15,
  maxTtlHours: 24,
  maxBackoffHours: 24,
  failingAfterFailures: 5,
  disabledAfterHours: 72,
  fetchTimeoutMs: 15_000,
  itemsPerFetch: 20,
  itemsPerSubscriptionPerDay: 100,
  heldItemsPerSubscription: 200,
  maxBodyBytes: 2 * 1024 * 1024,
  maxEntries: 1_000,
  maxRedirects: 5,
} satisfies FeedLimits;
