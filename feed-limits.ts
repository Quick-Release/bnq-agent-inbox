import type { FeedLimits } from "./src/env.ts";

/** Feed subscriptions (ADR 0014): every number is config. */
export const feedLimits = {
  subscriptionsPerInbox: 10,
  urlMaxLength: 2_048,
  subscriptionsPerRun: 100,
  defaultIntervalMinutes: 60,
  fetchTimeoutMs: 15_000,
  itemsPerFetch: 20,
  itemsPerSubscriptionPerDay: 100,
} satisfies FeedLimits;
