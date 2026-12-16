import type { FeedLimits } from "./src/env.ts";

/** Feed subscriptions (ADR 0014): every number is config. */
export const feedLimits = {
  subscriptionsPerInbox: 10,
  urlMaxLength: 2_048,
} satisfies FeedLimits;
