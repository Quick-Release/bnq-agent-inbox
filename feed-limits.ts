import type { FeedLimits } from "./src/env.ts";

/** Feed subscriptions (ADR 0014): every number is config. */
export const feedLimits = {
  subscriptionsPerInbox: 10,
  urlMaxLength: 2_048,
  subscriptionsPerRun: 100,
  defaultIntervalMinutes: 60,
  fetchTimeoutMs: 15_000,
  maxBodyBytes: 2 * 1024 * 1024,
  maxEntries: 1_000,
  maxRedirects: 5,
} satisfies FeedLimits;
