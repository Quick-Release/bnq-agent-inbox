/**
 * Polite feed polling and feed subscription status (ADR 0014, ticket #198),
 * through the Worker's `scheduled()` and `queue()` handlers against the fake
 * feed host (seam A), read back through `listFeedSubscriptions` (seam 1).
 * The fetch clock is the system clock, set with `vi.setSystemTime`.
 */
import { createExecutionContext, createMessageBatch, createScheduledController, env, getQueueResult, waitOnExecutionContext } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FeedSubscriptionV1 } from "../src/contract/provisioning.ts";
import type { Env, FeedFetchMessage } from "../src/env.ts";
import worker from "../src/index.ts";
import { HOUR_MS, MINUTE_MS } from "../src/time.ts";
import { readableInbox } from "./agent-mail-helpers.ts";
import { freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { feedRequests, freshFeedHost, type RssEntry, RSS_HEADERS, rssFeed, scriptFeed } from "./feed-host.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const DAY_MS = 24 * HOUR_MS;
const T0 = Date.parse("2026-12-16T08:00:00Z");

const subscribedInbox = async () => {
  const setup = await readableInbox();
  const url = `https://${freshFeedHost()}/feed.xml`;
  const { subscription } = ok(await setup.org.addFeedSubscription(setup.inbox.id, url));
  const subscriptionId = subscription.subscriptionId;
  const status = async (): Promise<FeedSubscriptionV1> => {
    const { subscriptions } = ok(await setup.org.listFeedSubscriptions(setup.inbox.id));
    return subscriptions.find((s) => s.subscriptionId === subscriptionId)!;
  };
  return { ...setup, url, subscriptionId, status };
};

/** Whether the scheduled run at `at` sends this subscription to the feed-fetch queue. */
const sentAt = async (subscriptionId: string, at: number) => {
  const sent: FeedFetchMessage[] = [];
  const feedFetch = {
    sendBatch: async (messages: ReadonlyArray<{ body: FeedFetchMessage }>) => void sent.push(...messages.map(({ body }) => body)),
  } as unknown as Queue<FeedFetchMessage>;
  await worker.scheduled(createScheduledController({ scheduledTime: at }), { ...env, FEED_FETCH: feedFetch });
  return sent.some((message) => message.subscriptionId === subscriptionId);
};

/** The queue handler fetches the subscription at `at`, as the queue would deliver its message. */
const fetchAt = async (body: FeedFetchMessage, at: number, testEnv: Env = env) => {
  vi.setSystemTime(at);
  const batch = createMessageBatch<FeedFetchMessage>(env.FEED_FETCH_QUEUE, [{ id: crypto.randomUUID(), timestamp: new Date(at), attempts: 1, body }]);
  const ctx = createExecutionContext();
  await worker.queue(batch, testEnv);
  await waitOnExecutionContext(ctx);
  expect(await getQueueResult(batch, ctx)).toMatchObject({ explicitAcks: [expect.any(String)], retryMessages: [] });
};

/** Due at exactly `at`: the scheduled run does not send it a minute before, and sends it at `at`. */
const expectDueAt = async (subscriptionId: string, at: number) => {
  expect(await sentAt(subscriptionId, at - MINUTE_MS)).toBe(false);
  expect(await sentAt(subscriptionId, at)).toBe(true);
};

const listMessages = async (token: string, inboxId: string) =>
  ((await (await exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }))).json()) as { messages: unknown[] }).messages;

const ENTRIES: ReadonlyArray<RssEntry> = [{ guid: "post-1", title: "Old post", html: "<p>One</p>" }];

const events = (spy: { readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> } }, event: string, subscriptionId: string) =>
  spy.mock.calls.map(([entry]) => entry as Record<string, unknown>)
    .filter((entry) => entry["event"] === event && entry["subscriptionId"] === subscriptionId);

describe("conditional requests", () => {
  it("sends the last ETag and Last-Modified back, and a 304 stores nothing", async () => {
    const { inbox, reader, url, subscriptionId, status } = await subscribedInbox();
    const message = { subscriptionId, inboxId: inbox.id };
    const lastModified = "Tue, 15 Dec 2026 10:00:00 GMT";
    await scriptFeed(url, { status: 200, headers: { ...RSS_HEADERS, etag: "\"v1\"", "last-modified": lastModified }, body: rssFeed("Blog", ENTRIES) });
    await fetchAt(message, T0);

    await scriptFeed(url, { status: 304, headers: { etag: "\"v1\"" } });
    const info = vi.spyOn(console, "info");
    await fetchAt(message, T0 + HOUR_MS);

    const [first, second] = await feedRequests(url);
    expect(first?.headers["if-none-match"]).toBeUndefined();
    expect(second?.headers["if-none-match"]).toBe("\"v1\"");
    expect(second?.headers["if-modified-since"]).toBe(lastModified);
    expect(await listMessages(reader.token, inbox.id)).toEqual([]);
    expect(await status()).toMatchObject({ status: "active", lastFetchedAt: T0 + HOUR_MS, lastSuccessAt: T0 + HOUR_MS, lastError: null });
    expect(events(info, "feed.fetched", subscriptionId)).toEqual([
      { event: "feed.fetched", inboxId: inbox.id, subscriptionId, status: 304, bytes: 0, itemsNew: 0, itemsOverCap: 0, itemsHeld: 0 },
    ]);
    // The validators survive a 304 that repeats them, and stay for the next request.
    await fetchAt(message, T0 + 2 * HOUR_MS);
    expect((await feedRequests(url))[2]?.headers["if-modified-since"]).toBe(lastModified);
  });
});

/** An RSS feed that asks for `ttl` minutes between fetches. */
const withTtl = (ttl: number) => rssFeed("Blog", ENTRIES).replace("<description>Test feed</description>", `<description>Test feed</description>\n    <ttl>${ttl}</ttl>`);

describe("when a subscription is due again", () => {
  it("waits the 60-minute default after a fetch", async () => {
    const { inbox, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", ENTRIES) });
    await fetchAt({ subscriptionId, inboxId: inbox.id }, T0);
    await expectDueAt(subscriptionId, T0 + 60 * MINUTE_MS);
  });

  it("never comes back before the 15-minute floor, whatever the default", async () => {
    const { inbox, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", ENTRIES) });
    await fetchAt({ subscriptionId, inboxId: inbox.id }, T0, { ...env, FEED_LIMITS: { ...env.FEED_LIMITS, defaultIntervalMinutes: 5 } });
    await expectDueAt(subscriptionId, T0 + 15 * MINUTE_MS);
  });

  it("waits at least the feed's ttl, also after a 304", async () => {
    const { inbox, url, subscriptionId } = await subscribedInbox();
    const message = { subscriptionId, inboxId: inbox.id };
    await scriptFeed(url, { status: 200, headers: { ...RSS_HEADERS, etag: "\"a\"" }, body: withTtl(180) });
    await fetchAt(message, T0);
    await expectDueAt(subscriptionId, T0 + 180 * MINUTE_MS);

    await scriptFeed(url, { status: 304 });
    await fetchAt(message, T0 + 180 * MINUTE_MS);
    await expectDueAt(subscriptionId, T0 + 360 * MINUTE_MS);
  });

  it("caps the ttl at 24 hours", async () => {
    const { inbox, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: withTtl(7 * 24 * 60) });
    await fetchAt({ subscriptionId, inboxId: inbox.id }, T0);
    await expectDueAt(subscriptionId, T0 + DAY_MS);
  });
});

describe("Retry-After", () => {
  it.each([
    ["delay seconds", () => String(4 * 3600), 4 * HOUR_MS],
    ["an HTTP date", (at: number) => new Date(at + 5 * HOUR_MS).toUTCString(), 5 * HOUR_MS],
  ] as const)("postpones the next fetch on a 429 or 503 (%s)", async (_, header: (at: number) => string, wait) => {
    for (const status of [429, 503]) {
      const { inbox, url, subscriptionId, status: read } = await subscribedInbox();
      await scriptFeed(url, { status, headers: { "retry-after": header(T0) } });
      await fetchAt({ subscriptionId, inboxId: inbox.id }, T0);
      await expectDueAt(subscriptionId, T0 + wait);
      expect(await read()).toMatchObject({ status: "active", lastFetchedAt: T0, lastSuccessAt: null, lastError: "rate_limited" });
    }
  });

  it("holds even when the fetch ends before the scheduled run finishes sending", async () => {
    const { url, subscriptionId } = await subscribedInbox();
    const at = Date.now() + HOUR_MS;
    await scriptFeed(url, { status: 429, headers: { "retry-after": String(4 * 3600) } });
    // A queue so fast that the consumer runs inside the scheduled run's send.
    const feedFetch = {
      sendBatch: async (messages: ReadonlyArray<{ body: FeedFetchMessage }>) => {
        for (const { body } of messages.filter((m) => m.body.subscriptionId === subscriptionId)) await fetchAt(body, at);
      },
    } as unknown as Queue<FeedFetchMessage>;
    await worker.scheduled(createScheduledController({ scheduledTime: at }), { ...env, FEED_FETCH: feedFetch });
    expect(await feedRequests(url)).toHaveLength(1);
    await expectDueAt(subscriptionId, at + 4 * HOUR_MS);
  });

  it("waits at most 24 hours, whatever it asks", async () => {
    const { inbox, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 503, headers: { "retry-after": String(365 * 24 * 3600) } });
    await fetchAt({ subscriptionId, inboxId: inbox.id }, T0);
    await expectDueAt(subscriptionId, T0 + DAY_MS);
  });

  it("is never sooner than the backoff", async () => {
    const { inbox, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 429, headers: { "retry-after": "30" } });
    await fetchAt({ subscriptionId, inboxId: inbox.id }, T0);
    await expectDueAt(subscriptionId, T0 + HOUR_MS);
  });
});

describe("feed subscription status", () => {
  it("410 Gone: gone, and never fetched again", async () => {
    const { inbox, url, subscriptionId, status } = await subscribedInbox();
    const message = { subscriptionId, inboxId: inbox.id };
    const info = vi.spyOn(console, "info");
    await scriptFeed(url, { status: 410 });
    await fetchAt(message, T0);

    expect(await status()).toMatchObject({ status: "gone", lastFetchedAt: T0, lastSuccessAt: null, lastError: "http_status" });
    expect(events(info, "feed.gone", subscriptionId)).toEqual([{ event: "feed.gone", inboxId: inbox.id, subscriptionId }]);
    expect(await sentAt(subscriptionId, T0 + 30 * DAY_MS)).toBe(false);
    // A message already queued fetches nothing.
    await fetchAt(message, T0 + HOUR_MS);
    expect(await feedRequests(url)).toHaveLength(1);
  });

  it("backs off exponentially, turns failing after 5 failures in a row, and recovers to active", async () => {
    const { inbox, url, subscriptionId, status } = await subscribedInbox();
    const message = { subscriptionId, inboxId: inbox.id };
    const warn = vi.spyOn(console, "warn");
    const info = vi.spyOn(console, "info");
    await scriptFeed(url, { status: 500 });

    let at = T0;
    for (const wait of [1, 2, 4, 8]) {
      await fetchAt(message, at);
      expect(await status()).toMatchObject({ status: "active", lastError: "http_status", lastFetchedAt: at });
      at += wait * HOUR_MS;
      await expectDueAt(subscriptionId, at);
    }
    await fetchAt(message, at);
    expect(await status()).toMatchObject({ status: "failing", lastError: "http_status", lastSuccessAt: null });
    expect(events(warn, "feed.failing", subscriptionId)).toEqual([
      { event: "feed.failing", inboxId: inbox.id, subscriptionId, reason: "http_status", consecutiveFailures: 5 },
    ]);
    expect(events(info, "feed.fetch-error", subscriptionId)).toHaveLength(5);
    expect(events(info, "feed.fetch-error", subscriptionId)[0]).toEqual({
      event: "feed.fetch-error", inboxId: inbox.id, subscriptionId, status: 500, reason: "http_status", consecutiveFailures: 1,
    });
    // Still fetched, at most a day apart; failing again is not logged again.
    at += 16 * HOUR_MS;
    await expectDueAt(subscriptionId, at);
    await fetchAt(message, at);
    at += DAY_MS;
    await expectDueAt(subscriptionId, at);
    expect(events(warn, "feed.failing", subscriptionId)).toHaveLength(1);

    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", ENTRIES) });
    await fetchAt(message, at);
    expect(await status()).toMatchObject({ status: "active", lastFetchedAt: at, lastSuccessAt: at, lastError: null });
    // The backoff starts over.
    await expectDueAt(subscriptionId, at + HOUR_MS);
  });

  it("turns disabled after 3 days of failures, and is no longer fetched", async () => {
    const { inbox, url, subscriptionId, status } = await subscribedInbox();
    const message = { subscriptionId, inboxId: inbox.id };
    const warn = vi.spyOn(console, "warn");
    await scriptFeed(url, { status: 502 });
    await fetchAt(message, T0);
    await fetchAt(message, T0 + 3 * DAY_MS - MINUTE_MS);
    expect(await status()).toMatchObject({ status: "active" });
    await fetchAt(message, T0 + 3 * DAY_MS);

    expect(await status()).toMatchObject({ status: "disabled", lastFetchedAt: T0 + 3 * DAY_MS, lastError: "http_status" });
    expect(events(warn, "feed.disabled", subscriptionId)).toEqual([{
      event: "feed.disabled", inboxId: inbox.id, subscriptionId, reason: "http_status", consecutiveFailures: 3, firstFailureAt: T0,
    }]);
    expect(await sentAt(subscriptionId, T0 + 30 * DAY_MS)).toBe(false);
  });

  it("a success in between starts the 3 days over", async () => {
    const { inbox, url, subscriptionId, status } = await subscribedInbox();
    const message = { subscriptionId, inboxId: inbox.id };
    await scriptFeed(url, { status: 500 });
    await fetchAt(message, T0);
    await scriptFeed(url, { status: 304 });
    await fetchAt(message, T0 + DAY_MS);
    await scriptFeed(url, { status: 500 });
    await fetchAt(message, T0 + 2 * DAY_MS);
    await fetchAt(message, T0 + 3 * DAY_MS);
    expect(await status()).toMatchObject({ status: "active", lastSuccessAt: T0 + DAY_MS });
  });

  it("counts a body that is no feed and a timeout as failures with their reason", async () => {
    const cases = [
      [{ status: 200, headers: RSS_HEADERS, body: "<html>not a feed</html>" }, "invalid_feed", 200],
      [{ status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", ENTRIES), delayMs: 500 }, "timeout", null],
    ] as const;
    for (const [script, reason, answered] of cases) {
      const { inbox, url, subscriptionId, status } = await subscribedInbox();
      const info = vi.spyOn(console, "info");
      await scriptFeed(url, script);
      await fetchAt({ subscriptionId, inboxId: inbox.id }, T0, { ...env, FEED_LIMITS: { ...env.FEED_LIMITS, fetchTimeoutMs: 100 } });
      expect(await status()).toMatchObject({ status: "active", lastFetchedAt: T0, lastError: reason });
      expect(events(info, "feed.fetch-error", subscriptionId)).toEqual([
        { event: "feed.fetch-error", inboxId: inbox.id, subscriptionId, status: answered, reason, consecutiveFailures: 1 },
      ]);
      await expectDueAt(subscriptionId, T0 + HOUR_MS);
    }
  });
});
