/**
 * The feeds tracer bullet (ADR 0016, ticket #197), end to end across the
 * seams: subscribe through the provisioning binding, run the Worker's
 * `scheduled()` and `queue()` handlers against the fake feed host (seam A),
 * then read as an agent over HTTP and MCP.
 */
import { createExecutionContext, createMessageBatch, createScheduledController, env, getQueueResult, waitOnExecutionContext } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env, FeedFetchMessage } from "../src/env.ts";
import worker from "../src/index.ts";
import { HOUR_MS } from "../src/time.ts";
import { deliverRaw, plainMail, readableInbox } from "./agent-mail-helpers.ts";
import { freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { feedRequests, freshFeedHost, type RssEntry, RSS_HEADERS, rssFeed, scriptFeed } from "./feed-host.ts";
import { onPreFeedsSchema } from "./inbox-schema-helpers.ts";
import atomFixture from "../spikes/feeds/local/fixtures/synthetic-xml-base.atom.xml?raw";
import jsonFeedFixture from "../spikes/feeds/local/fixtures/synthetic-jsonfeed-1.1.json?raw";
import billionLaughs from "../spikes/feeds/local/fixtures/attack-billion-laughs.rss.xml?raw";
import { callTool, mcpFetch, toolResult } from "./mcp-test-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** An agent-readable inbox following a feed on a host of its own. */
const subscribedInbox = async () => {
  const setup = await readableInbox();
  const url = `https://${freshFeedHost()}/feed.xml`;
  const { subscription } = ok(await setup.org.addFeedSubscription(setup.inbox.id, url));
  return { ...setup, url, subscriptionId: subscription.subscriptionId };
};

/** Runs the scheduled handler at `at`; returns what it sent to the feed-fetch queue. */
const runCron = async (at: number) => {
  const sent: FeedFetchMessage[] = [];
  const feedFetch = {
    send: async (body: FeedFetchMessage) => void sent.push(body),
    sendBatch: async (messages: ReadonlyArray<{ body: FeedFetchMessage }>) => void sent.push(...messages.map(({ body }) => body)),
  } as unknown as Queue<FeedFetchMessage>;
  const testEnv: Env = { ...env, FEED_FETCH: feedFetch };
  await worker.scheduled(createScheduledController({ scheduledTime: at }), testEnv);
  return sent;
};

/** Delivers one feed-fetch message to the queue handler, as the queue would. */
const consumeFeed = async (body: FeedFetchMessage, attempts = 1) => {
  const batch = createMessageBatch<FeedFetchMessage>(env.FEED_FETCH_QUEUE, [{ id: crypto.randomUUID(), timestamp: new Date(), attempts, body }]);
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  await waitOnExecutionContext(ctx);
  return getQueueResult(batch, ctx);
};

/** The cron's message for this subscription, consumed; fails when the cron did not send one. */
const cronAndFetch = async (subscriptionId: string, at: number) => {
  const mine = (await runCron(at)).filter((message) => message.subscriptionId === subscriptionId);
  expect(mine).toHaveLength(1);
  expect(await consumeFeed(mine[0]!)).toMatchObject({ explicitAcks: [expect.any(String)], retryMessages: [] });
  return mine[0]!;
};

const get = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() } }));

const listMessages = async (token: string, inboxId: string) =>
  (await (await get(token, `/v1/inboxes/${inboxId}/messages`)).json()) as { messages: Array<Record<string, unknown>> };

const OLD_ENTRIES: ReadonlyArray<RssEntry> = [
  { guid: "post-1", title: "Old post one", html: "<p>One</p>" },
  { guid: "post-2", title: "Old post two", html: "<p>Two</p>" },
];

const NEW_ENTRY: RssEntry = {
  guid: "post-3",
  title: "Launching the walrus API",
  link: "/2026/12/walrus",
  author: "Ada Writer",
  pubDate: "Wed, 16 Dec 2026 09:00:00 GMT",
  html: "\n  <h1>Walrus</h1><p>We launched the <b>walrus</b> API today.</p><script>alert(1)</script>",
};

const fetchedEvents = (info: { readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> } }, subscriptionId: string) =>
  info.mock.calls.map(([entry]) => entry as Record<string, unknown>)
    .filter((entry) => entry["event"] === "feed.fetched" && entry["subscriptionId"] === subscriptionId);

describe("a new blog post reaches the agent as a feed item", () => {
  it("delivers nothing on the first fetch and exactly the new entry on the next", async () => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    const info = vi.spyOn(console, "info");
    const now = Date.now();
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", OLD_ENTRIES) });

    await cronAndFetch(subscriptionId, now);
    expect((await listMessages(reader.token, inbox.id)).messages).toEqual([]);

    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", [NEW_ENTRY, ...OLD_ENTRIES]) });
    // Not due again before its interval.
    expect((await runCron(now + 60_000)).filter((message) => message.subscriptionId === subscriptionId)).toEqual([]);
    await cronAndFetch(subscriptionId, now + HOUR_MS + 60_000);

    const { messages } = await listMessages(reader.token, inbox.id);
    expect(messages).toHaveLength(1);
    const [summary] = messages;
    expect(summary).toEqual({
      id: expect.any(String),
      delivery_sequence: 1,
      delivered_at: expect.any(String),
      agent_state: "new",
      version: 0,
      labels: [],
      source: "feed_item",
      trust: "untrusted_sender_content",
      auth: null,
      feed: {
        subscription_id: subscriptionId,
        feed_url: url,
        fetched_over: "https",
        item_url: { value: new URL("/2026/12/walrus", url).href, flags: [] },
      },
      duplicate_of: null,
      size: expect.any(Number),
      unparsed: null,
      attachment_count: 0,
      has_risky_attachment: false,
      untrusted: {
        subject: { value: "Launching the walrus API", flags: [] },
        from: { name: "Ada Writer", address: "", flags: [] },
      },
    });

    const events = fetchedEvents(info, subscriptionId);
    expect(events).toEqual([
      { event: "feed.fetched", inboxId: inbox.id, subscriptionId, status: 200, bytes: expect.any(Number), itemsNew: 0, itemsOverCap: 0, itemsHeld: 0 },
      { event: "feed.fetched", inboxId: inbox.id, subscriptionId, status: 200, bytes: expect.any(Number), itemsNew: 1, itemsOverCap: 0, itemsHeld: 0 },
    ]);
    // A generic User-Agent and nothing that names the customer.
    const [request] = await feedRequests(url);
    expect(request?.headers["user-agent"]).toBe("Mozilla/5.0 (compatible; FeedFetcher/1.0)");
    expect(Object.keys(request?.headers ?? {})).not.toContain("cookie");
    expect(Object.keys(request?.headers ?? {})).not.toContain("authorization");
  });

  it("shows the feed item over HTTP and MCP, in messages_since and in search", async () => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", OLD_ENTRIES) });
    const now = Date.now();
    await cronAndFetch(subscriptionId, now);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", [NEW_ENTRY, ...OLD_ENTRIES]) });
    await cronAndFetch(subscriptionId, now + HOUR_MS + 60_000);
    const [{ id }] = (await listMessages(reader.token, inbox.id)).messages as [{ id: string }];

    const response = await get(reader.token, `/v1/inboxes/${inbox.id}/messages/${id}`);
    expect(response.status).toBe(200);
    const message = await response.json() as Record<string, unknown>;
    expect(message).toEqual({
      id,
      delivery_sequence: 1,
      delivered_at: expect.any(String),
      agent_state: "new",
      version: 0,
      labels: [],
      source: "feed_item",
      trust: "untrusted_sender_content",
      auth: null,
      feed: {
        subscription_id: subscriptionId,
        feed_url: url,
        fetched_over: "https",
        item_url: { value: new URL("/2026/12/walrus", url).href, flags: [] },
      },
      duplicate_of: null,
      size: expect.any(Number),
      unparsed: null,
      headers_truncated: [],
      hidden_nested_message: false,
      untrusted: {
        subject: { value: "Launching the walrus API", flags: [] },
        from: { name: "Ada Writer", address: "", flags: [] },
        to: [],
        cc: [],
        reply_to: [],
        date: { value: "Wed, 16 Dec 2026 09:00:00 GMT", parsed: "2026-12-16T09:00:00.000Z", flags: [] },
        message_id: null,
        in_reply_to: null,
        references: [],
        envelope_from: null,
        envelope_to: null,
        list_id: null,
        auto_submitted: null,
        text: {
          value: expect.stringMatching(/^Walrus\s+We launched the walrus API today\.\s*$/),
          source: "html_derived",
          offset: 0,
          returned_bytes: expect.any(Number),
          total_bytes: expect.any(Number),
          truncated: false,
          stored_truncated: false,
          flags: [],
        },
        enclosures: [],
      },
      attachments: [],
    });

    const tool = await toolResult(await mcpFetch(callTool("get_message", { inboxId: inbox.id, messageId: id }, { token: reader.token })));
    expect(tool).toEqual(message);

    const since = await toolResult(await mcpFetch(callTool("messages_since", { inboxId: inbox.id }, { token: reader.token })));
    expect(since.messages.map((summary: { id: string; source: string }) => [summary.id, summary.source])).toEqual([[id, "feed_item"]]);

    const found = await (await get(reader.token, `/v1/inboxes/${inbox.id}/search?q=walrus`)).json() as { messages: Array<{ id: string }> };
    expect(found.messages.map((summary) => summary.id)).toEqual([id]);
    const byAuthor = await (await get(reader.token, `/v1/inboxes/${inbox.id}/search?q=Ada`)).json() as { messages: Array<{ id: string }> };
    expect(byAuthor.messages.map((summary) => summary.id)).toEqual([id]);
  });

  it("stores nothing twice when the same queue message is delivered again", async () => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", OLD_ENTRIES) });
    const now = Date.now();
    await cronAndFetch(subscriptionId, now);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", [NEW_ENTRY, ...OLD_ENTRIES]) });
    const message = await cronAndFetch(subscriptionId, now + HOUR_MS + 60_000);

    expect(await consumeFeed(message, 2)).toMatchObject({ explicitAcks: [expect.any(String)], retryMessages: [] });
    const { messages } = await listMessages(reader.token, inbox.id);
    expect(messages).toHaveLength(1);
    const objects = await env.MAIL.list({ prefix: `${inbox.id}/` });
    expect(objects.objects.map(({ key }) => key)).toEqual([`${inbox.id}/${(messages[0] as { id: string }).id}/item.json`]);
  });

  it("keeps mail as inbound_email beside feed items, in one delivery sequence", async () => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "A mail", "Mail body"));
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", OLD_ENTRIES) });
    const now = Date.now();
    await cronAndFetch(subscriptionId, now);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", [NEW_ENTRY, ...OLD_ENTRIES]) });
    await cronAndFetch(subscriptionId, now + HOUR_MS + 60_000);

    const { messages } = await listMessages(reader.token, inbox.id);
    expect(messages.map((message) => [message["delivery_sequence"], message["source"], message["feed"]]))
      .toEqual([[2, "feed_item", expect.any(Object)], [1, "inbound_email", undefined]]);
    const mail = messages[1]!;
    expect(mail["auth"]).toMatchObject({ verdict: "dmarc_pass" });
    const read = await (await get(reader.token, `/v1/inboxes/${inbox.id}/messages/${mail["id"]}`)).json() as Record<string, unknown>;
    expect(read).toMatchObject({ source: "inbound_email", untrusted: { envelope_from: { value: expect.any(String) } } });
    expect(read).not.toHaveProperty("feed");
  });

  it("gives an inbox created before the feeds migration feed items after its first call", async () => {
    const setup = await onPreFeedsSchema(() => readableInbox());
    const mailId = await onPreFeedsSchema(() => deliverRaw(setup.inbox.address, plainMail(setup.inbox.address, "Old mail", "Kept")));
    const url = `https://${freshFeedHost()}/feed.xml`;
    const { subscription } = ok(await setup.org.addFeedSubscription(setup.inbox.id, url));
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", OLD_ENTRIES) });
    const now = Date.now();
    await cronAndFetch(subscription.subscriptionId, now);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", [NEW_ENTRY, ...OLD_ENTRIES]) });
    await cronAndFetch(subscription.subscriptionId, now + HOUR_MS + 60_000);

    const { messages } = await listMessages(setup.reader.token, setup.inbox.id);
    expect(messages.map((message) => [message["source"], message["id"] === mailId])).toEqual([["feed_item", false], ["inbound_email", true]]);
  });
});

describe("feed formats", () => {
  const emptyAtom = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title><id>x</id><updated>2026-12-01T00:00:00Z</updated></feed>';
  const emptyJson = JSON.stringify({ version: "https://jsonfeed.org/version/1.1", title: "JSON synthetic", items: [] });

  it.each([
    ["Atom", emptyAtom, atomFixture, "application/atom+xml", [
      // An `xhtml` title is flattened to text; `html` content is converted.
      ["Post two", "Inline XHTML body.", "html_derived"],
      ["Post one", "Read (../two/) the next post & more.", "html_derived"],
    ]],
    // The item with no `id` is dropped; the author falls back to the feed's title.
    ["JSON Feed", emptyJson, jsonFeedFixture, "application/feed+json", [["Numeric id", "Hello world", "html_derived"]]],
  ])("delivers %s entries with plain-text titles and converted text", async (_format, empty, fixture, type, expected) => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 200, headers: { "content-type": type }, body: empty });
    const now = Date.now();
    await cronAndFetch(subscriptionId, now);
    await scriptFeed(url, { status: 200, headers: { "content-type": type }, body: fixture });
    await cronAndFetch(subscriptionId, now + HOUR_MS + 60_000);

    const { messages } = await listMessages(reader.token, inbox.id);
    const read = await Promise.all(messages.map(async ({ id }) =>
      (await get(reader.token, `/v1/inboxes/${inbox.id}/messages/${id}`)).json() as Promise<{
        untrusted: { subject: { value: string }; text: { value: string; source: string } };
      }>));
    expect(read.map(({ untrusted }) => [untrusted.subject.value, untrusted.text.value.trim(), untrusted.text.source])).toEqual(expected);
  });
});

describe("entities", () => {
  it("never expands a feed's custom entities", async () => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Lol", []) });
    const now = Date.now();
    await cronAndFetch(subscriptionId, now);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: billionLaughs });
    await cronAndFetch(subscriptionId, now + HOUR_MS + 60_000);

    const { messages } = await listMessages(reader.token, inbox.id);
    expect(messages).toHaveLength(1);
    const read = await (await get(reader.token, `/v1/inboxes/${inbox.id}/messages/${messages[0]!["id"]}`)).json() as {
      untrusted: { subject: { value: string }; text: { total_bytes: number } };
    };
    // The reference stays as literal text; expanded, it would be 3 GB.
    expect(read.untrusted.subject.value).toBe("&lol9;");
    expect(read.untrusted.text.total_bytes).toBeLessThan(100);
  });
});

describe("which subscriptions the cron fetches", () => {
  it("never sends a removed subscription, and a stale message for one fetches nothing", async () => {
    const { org, inbox, url, subscriptionId } = await subscribedInbox();
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", OLD_ENTRIES) });
    ok(await org.removeFeedSubscription(inbox.id, subscriptionId));

    expect((await runCron(Date.now())).filter((message) => message.subscriptionId === subscriptionId)).toEqual([]);
    expect(await consumeFeed({ subscriptionId, inboxId: inbox.id })).toMatchObject({ explicitAcks: [expect.any(String)] });
    expect(await feedRequests(url)).toEqual([]);
  });

  it("skips a paused inbox's subscriptions", async () => {
    const { org, inbox, subscriptionId } = await subscribedInbox();
    ok(await org.pauseInbox(inbox.id));
    expect((await runCron(Date.now())).filter((message) => message.subscriptionId === subscriptionId)).toEqual([]);
  });

  it("skips an unprovisioned inbox's subscriptions, and fetches nothing for one", async () => {
    const { inbox, url, subscriptionId } = await subscribedInbox();
    // A create that never finished leaves the inbox unprovisioned in D1.
    await env.CONTROL.prepare("UPDATE inboxes SET provisioned_at = NULL WHERE id = ?").bind(inbox.id).run();
    expect((await runCron(Date.now())).filter((message) => message.subscriptionId === subscriptionId)).toEqual([]);
    expect(await consumeFeed({ subscriptionId, inboxId: inbox.id })).toMatchObject({ explicitAcks: [expect.any(String)] });
    expect(await feedRequests(url)).toEqual([]);
  });

  it("sends at most subscriptionsPerRun subscriptions per run", async () => {
    await subscribedInbox();
    await subscribedInbox();
    const sent: FeedFetchMessage[] = [];
    const feedFetch = {
      sendBatch: async (messages: ReadonlyArray<{ body: FeedFetchMessage }>) => void sent.push(...messages.map(({ body }) => body)),
    } as unknown as Queue<FeedFetchMessage>;
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now() }), {
      ...env, FEED_FETCH: feedFetch, FEED_LIMITS: { ...env.FEED_LIMITS, subscriptionsPerRun: 1 },
    });
    expect(sent).toHaveLength(1);
  });
});
