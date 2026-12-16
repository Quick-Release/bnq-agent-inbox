/**
 * Feeds (ADR 0014): the scheduled run sends each due subscription to the
 * `feed-fetch` queue, and this consumer fetches it (`feed-fetch.ts`), parses
 * and normalises it (`feed-items.ts`) and hands the entries to the inbox
 * (`InboxDO.ingestFeedItems`), which delivers the new ones as feed items.
 * One subscription per message, so one slow or failing feed never delays
 * another or the mail path.
 */
import { Effect } from "effect";
import { ControlLayer, publishInboxQuota, recordDeadLetter } from "./control.ts";
import type { Env, FeedFetchMessage } from "./env.ts";
import { type FetchOutcome, fetchFeed } from "./feed-fetch.ts";
import { type FeedItem, feedItemKey, parseFeedItems } from "./feed-items.ts";
import type { FeedErrorReasonV1 } from "./contract/provisioning.ts";
import { afterFailure, regularIntervalMs, retryAfterAt } from "./feed-schedule.ts";
import {
  dueSubscriptions, type FetchableSubscription, fetchableSubscription, failureHistory, type FetchSuccess, recordFetchFailure,
  recordFetchSuccess, recordGone, scheduleNextFetch,
} from "./feed-subscriptions.ts";
import { type FeedItemInput, inboxStub } from "./inbox-do.ts";
import { log, loggedError } from "./log.ts";
import { MAX_STORED_TEXT_BYTES, utf8Prefix } from "./text.ts";

/**
 * Sends every due subscription (`FEED_LIMITS.subscriptionsPerRun` at most)
 * to the feed-fetch queue and makes it due again after the default
 * interval. Returns how many it sent.
 */
export const enqueueDueFeeds = async (now: number, env: Env): Promise<number> => {
  const control = ControlLayer(env.CONTROL);
  const due = await Effect.runPromise(dueSubscriptions(now, env.FEED_LIMITS.subscriptionsPerRun).pipe(Effect.provide(control)));
  if (due.length === 0) return 0;
  // A Queues batch holds at most 100 messages.
  for (let start = 0; start < due.length; start += 100) {
    const messages = due.slice(start, start + 100).map(({ id, inbox_id }) => ({
      body: { subscriptionId: id, inboxId: inbox_id } satisfies FeedFetchMessage,
      contentType: "json" as const,
    }));
    await env.FEED_FETCH.sendBatch(messages);
  }
  // The default interval: no feed's `ttl` is known before it is fetched again.
  const nextFetchAt = now + regularIntervalMs(null, env.FEED_LIMITS);
  await Effect.runPromise(scheduleNextFetch(due.map(({ id }) => id), nextFetchAt, now).pipe(Effect.provide(control)));
  return due.length;
};

const toInput = async (subscriptionId: string, item: FeedItem): Promise<FeedItemInput> => {
  const key = await feedItemKey(subscriptionId, item);
  const bodyText = item.text === null ? null : utf8Prefix(item.text, MAX_STORED_TEXT_BYTES);
  return { key, item, bodyText, textTruncated: bodyText !== item.text };
};

/** A fetch that got no answer: the timeout's own error, or any other network failure. */
const unanswered = (error: unknown): FeedErrorReasonV1 =>
  error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network_error";

/** Records a `200` that was stored, or a `304`: due again after the regular interval for the feed's `ttl`. */
const recordSuccess = async (env: Env, subscriptionId: string, validators: Omit<FetchSuccess, "now" | "nextFetchAt">) => {
  const now = Date.now();
  const nextFetchAt = now + regularIntervalMs(validators.ttlMinutes, env.FEED_LIMITS);
  await Effect.runPromise(recordFetchSuccess(subscriptionId, { now, nextFetchAt, ...validators }).pipe(Effect.provide(ControlLayer(env.CONTROL))));
};

/**
 * Records a failed fetch: backoff, `Retry-After`, `failing` and `disabled`
 * (`feed-schedule.ts`), with their log events.
 */
const recordFailure = async (
  env: Env, inboxId: string, subscription: FetchableSubscription,
  failure: { readonly reason: FeedErrorReasonV1; readonly status: number | null; readonly retryAfter: string | null },
): Promise<void> => {
  const now = Date.now();
  const subscriptionId = subscription.id;
  const outcome = afterFailure(failureHistory(subscription), failure.reason, now, retryAfterAt(failure.retryAfter, now), env.FEED_LIMITS);
  const recorded = await Effect.runPromise(
    recordFetchFailure(subscriptionId, { now, ...outcome }).pipe(Effect.provide(ControlLayer(env.CONTROL))),
  );
  const { reason, consecutiveFailures } = outcome;
  log("info", "feed.fetch-error", { inboxId, subscriptionId, status: failure.status, reason, consecutiveFailures });
  if (!recorded || outcome.status === subscription.status) return;
  if (outcome.status === "disabled") {
    log("warn", "feed.disabled", { inboxId, subscriptionId, reason, consecutiveFailures, firstFailureAt: outcome.firstFailureAt });
  } else if (outcome.status === "failing") {
    log("warn", "feed.failing", { inboxId, subscriptionId, reason, consecutiveFailures });
  }
};

/** Fetches one subscription's feed and stores its new entries. */
const fetchOne = async (body: FeedFetchMessage, env: Env): Promise<void> => {
  const { subscriptionId, inboxId } = body;
  const control = ControlLayer(env.CONTROL);
  // Removed, paused or deleted since the scheduled run sent it: nothing to fetch.
  const subscription = await Effect.runPromise(fetchableSubscription(subscriptionId, inboxId).pipe(Effect.provide(control)));
  if (subscription === undefined) return;
  let outcome: FetchOutcome;
  try {
    outcome = await fetchFeed(subscription.url, {
      timeoutMs: env.FEED_LIMITS.fetchTimeoutMs, etag: subscription.etag, lastModified: subscription.last_modified,
    });
  } catch (error) {
    await recordFailure(env, inboxId, subscription, { reason: unanswered(error), status: null, retryAfter: null });
    return;
  }
  if (outcome.kind !== "ok") {
    await recordAnswer(env, inboxId, subscription, outcome);
    return;
  }
  const parsed = await parseFeedItems(outcome.body, outcome.url);
  if (!parsed.ok) {
    await recordFailure(env, inboxId, subscription, { reason: parsed.reason, status: outcome.status, retryAfter: null });
    return;
  }
  const items: FeedItemInput[] = [];
  for (const item of parsed.items) items.push(await toInput(subscriptionId, item));
  const result = await inboxStub(env, inboxId).ingestFeedItems(
    {
      inboxId, subscriptionId, feedUrl: subscription.url, items,
      caps: { perFetch: env.FEED_LIMITS.itemsPerFetch, perDay: env.FEED_LIMITS.itemsPerSubscriptionPerDay },
    },
    env.INGESTION_LIMITS.storageQuota,
  );
  await publishInboxQuota(env.CONTROL, inboxId, subscription.quota_revision, result.quota);
  await recordSuccess(env, subscriptionId, { etag: outcome.etag, lastModified: outcome.lastModified, ttlMinutes: parsed.ttlMinutes });
  log("info", "feed.fetched", {
    inboxId, subscriptionId, status: outcome.status, bytes: outcome.bytes, itemsNew: result.stored, itemsOverCap: result.overCap,
  });
};

/**
 * Records any answer but `200`: `304` is a success with nothing new, `410` is
 * `gone`, `429` and `503` honour `Retry-After`, and anything else backs off.
 */
const recordAnswer = async (
  env: Env, inboxId: string, subscription: FetchableSubscription, outcome: Extract<FetchOutcome, { kind: "status" }>,
): Promise<void> => {
  const subscriptionId = subscription.id;
  const control = ControlLayer(env.CONTROL);
  const now = Date.now();
  if (outcome.status === 304) {
    // A 304 may update the validators; a missing one keeps the last.
    await recordSuccess(env, subscriptionId, {
      etag: outcome.etag ?? subscription.etag, lastModified: outcome.lastModified ?? subscription.last_modified,
      ttlMinutes: subscription.ttl_minutes,
    });
    log("info", "feed.fetched", { inboxId, subscriptionId, status: 304, bytes: 0, itemsNew: 0, itemsOverCap: 0 });
    return;
  }
  if (outcome.status === 410) {
    if (await Effect.runPromise(recordGone(subscriptionId, now).pipe(Effect.provide(control)))) {
      log("info", "feed.gone", { inboxId, subscriptionId });
    }
    return;
  }
  const rateLimited = outcome.status === 429 || outcome.status === 503;
  await recordFailure(env, inboxId, subscription, {
    reason: rateLimited ? "rate_limited" : "http_status", status: outcome.status, retryAfter: rateLimited ? outcome.retryAfter : null,
  });
};

/** The feed-fetch queue and its dead-letter queue (batch size 1, like ingestion). */
export const handleFeedQueue = async (batch: MessageBatch<FeedFetchMessage>, env: Env): Promise<void> => {
  if (batch.queue === env.FEED_DEAD_LETTER_QUEUE) {
    for (const msg of batch.messages) {
      await Effect.runPromise(recordDeadLetter(batch.queue, msg.body, msg.attempts).pipe(Effect.provide(ControlLayer(env.CONTROL))));
      log("error", "feed.dlq-recorded", { inboxId: msg.body.inboxId, subscriptionId: msg.body.subscriptionId, attempts: msg.attempts });
      msg.ack();
    }
    return;
  }
  for (const msg of batch.messages) {
    try {
      await fetchOne(msg.body, env);
      msg.ack();
    } catch (error) {
      log("error", "feed.fetch-failed", {
        inboxId: msg.body.inboxId, subscriptionId: msg.body.subscriptionId, attempts: msg.attempts, error: loggedError(error),
      });
      msg.retry({ delaySeconds: 60 });
    }
  }
};
