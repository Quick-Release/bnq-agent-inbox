/**
 * Safe feed fetching (ADR 0014, spike 0009, ticket #199): redirects checked
 * hop by hop, Cloudflare's own refusals told apart from the host's answers,
 * the body and entry caps, the deadline. Driven through the Worker's
 * `queue()` handler against the fake feed host (seam A).
 */
import { createExecutionContext, createMessageBatch, env, getQueueResult, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FeedSubscriptionV1 } from "../src/contract/provisioning.ts";
import type { Env, FeedFetchMessage } from "../src/env.ts";
import { countFeedEntries } from "../src/feed-entries.ts";
import worker from "../src/index.ts";
import { readableInbox } from "./agent-mail-helpers.ts";
import { ok } from "./agent-test-helpers.ts";
import { feedRequests, freshFeedHost, type RssEntry, RSS_HEADERS, rssFeed, scriptFeed } from "./feed-host.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const ENTRIES: ReadonlyArray<RssEntry> = [{ guid: "post-1", title: "Post one", html: "<p>One</p>" }];
const FEED = { status: 200, headers: RSS_HEADERS, body: rssFeed("Safe Blog", ENTRIES) } as const;

/** An inbox following a feed on a host of its own. */
const subscribedInbox = async (path = "/feed.xml") => {
  const setup = await readableInbox();
  const host = freshFeedHost();
  const url = `https://${host}${path}`;
  const { subscription } = ok(await setup.org.addFeedSubscription(setup.inbox.id, url));
  const message: FeedFetchMessage = { subscriptionId: subscription.subscriptionId, inboxId: setup.inbox.id };
  const view = async (): Promise<FeedSubscriptionV1> => {
    const { subscriptions } = ok(await setup.org.listFeedSubscriptions(setup.inbox.id));
    return subscriptions.find(({ subscriptionId }) => subscriptionId === message.subscriptionId)!;
  };
  return { ...setup, host, url, message, view, subscriptionId: subscription.subscriptionId };
};

/** Delivers one feed-fetch message to the queue handler and expects it acknowledged. */
const consumeFeed = async (body: FeedFetchMessage, limits: Partial<Env["FEED_LIMITS"]> = {}) => {
  const batch = createMessageBatch<FeedFetchMessage>(env.FEED_FETCH_QUEUE, [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body }]);
  const ctx = createExecutionContext();
  const testEnv: Env = { ...env, FEED_LIMITS: { ...env.FEED_LIMITS, ...limits } };
  await worker.queue(batch, testEnv);
  await waitOnExecutionContext(ctx);
  await expect(getQueueResult(batch, ctx)).resolves.toMatchObject({ explicitAcks: [expect.any(String)], retryMessages: [] });
};

const failures = async (subscriptionId: string) =>
  (await env.CONTROL.prepare("SELECT consecutive_failures AS n FROM feed_subscriptions WHERE id = ?").bind(subscriptionId).first<{ n: number }>())?.n;

type Spy = { readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> } };
const eventsOf = (spy: Spy, event: string, subscriptionId: string) =>
  spy.mock.calls.map(([entry]) => entry as Record<string, unknown>)
    .filter((entry) => entry["event"] === event && entry["subscriptionId"] === subscriptionId);

const redirect = (status: number, location: string) => ({ status, headers: { location } });

describe("redirects", () => {
  it("follows a temporary redirect for this fetch only and reads the feed from where it led", async () => {
    const { url, host, message, view } = await subscribedInbox();
    const elsewhere = `https://${freshFeedHost("cdn")}/feed.xml`;
    await scriptFeed(url, redirect(302, `https://${host}/tmp.xml`));
    await scriptFeed(`https://${host}/tmp.xml`, redirect(307, elsewhere));
    await scriptFeed(elsewhere, FEED);

    await consumeFeed(message);
    expect(await view()).toMatchObject({ url, status: "active", lastError: null, lastSuccessAt: expect.any(Number) });
    expect(await feedRequests(elsewhere)).toHaveLength(1);
  });

  it("adopts a permanent redirect within the host, and fetches the new URL next time", async () => {
    const { url, host, message, view } = await subscribedInbox();
    const moved = `https://${host}/new/feed.xml`;
    await scriptFeed(url, redirect(301, "/new/feed.xml"));
    await scriptFeed(moved, FEED);

    await consumeFeed(message);
    expect(await view()).toMatchObject({ url: moved, status: "active", lastSuccessAt: expect.any(Number) });
    await consumeFeed(message);
    expect(await feedRequests(url)).toHaveLength(1);
    expect(await feedRequests(moved)).toHaveLength(2);
  });

  it("sets a permanent redirect to another host `moved`, without fetching it, and logs it without the query", async () => {
    const info = vi.spyOn(console, "info");
    const { url, message, view, subscriptionId } = await subscribedInbox("/feed.xml?key=secret");
    const target = `https://${freshFeedHost("new-home")}/feed.xml?token=hunter2`;
    await scriptFeed(url, redirect(308, target));

    await consumeFeed(message);
    const subscription = await view();
    expect(subscription).toMatchObject({ url, status: "moved", movedTo: target });
    expect(await feedRequests(target)).toEqual([]);
    expect(eventsOf(info, "feed.moved", subscriptionId)).toEqual([{
      event: "feed.moved", inboxId: subscription.inboxId, subscriptionId,
      url: url.replace("?key=secret", ""), movedTo: target.replace("?token=hunter2", ""),
    }]);

    // No longer fetched: a late queue message finds nothing to fetch.
    await consumeFeed(message);
    expect(await feedRequests(url)).toHaveLength(1);
  });

  it("follows a permanent redirect to another host when a temporary one came first", async () => {
    const { url, host, message, view } = await subscribedInbox();
    const other = `https://${freshFeedHost("other")}/feed.xml`;
    await scriptFeed(url, redirect(302, `https://${host}/tmp.xml`));
    await scriptFeed(`https://${host}/tmp.xml`, redirect(301, other));
    await scriptFeed(other, FEED);

    await consumeFeed(message);
    expect(await view()).toMatchObject({ url, status: "active", lastError: null });
  });

  it.each([
    ["an IPv4 literal", "https://10.0.0.1/feed.xml?token=secret", "ip_address"],
    ["an IPv6 literal", "https://[::1]/feed.xml", "ip_address"],
    ["localhost", "https://localhost/feed.xml", "local_host"],
    ["one of our domains", "https://example.test/feed.xml", "own_domain"],
    ["the agent host", "https://agents.example.test/x", "own_domain"],
    ["plain http", "http://cdn.example.com/feed.xml", "scheme"],
  ])("refuses a hop to %s and counts it as a failure", async (_name, target, refusal) => {
    const warn = vi.spyOn(console, "warn");
    const { url, message, view, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, redirect(302, target));

    await consumeFeed(message);
    expect(await view()).toMatchObject({ url, status: "active", lastError: "redirect_refused", lastFetchedAt: expect.any(Number) });
    expect(await failures(subscriptionId)).toBe(1);
    expect(await feedRequests(target)).toEqual([]);
    expect(eventsOf(warn, "feed.refused", subscriptionId)).toEqual([
      // Logged without its query.
      expect.objectContaining({ reason: "redirect_refused", urlRefusal: refusal, url: target.split("?")[0] }),
    ]);
  });

  it("refuses the stored URL once it names a custom mail domain registered since, without fetching it", async () => {
    const warn = vi.spyOn(console, "warn");
    const { url, host, message, view, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, FEED);
    await env.CONTROL.prepare("INSERT INTO mail_domains (domain, organization_id, zone_id, verified_at, enabled) VALUES (?, ?, 'test-zone', ?, 1)")
      .bind(host, crypto.randomUUID(), Date.now()).run();

    await consumeFeed(message);
    expect(await view()).toMatchObject({ url, status: "active", lastError: "url_refused" });
    expect(await failures(subscriptionId)).toBe(1);
    expect(await feedRequests(url)).toEqual([]);
    expect(eventsOf(warn, "feed.refused", subscriptionId)).toEqual([
      expect.objectContaining({ reason: "url_refused", urlRefusal: "own_domain", url }),
    ]);
  });

  it("follows five hops and refuses a sixth", async () => {
    const { url, host, message, view, subscriptionId } = await subscribedInbox();
    const hop = (n: number) => `https://${host}/hop/${n}`;
    await scriptFeed(url, redirect(302, hop(1)));
    for (let n = 1; n < 5; n++) await scriptFeed(hop(n), redirect(302, hop(n + 1)));
    await scriptFeed(hop(5), FEED);
    await consumeFeed(message);
    expect(await view()).toMatchObject({ lastError: null, lastSuccessAt: expect.any(Number) });

    await scriptFeed(hop(5), redirect(302, hop(6)));
    await scriptFeed(hop(6), FEED);
    await consumeFeed(message);
    expect(await view()).toMatchObject({ status: "active", lastError: "too_many_redirects" });
    expect(await feedRequests(hop(6))).toEqual([]);
    expect(await failures(subscriptionId)).toBe(1);
  });
});

describe("Cloudflare's own refusals", () => {
  it.each([
    [530, 1016],
    [403, 1002],
    [403, 1003],
  ])("counts %i with error code %i as a fetch failure, never the host's answer", async (status, code) => {
    const warn = vi.spyOn(console, "warn");
    const info = vi.spyOn(console, "info");
    const { url, message, view, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status, headers: { server: "cloudflare", "content-type": "text/plain" }, body: `error code: ${code}` });

    await consumeFeed(message);
    expect(await view()).toMatchObject({ lastError: "platform_refused" });
    expect(await failures(subscriptionId)).toBe(1);
    expect(eventsOf(warn, "feed.refused", subscriptionId)).toEqual([
      expect.objectContaining({ reason: "platform_refused", platformCode: code }),
    ]);
    expect(eventsOf(info, "feed.fetched", subscriptionId)).toEqual([]);
  });

  it("refuses a hop whose redirect Cloudflare refuses, at that hop", async () => {
    const warn = vi.spyOn(console, "warn");
    const { url, host, message, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, redirect(302, `https://${host}/private`));
    await scriptFeed(`https://${host}/private`, { status: 530, body: "error code: 1016\n" });

    await consumeFeed(message);
    expect(eventsOf(warn, "feed.refused", subscriptionId)).toEqual([
      expect.objectContaining({ reason: "platform_refused", platformCode: 1016, url: `https://${host}/private` }),
    ]);
  });

  it("times out a refusal whose body stalls", async () => {
    const { url, message, view } = await subscribedInbox();
    await scriptFeed(url, { status: 530, drip: { fill: "x", chunks: 1, intervalMs: 2_000 } });

    await consumeFeed(message, { fetchTimeoutMs: 200 });
    expect(await view()).toMatchObject({ lastError: "timeout" });
  });

  it("treats a 403 or 530 with any other body as the host's own answer", async () => {
    const info = vi.spyOn(console, "info");
    const { url, message, view, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 403, body: "error code: 1020" });

    await consumeFeed(message);
    expect(await view()).toMatchObject({ lastError: "http_status" });
    expect(eventsOf(info, "feed.fetch-error", subscriptionId)).toEqual([expect.objectContaining({ status: 403, reason: "http_status" })]);
  });
});

describe("caps", () => {
  it("abandons a body past 2 MiB without reading it whole", async () => {
    const warn = vi.spyOn(console, "warn");
    const { url, message, view, subscriptionId } = await subscribedInbox();
    // 16 MiB over 6.4 s: a fetcher that read it whole would hit the 3 s deadline first.
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, drip: { fill: "<item><title>x</title></item>", chunks: 256, intervalMs: 25 } });

    await consumeFeed(message, { fetchTimeoutMs: 3_000 });
    expect(await view()).toMatchObject({ lastError: "too_large", lastSuccessAt: null });
    expect(eventsOf(warn, "feed.refused", subscriptionId)).toEqual([expect.objectContaining({ reason: "too_large" })]);
  });

  it("refuses a body whose declared length is over the cap", async () => {
    const { url, message, view } = await subscribedInbox();
    await scriptFeed(url, { status: 200, headers: { ...RSS_HEADERS, "content-length": String(3 * 1024 * 1024) }, drip: { fill: "x", chunks: 1, intervalMs: 0 } });

    await consumeFeed(message);
    expect(await view()).toMatchObject({ lastError: "too_large" });
  });

  it("reads a body at the cap", async () => {
    const { url, message, view } = await subscribedInbox();
    const feed = rssFeed("Padded", ENTRIES);
    const body = `${feed}<!--${"x".repeat(2 * 1024 * 1024 - feed.length - 7)}-->`;
    expect(new TextEncoder().encode(body).byteLength).toBe(2 * 1024 * 1024);
    await scriptFeed(url, { ...FEED, body });

    await consumeFeed(message);
    expect(await view()).toMatchObject({ lastError: null, lastSuccessAt: expect.any(Number) });
  });

  it("refuses a feed with more than 1,000 entries before parsing, and reads one with 1,000", async () => {
    const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ guid: `g${i}`, title: `t${i}` }));
    const { url, message, view, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { ...FEED, body: rssFeed("Many", entries(1_000)) });
    await consumeFeed(message);
    expect(await view()).toMatchObject({ lastError: null, lastSuccessAt: expect.any(Number) });

    await scriptFeed(url, { ...FEED, body: rssFeed("Too many", entries(1_001)) });
    await consumeFeed(message);
    expect(await view()).toMatchObject({ lastError: "too_many_entries" });
    expect(await failures(subscriptionId)).toBe(1);
  });

  it("times out a hung host", async () => {
    const info = vi.spyOn(console, "info");
    const warn = vi.spyOn(console, "warn");
    const { url, message, view, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { ...FEED, delayMs: 3_000 });

    await consumeFeed(message, { fetchTimeoutMs: 200 });
    expect(await view()).toMatchObject({ lastError: "timeout", lastSuccessAt: null });
    expect(await failures(subscriptionId)).toBe(1);
    // An ordinary failure (#198's event), not a refusal.
    expect(eventsOf(info, "feed.fetch-error", subscriptionId)).toEqual([
      expect.objectContaining({ reason: "timeout", status: null, consecutiveFailures: 1 }),
    ]);
    expect(eventsOf(warn, "feed.refused", subscriptionId)).toEqual([]);
  });

  it("times out a body that stalls", async () => {
    const { url, message, view } = await subscribedInbox();
    // Headers at once, then a body that drips for 2 s.
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, drip: { fill: "<!-- -->", chunks: 20, intervalMs: 100 } });

    await consumeFeed(message, { fetchTimeoutMs: 300 });
    expect(await view()).toMatchObject({ lastError: "timeout" });
  });
});

describe("the requests", () => {
  it("send the stored validators on every hop", async () => {
    const { url, host, message } = await subscribedInbox();
    const next = `https://${host}/next.xml`;
    await scriptFeed(url, redirect(302, next));
    await scriptFeed(next, { ...FEED, headers: { ...RSS_HEADERS, etag: '"v1"', "last-modified": "Wed, 16 Dec 2026 09:00:00 GMT" } });
    await consumeFeed(message);
    await scriptFeed(next, { status: 304 });
    await consumeFeed(message);

    for (const target of [url, next]) {
      expect((await feedRequests(target))[1]?.headers).toMatchObject({
        "if-none-match": '"v1"', "if-modified-since": "Wed, 16 Dec 2026 09:00:00 GMT",
      });
    }
  });

  it("carry the generic User-Agent and no cookies or credentials, on every hop", async () => {
    const { url, host, message } = await subscribedInbox();
    await scriptFeed(url, redirect(302, `https://${host}/next.xml`));
    await scriptFeed(`https://${host}/next.xml`, FEED);

    await consumeFeed(message);
    for (const target of [url, `https://${host}/next.xml`]) {
      const [request] = await feedRequests(target);
      expect(request?.method).toBe("GET");
      expect(request?.headers["user-agent"]).toBe("Mozilla/5.0 (compatible; FeedFetcher/1.0)");
      for (const header of ["cookie", "authorization", "proxy-authorization"]) expect(request?.headers).not.toHaveProperty(header);
    }
  });
});

describe("counting entries before parsing", () => {
  it("counts RSS items, Atom entries with or without a prefix, and JSON Feed items", () => {
    expect(countFeedEntries("<rss><channel><item><title/></item><item/></channel></rss>", 1_000)).toBe(2);
    expect(countFeedEntries('<feed><entry xml:lang="en"></entry><atom:entry></atom:entry><entryway/></feed>', 1_000)).toBe(2);
    expect(countFeedEntries(' {"items": [{"id": "1"}, {"id": "2"}, {}]}', 1_000)).toBe(3);
    expect(countFeedEntries("{not json", 1_000)).toBe(0);
  });

  it("stops counting past the limit", () => {
    expect(countFeedEntries("<item/>".repeat(50_000), 1_000)).toBe(1_001);
  });
});
