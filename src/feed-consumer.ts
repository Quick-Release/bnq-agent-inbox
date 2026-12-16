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
import { fetchFeed } from "./feed-fetch.ts";
import { type FeedItem, feedItemKey, parseFeedItems } from "./feed-items.ts";
import {
  dueSubscriptions, fetchableSubscription, recordFetchPostponed, recordFetchSuccess, scheduleNextFetch,
} from "./feed-subscriptions.ts";
import { type FeedItemInput, inboxStub } from "./inbox-do.ts";
import { log, loggedError } from "./log.ts";
import { MAX_STORED_TEXT_BYTES, utf8Prefix } from "./text.ts";
import { MINUTE_MS } from "./time.ts";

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
  const nextFetchAt = now + env.FEED_LIMITS.defaultIntervalMinutes * MINUTE_MS;
  await Effect.runPromise(scheduleNextFetch(due.map(({ id }) => id), nextFetchAt).pipe(Effect.provide(control)));
  return due.length;
};

const toInput = async (subscriptionId: string, item: FeedItem): Promise<FeedItemInput | undefined> => {
  const key = await feedItemKey(subscriptionId, item);
  if (key === undefined) return undefined;
  const bodyText = item.text === null ? null : utf8Prefix(item.text, MAX_STORED_TEXT_BYTES);
  return { key, item, bodyText, textTruncated: bodyText !== item.text };
};

/** Fetches one subscription's feed and stores its new entries. */
const fetchOne = async (body: FeedFetchMessage, env: Env): Promise<void> => {
  const { subscriptionId, inboxId } = body;
  const control = ControlLayer(env.CONTROL);
  // Removed, paused or deleted since the scheduled run sent it: nothing to fetch.
  const subscription = await Effect.runPromise(fetchableSubscription(subscriptionId, inboxId).pipe(Effect.provide(control)));
  if (subscription === undefined) return;
  const outcome = await fetchFeed(subscription.url, { timeoutMs: env.FEED_LIMITS.fetchTimeoutMs });
  if (outcome.kind !== "ok") {
    log("info", "feed.fetched", { inboxId, subscriptionId, status: outcome.status, bytes: 0, itemsNew: 0 });
    return;
  }
  const parsed = await parseFeedItems(outcome.body, outcome.url);
  if (!parsed.ok) {
    log("info", "feed.fetched", { inboxId, subscriptionId, status: outcome.status, bytes: outcome.bytes, itemsNew: 0 });
    return;
  }
  const items: FeedItemInput[] = [];
  for (const item of parsed.items) {
    const input = await toInput(subscriptionId, item);
    if (input !== undefined) items.push(input);
  }
  const result = await inboxStub(env, inboxId).ingestFeedItems(
    { inboxId, subscriptionId, feedUrl: subscription.url, items },
    env.INGESTION_LIMITS.storageQuota,
  );
  await publishInboxQuota(env.CONTROL, inboxId, subscription.quota_revision, result.quota);
  if (result.postponed > 0) {
    // Not a success: what the feed answered is not all stored, so nothing
    // here may make a later fetch skip it (a conditional request's validators,
    // for one). The cron skips the inbox while it is over quota.
    await Effect.runPromise(recordFetchPostponed(subscriptionId, Date.now()).pipe(Effect.provide(control)));
    log("info", "feed.postponed", { inboxId, subscriptionId, itemsNew: result.stored, itemsPostponed: result.postponed });
    return;
  }
  await Effect.runPromise(recordFetchSuccess(subscriptionId, Date.now()).pipe(Effect.provide(control)));
  log("info", "feed.fetched", { inboxId, subscriptionId, status: outcome.status, bytes: outcome.bytes, itemsNew: result.stored });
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
