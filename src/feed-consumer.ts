/**
 * Feeds (ADR 0016): the scheduled run sends each due subscription to the
 * `feed-fetch` queue, and this consumer fetches it (`feed-fetch.ts`), parses
 * and normalises it (`feed-items.ts`) and hands the entries to the inbox
 * (`InboxDO.ingestFeedItems`), which delivers the new ones as feed items.
 * One subscription per message, so one slow or failing feed never delays
 * another or the mail path.
 */
import { Effect } from "effect";
import { STAGE_HOSTNAMES } from "../stages.ts";
import { ControlLayer, publishInboxQuota, recordDeadLetter } from "./control.ts";
import type { Env, FeedFetchMessage } from "./env.ts";
import { tooManyEntries } from "./feed-entries.ts";
import { type FetchFailure as FetchRefusal, type FetchOutcome, fetchFeed } from "./feed-fetch.ts";
import { type FeedItem, feedItemKey, parseFeedItems } from "./feed-items.ts";
import type { FeedErrorReasonV1 } from "./contract/provisioning.ts";
import { afterFailure, regularIntervalMs, retryAfterAt } from "./feed-schedule.ts";
import {
  customMailDomains, dueSubscriptions, type FetchableSubscription, fetchableSubscription, failureHistory, type FetchSuccess,
  markSubscriptionMoved, recordFetchFailure, recordFetchPostponed, recordFetchSuccess, recordGone, scheduleNextFetch,
  updateSubscriptionUrl,
} from "./feed-subscriptions.ts";
import { checkFeedUrl } from "./feed-url.ts";
import { type FeedIngestResult, type FeedItemInput, feedItemInput, inboxStub } from "./inbox-do.ts";
import { log, loggableUrl, loggedError } from "./log.ts";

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

const toInput = async (subscriptionId: string, item: FeedItem): Promise<FeedItemInput> =>
  feedItemInput(await feedItemKey(subscriptionId, item), item);

const feedCaps = (env: Env) => ({
  perFetch: env.FEED_LIMITS.itemsPerFetch,
  perDay: env.FEED_LIMITS.itemsPerSubscriptionPerDay,
  held: env.FEED_LIMITS.heldItemsPerSubscription,
});

/** Logs the held items a call dropped to stay within `heldItemsPerSubscription`: they are never delivered. */
const logHeldDropped = (inboxId: string, subscriptionId: string, result: FeedIngestResult) => {
  if (result.heldDropped > 0) log("warn", "feed.held-dropped", { inboxId, subscriptionId, itemsDropped: result.heldDropped });
};

/** Hosts no redirect may lead to, as for the URL Banquinha adds: every stage's, this stage's and every custom mail domain. */
const ownHosts = async (env: Env): Promise<ReadonlySet<string>> => {
  const domains = await Effect.runPromise(customMailDomains.pipe(Effect.provide(ControlLayer(env.CONTROL))));
  const hosts = [...STAGE_HOSTNAMES, env.MAIL_DOMAIN, env.AGENT_HOSTNAME, ...domains];
  return new Set(hosts.map((host) => host.toLowerCase().replace(/\.$/, "")));
};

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

/**
 * A fetch that ended without a usable answer (timeout, network error, a
 * redirect without a `Location`) or that we or Cloudflare refused: a failure
 * like any other, through `recordFailure`. A refusal also logs
 * `feed.refused`, which adds what was refused to `feed.fetch-error`.
 */
const recordRefusal = async (
  env: Env, inboxId: string, subscription: FetchableSubscription, failure: Omit<FetchRefusal, "kind">,
): Promise<void> => {
  const { reason, platformCode, urlRefusal } = failure;
  await recordFailure(env, inboxId, subscription, { reason, status: failure.status ?? null, retryAfter: null });
  if (reason === "timeout" || reason === "network_error" || reason === "http_status") return;
  const url = loggableUrl(failure.url);
  log("warn", "feed.refused", {
    inboxId, subscriptionId: subscription.id, reason,
    ...url === undefined ? {} : { url },
    ...platformCode === undefined ? {} : { platformCode },
    ...urlRefusal === undefined ? {} : { urlRefusal },
  });
};

/**
 * Whether the subscription can still deliver: read again after the fetch, so
 * one removed, paused or deleted while its host answered delivers nothing.
 */
const stillFetchable = async (env: Env, subscriptionId: string, inboxId: string): Promise<boolean> =>
  await Effect.runPromise(fetchableSubscription(subscriptionId, inboxId).pipe(Effect.provide(ControlLayer(env.CONTROL)))) !== undefined;

/** Fetches one subscription's feed and stores its new entries. */
const fetchOne = async (body: FeedFetchMessage, env: Env): Promise<void> => {
  const { subscriptionId, inboxId } = body;
  const control = ControlLayer(env.CONTROL);
  // Removed, paused or deleted since the scheduled run sent it: nothing to fetch.
  const subscription = await Effect.runPromise(fetchableSubscription(subscriptionId, inboxId).pipe(Effect.provide(control)));
  if (subscription === undefined) return;
  const limits = env.FEED_LIMITS;
  const own = await ownHosts(env);
  const outcome = await fetchFeed(subscription.url, {
    timeoutMs: limits.fetchTimeoutMs,
    maxBodyBytes: limits.maxBodyBytes,
    maxRedirects: limits.maxRedirects,
    checkUrl: (raw) => checkFeedUrl(raw, own, limits.urlMaxLength),
    etag: subscription.etag,
    lastModified: subscription.last_modified,
  });
  let feedUrl = subscription.url;
  if (outcome.permanentUrl !== undefined
    && await Effect.runPromise(updateSubscriptionUrl(subscriptionId, outcome.permanentUrl).pipe(Effect.provide(control)))) {
    feedUrl = outcome.permanentUrl;
  }
  if (outcome.kind === "moved") {
    if (await Effect.runPromise(markSubscriptionMoved(subscriptionId, Date.now(), outcome.to).pipe(Effect.provide(control)))) {
      log("info", "feed.moved", { inboxId, subscriptionId, url: loggableUrl(feedUrl)!, movedTo: loggableUrl(outcome.to)! });
    }
    return;
  }
  if (outcome.kind === "failed") {
    await recordRefusal(env, inboxId, subscription, outcome);
    return;
  }
  if (outcome.kind !== "ok") {
    await recordAnswer(env, inboxId, subscription, outcome);
    return;
  }
  if (tooManyEntries(outcome.body, limits.maxEntries)) {
    await recordRefusal(env, inboxId, subscription, { reason: "too_many_entries", url: outcome.url, status: 200 });
    return;
  }
  const parsed = await parseFeedItems(outcome.body, outcome.url);
  if (!parsed.ok) {
    await recordFailure(env, inboxId, subscription, { reason: parsed.reason, status: outcome.status, retryAfter: null });
    return;
  }
  const items: FeedItemInput[] = [];
  for (const item of parsed.items) items.push(await toInput(subscriptionId, item));
  if (!await stillFetchable(env, subscriptionId, inboxId)) return;
  const result = await inboxStub(env, inboxId).ingestFeedItems(
    { inboxId, subscriptionId, feedUrl, items, caps: feedCaps(env) },
    env.INGESTION_LIMITS.storageQuota,
  );
  await publishInboxQuota(env.CONTROL, inboxId, subscription.quota_revision, result.quota);
  logHeldDropped(inboxId, subscriptionId, result);
  if (result.postponed > 0) {
    // Not a success: the inbox had no room. The cron skips it while it is over quota.
    const now = Date.now();
    const nextFetchAt = now + regularIntervalMs(parsed.ttlMinutes, env.FEED_LIMITS);
    await Effect.runPromise(recordFetchPostponed(subscriptionId, { now, nextFetchAt }).pipe(Effect.provide(control)));
    log("info", "feed.postponed", {
      inboxId, subscriptionId, itemsNew: result.stored, itemsPostponed: result.postponed, itemsOverCap: result.overCap,
      itemsHeld: result.held,
    });
    return;
  }
  // Items held back wait in the inbox, so the validators stay: a later `304` still delivers them.
  await recordSuccess(env, subscriptionId, { etag: outcome.etag, lastModified: outcome.lastModified, ttlMinutes: parsed.ttlMinutes });
  log("info", "feed.fetched", {
    inboxId, subscriptionId, status: outcome.status, bytes: outcome.bytes, itemsNew: result.stored, itemsOverCap: result.overCap,
    itemsHeld: result.held,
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
    if (!await stillFetchable(env, subscriptionId, inboxId)) return;
    // Nothing new, but items held back by an earlier fetch may now have room.
    const result = await inboxStub(env, inboxId).releaseHeldFeedItems(
      { inboxId, subscriptionId, feedUrl: subscription.url, caps: feedCaps(env) }, env.INGESTION_LIMITS.storageQuota,
    );
    await publishInboxQuota(env.CONTROL, inboxId, subscription.quota_revision, result.quota);
    logHeldDropped(inboxId, subscriptionId, result);
    // A 304 may update the validators; a missing one keeps the last.
    await recordSuccess(env, subscriptionId, {
      etag: outcome.etag ?? subscription.etag, lastModified: outcome.lastModified ?? subscription.last_modified,
      ttlMinutes: subscription.ttl_minutes,
    });
    log("info", "feed.fetched", {
      inboxId, subscriptionId, status: 304, bytes: 0, itemsNew: result.stored, itemsOverCap: 0, itemsHeld: result.held,
    });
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
