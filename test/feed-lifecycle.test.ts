/**
 * Feed items across the inbox's life (ADR 0005, ADR 0010, ADR 0016; ticket
 * #202): pause, storage quota, retention, erasure, purge and the sender
 * policy. Subscriptions go through the provisioning binding, fetches through
 * the Worker's `scheduled()` and `queue()` handlers against the fake feed
 * host, and reads through the agent HTTP API.
 */
import {
  createExecutionContext, createMessageBatch, createScheduledController, env, getQueueResult, introspectWorkflowInstance, runDurableObjectAlarm, runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env, FeedFetchMessage } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { messagePrefix } from "../src/mail-keys.ts";
import { DAY_MS, HOUR_MS } from "../src/time.ts";
import { deliverRaw, plainMail, readableInbox, SENDER } from "./agent-mail-helpers.ts";
import { freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { feedRequests, freshFeedHost, type RssEntry, RSS_HEADERS, rssFeed, scriptFeed } from "./feed-host.ts";
import { withQuota } from "./mail-test-helpers.ts";
import { contextFor, type TestOrganization } from "./provisioning-test-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** An agent-readable inbox following a feed on a host of its own. */
const subscribedInbox = async () => {
  const setup = await readableInbox(["read", "act"]);
  const url = `https://${freshFeedHost()}/feed.xml`;
  const { subscription } = ok(await setup.org.addFeedSubscription(setup.inbox.id, url));
  return { ...setup, url, subscriptionId: subscription.subscriptionId };
};

/** Runs the scheduled handler at `at`; returns what it sent to the feed-fetch queue for this subscription. */
const runCron = async (at: number, subscriptionId: string, testEnv: Env = env) => {
  const sent: FeedFetchMessage[] = [];
  const feedFetch = {
    sendBatch: async (messages: ReadonlyArray<{ body: FeedFetchMessage }>) => void sent.push(...messages.map(({ body }) => body)),
  } as unknown as Queue<FeedFetchMessage>;
  await worker.scheduled(createScheduledController({ scheduledTime: at }), { ...testEnv, FEED_FETCH: feedFetch });
  return sent.filter((message) => message.subscriptionId === subscriptionId);
};

/** Delivers one feed-fetch message to the queue handler, as the queue would; expects it acked. */
const consumeFeed = async (body: FeedFetchMessage, testEnv: Env = env) => {
  const batch = createMessageBatch<FeedFetchMessage>(env.FEED_FETCH_QUEUE, [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body }]);
  const ctx = createExecutionContext();
  await worker.queue(batch, testEnv);
  await waitOnExecutionContext(ctx);
  expect(await getQueueResult(batch, ctx)).toMatchObject({ explicitAcks: [expect.any(String)], retryMessages: [] });
};

/** Delivers one message to the feed dead-letter consumer, as the queue would after the last retry. */
const consumeDeadLetter = async (body: FeedFetchMessage) => {
  const batch = createMessageBatch<FeedFetchMessage>(env.FEED_DEAD_LETTER_QUEUE, [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 3, body }]);
  await worker.queue(batch, env);
};

/** The cron's message for this subscription, consumed; fails when the cron did not send one. */
const cronAndFetch = async (subscriptionId: string, at: number, testEnv: Env = env) => {
  const mine = await runCron(at, subscriptionId, testEnv);
  expect(mine).toHaveLength(1);
  await consumeFeed(mine[0]!, testEnv);
  return mine[0]!;
};

const get = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() } }));

const listMessages = async (token: string, inboxId: string) =>
  ((await (await get(token, `/v1/inboxes/${inboxId}/messages`)).json()) as { messages: Array<Record<string, unknown>> }).messages;

const feedTitles = async (token: string, inboxId: string) =>
  (await listMessages(token, inboxId)).filter((message) => message["source"] === "feed_item")
    .map((message) => (message["untrusted"] as { subject: { value: string } }).subject.value);

/** Erases the given messages through the provisioning binding, as Banquinha would. */
const eraseIds = async (org: TestOrganization, inboxId: string, messageIds: ReadonlyArray<string>) =>
  ok(await env.PROVISIONING.eraseMessages(contextFor(org.organizationId), { schemaVersion: 1, inboxId, messageIds }));

const OLD: RssEntry = { guid: "post-1", title: "Old post", html: "<p>Old</p>" };
const NEW: RssEntry = { guid: "post-2", title: "New post", html: "<p>New</p>" };
const NEWER: RssEntry = { guid: "post-3", title: "Newer post", html: "<p>Newer</p>" };

/** A subscription past its first fetch, which delivers nothing; returns the time of that fetch. */
const baselined = async (url: string, subscriptionId: string, testEnv: Env = env) => {
  await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [OLD]) });
  const at = Date.now();
  await cronAndFetch(subscriptionId, at, testEnv);
  return at;
};

describe("an inbox over its storage quota", () => {
  it("postpones the fetch without dropping items, and delivers them once there is room", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    // Two delivered messages are the limit: a third makes the inbox over quota.
    const small = withQuota(env, { bytes: 1024 ** 3, messages: 2 });
    const at = await baselined(url, subscriptionId, small);
    const mail: string[] = [];
    for (const subject of ["One", "Two", "Three"]) mail.push(await deliverRaw(inbox.address, plainMail(inbox.address, subject, "body")));
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWER, NEW, OLD]) });

    // The run's maintenance finds the inbox over quota, so it sends nothing;
    // a message sent before the inbox filled up fetches but stores nothing.
    expect(await runCron(at + HOUR_MS + 60_000, subscriptionId, small)).toEqual([]);
    const info = vi.spyOn(console, "info");
    await consumeFeed({ subscriptionId, inboxId: inbox.id }, small);
    expect(await feedTitles(reader.token, inbox.id)).toEqual([]);
    expect(info.mock.calls.map(([entry]) => entry as Record<string, unknown>).filter((entry) => entry["subscriptionId"] === subscriptionId))
      .toEqual([{ event: "feed.postponed", inboxId: inbox.id, subscriptionId, itemsNew: 0, itemsPostponed: 2, itemsOverCap: 0, itemsHeld: 2 }]);

    // Space frees: the next run clears the quota state and the subscription is due, so both items arrive.
    await eraseIds(org, inbox.id, mail.slice(1));
    await cronAndFetch(subscriptionId, at + 2 * HOUR_MS, small);
    expect((await feedTitles(reader.token, inbox.id)).sort()).toEqual(["New post", "Newer post"]);
  });
});

describe("an inbox that fills up during a fetch", () => {
  it("stores entries until it is over quota and postpones the rest, which arrive once there is room", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    const small = withQuota(env, { bytes: 1024 ** 3, messages: 2 });
    const at = await baselined(url, subscriptionId, small);
    const mail = await deliverRaw(inbox.address, plainMail(inbox.address, "One", "body"));
    const EXTRA: RssEntry = { guid: "post-4", title: "Newest post", html: "<p>Newest</p>" };
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [EXTRA, NEWER, NEW, OLD]) });

    // One mail and two feed items reach the limit plus one: the third new entry waits.
    const info = vi.spyOn(console, "info");
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000, small);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["Newer post", "Newest post"]);
    expect(info.mock.calls.map(([entry]) => entry as Record<string, unknown>).filter((entry) => entry["subscriptionId"] === subscriptionId))
      .toEqual([{ event: "feed.postponed", inboxId: inbox.id, subscriptionId, itemsNew: 2, itemsPostponed: 1, itemsOverCap: 0, itemsHeld: 1 }]);

    await eraseIds(org, inbox.id, [mail]);
    await cronAndFetch(subscriptionId, at + 2 * HOUR_MS + 2 * 60_000, small);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["New post", "Newer post", "Newest post"]);
  });
});

describe("validators when new items are held back", () => {
  const VALIDATED = { ...RSS_HEADERS, etag: '"v2"', "last-modified": "Wed, 16 Dec 2026 10:00:00 GMT" };
  /** The conditional headers each fetch of the feed sent, in order. */
  const conditionals = async (url: string) =>
    (await feedRequests(url)).map(({ headers }) => [headers["if-none-match"] ?? null, headers["if-modified-since"] ?? null]);

  it("are not kept after an over-quota postpone, so the next fetch is a full 200 that delivers the items", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    const small = withQuota(env, { bytes: 1024 ** 3, messages: 1 });
    await scriptFeed(url, { status: 200, headers: { ...RSS_HEADERS, etag: '"v1"' }, body: rssFeed("Blog", [OLD]) });
    const at = Date.now();
    await cronAndFetch(subscriptionId, at, small);
    const mail = await deliverRaw(inbox.address, plainMail(inbox.address, "One", "body"));
    await deliverRaw(inbox.address, plainMail(inbox.address, "Two", "body"));
    await scriptFeed(url, { status: 200, headers: VALIDATED, body: rssFeed("Blog", [NEW, OLD]) });

    await consumeFeed({ subscriptionId, inboxId: inbox.id }, small);
    expect(await feedTitles(reader.token, inbox.id)).toEqual([]);
    // Still not a success: no success time beyond the first fetch's.
    const [listed] = ok(await org.listFeedSubscriptions(inbox.id)).subscriptions;
    expect(listed!.lastSuccessAt).toBeLessThan(listed!.lastFetchedAt!);

    await eraseIds(org, inbox.id, [mail]);
    await cronAndFetch(subscriptionId, at + 2 * HOUR_MS, small);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["New post"]);
    expect(await conditionals(url)).toEqual([
      [null, null],
      ['"v1"', null],
      // After the postpone: none, so a feed host that would answer 304 cannot hide the item.
      [null, null],
    ]);
  });
});

describe("held-back items (owner decision 5 on PR #206)", () => {
  const VALIDATED = { ...RSS_HEADERS, etag: '"v2"', "last-modified": "Wed, 16 Dec 2026 10:00:00 GMT" };
  const conditionals = async (url: string) =>
    (await feedRequests(url)).map(({ headers }) => [headers["if-none-match"] ?? null, headers["if-modified-since"] ?? null]);
  const capped = (limits: Partial<Env["FEED_LIMITS"]>): Env => ({ ...env, FEED_LIMITS: { ...env.FEED_LIMITS, ...limits } });
  /** The R2 objects under the inbox's prefix. */
  const objects = async (inboxId: string) => (await env.MAIL.list({ prefix: `${inboxId}/` })).objects.length;

  it("keep the validators, so a later 304 still delivers the item the per-fetch cap held back", async () => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    const one = capped({ itemsPerFetch: 1 });
    const at = await baselined(url, subscriptionId, one);
    await scriptFeed(url, { status: 200, headers: VALIDATED, body: rssFeed("Blog", [NEWER, NEW, OLD]) });

    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000, one);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["Newer post"]);
    const info = vi.spyOn(console, "info");
    await scriptFeed(url, { status: 304, headers: { etag: '"v2"' } });
    await cronAndFetch(subscriptionId, at + 3 * HOUR_MS, one);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["New post", "Newer post"]);
    expect((await conditionals(url)).at(-1)).toEqual(['"v2"', "Wed, 16 Dec 2026 10:00:00 GMT"]);
    expect(info.mock.calls.map(([entry]) => entry as Record<string, unknown>).filter((entry) => entry["subscriptionId"] === subscriptionId))
      .toEqual([{ event: "feed.fetched", inboxId: inbox.id, subscriptionId, status: 304, bytes: 0, itemsNew: 1, itemsOverCap: 0, itemsHeld: 0 }]);
  });

  it("arrive even after the feed stopped listing them, before the newer entries of that fetch", async () => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    const one = capped({ itemsPerFetch: 1 });
    const at = await baselined(url, subscriptionId, one);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWER, NEW, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000, one);
    const NEWEST: RssEntry = { guid: "post-4", title: "Newest post", html: "<p>Newest</p>" };
    // The feed's window moved on: "New post" is no longer listed.
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWEST, NEWER]) });

    await cronAndFetch(subscriptionId, at + 3 * HOUR_MS, one);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["New post", "Newer post"]);
    await cronAndFetch(subscriptionId, at + 5 * HOUR_MS, one);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["Newest post", "New post", "Newer post"]);
    // Each delivered item has its one R2 object; nothing is left waiting.
    expect(await objects(inbox.id)).toBe(3);
  });

  it("are dropped oldest first past heldItemsPerSubscription, with a warning, and their R2 objects deleted", async () => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    const tight = capped({ itemsPerFetch: 1, heldItemsPerSubscription: 1 });
    const at = await baselined(url, subscriptionId, tight);
    const NEWEST: RssEntry = { guid: "post-4", title: "Newest post", html: "<p>Newest</p>" };
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWEST, NEWER, NEW, OLD]) });

    const warn = vi.spyOn(console, "warn");
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000, tight);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["Newest post"]);
    expect(warn.mock.calls.map(([entry]) => entry as Record<string, unknown>).filter((entry) => entry["subscriptionId"] === subscriptionId))
      .toEqual([{ event: "feed.held-dropped", inboxId: inbox.id, subscriptionId, itemsDropped: 1 }]);
    // One delivered, one held; the dropped one's object is gone.
    expect(await objects(inbox.id)).toBe(2);

    await cronAndFetch(subscriptionId, at + 3 * HOUR_MS, tight);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["New post", "Newest post"]);
    // "Newer post" was dropped: it stays seen and never arrives.
    await cronAndFetch(subscriptionId, at + 5 * HOUR_MS, tight);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["New post", "Newest post"]);
  });

  it("keep the feed URL they were fetched from, after a permanent redirect within the host", async () => {
    const { inbox, reader, url, subscriptionId } = await subscribedInbox();
    const one = capped({ itemsPerFetch: 1 });
    const at = await baselined(url, subscriptionId, one);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWER, NEW, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000, one);
    const moved = `${url}?moved`;
    await scriptFeed(url, { status: 301, headers: { location: moved } });
    await scriptFeed(moved, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWER, NEW, OLD]) });

    await cronAndFetch(subscriptionId, at + 3 * HOUR_MS, one);
    const sources = (await listMessages(reader.token, inbox.id)).map((message) =>
      [(message["untrusted"] as { subject: { value: string } }).subject.value, (message["feed"] as { feed_url: string }).feed_url]);
    expect(sources).toEqual([["New post", url], ["Newer post", url]]);
  });

  it("are not taken for missing mail by reconciliation, and leave no cleanup records behind", async () => {
    const { inbox, url, subscriptionId } = await subscribedInbox();
    const one = capped({ itemsPerFetch: 1 });
    const at = await baselined(url, subscriptionId, one);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWER, NEW, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000, one);

    const { held, cleanup } = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => ({
      held: state.storage.sql.exec<{ id: string }>("SELECT message_id AS id FROM feed_held_items").toArray().map(({ id }) => id),
      cleanup: state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM quarantine_cleanup").one().n,
    }));
    expect(held).toHaveLength(1);
    expect(cleanup).toBe(0);
    expect(await inboxStub(env, inbox.id).missingMessages(held)).toEqual([]);
  });

  it("are deleted with their R2 objects when a removed subscription is forgotten", async () => {
    const { org, inbox, url, subscriptionId } = await subscribedInbox();
    const one = capped({ itemsPerFetch: 1 });
    const at = await baselined(url, subscriptionId, one);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWER, NEW, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000, one);
    expect(await objects(inbox.id)).toBe(2);
    ok(await org.removeFeedSubscription(inbox.id, subscriptionId));

    const period = env.RETENTION_LIMITS.servicePeriodsDays.removedFeedSubscriptions * DAY_MS;
    await runCron(Date.now() + period + HOUR_MS, subscriptionId);
    expect(await env.CONTROL.prepare("SELECT count(*) AS n FROM feed_subscriptions WHERE id = ?").bind(subscriptionId).first())
      .toEqual({ n: 0 });
    // The delivered item stays; the held one is gone.
    expect(await objects(inbox.id)).toBe(1);
    const held = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM feed_held_items").one().n);
    expect(held).toBe(0);
  });
});

describe("a subscription removed while its host answers", () => {
  it("delivers nothing from that fetch", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    await baselined(url, subscriptionId);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEW, OLD]), delayMs: 500 });

    const fetching = consumeFeed({ subscriptionId, inboxId: inbox.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    ok(await org.removeFeedSubscription(inbox.id, subscriptionId));
    await fetching;
    expect(await feedRequests(url)).toHaveLength(2);
    expect(await feedTitles(reader.token, inbox.id)).toEqual([]);
  });
});

describe("a paused inbox", () => {
  it("is not fetched while paused, and its subscriptions are due again once it resumes", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    const at = await baselined(url, subscriptionId);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEW, OLD]) });
    ok(await org.pauseInbox(inbox.id));

    expect(await runCron(at + HOUR_MS + 60_000, subscriptionId)).toEqual([]);
    expect(await runCron(at + 3 * HOUR_MS, subscriptionId)).toEqual([]);
    // A message the cron sent just before the pause fetches nothing.
    const requests = (await feedRequests(url)).length;
    await consumeFeed({ subscriptionId, inboxId: inbox.id });
    expect(await feedRequests(url)).toHaveLength(requests);

    ok(await org.resumeInbox(inbox.id));
    await cronAndFetch(subscriptionId, at + 3 * HOUR_MS + 60_000);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["New post"]);
  });
});

describe("retention", () => {
  it("deletes a feed item past the inbox's retention period, counted from delivery, with its R2 object", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    ok(await org.updateInbox(inbox.id, "Follows a blog", { retentionDays: 7 }));
    const at = await baselined(url, subscriptionId);
    // Published years ago: only the delivery time counts.
    const oldDate: RssEntry = { ...NEW, pubDate: "Mon, 06 Jan 2020 09:00:00 GMT" };
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [oldDate, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000);
    const [item] = await listMessages(reader.token, inbox.id);
    const id = item!["id"] as string;
    expect((await env.MAIL.list({ prefix: messagePrefix(inbox.id, id) })).objects).toHaveLength(1);

    await runCron(at + 6 * DAY_MS, subscriptionId);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["New post"]);

    await runCron(at + 8 * DAY_MS, subscriptionId);
    expect(await feedTitles(reader.token, inbox.id)).toEqual([]);
    expect(await runDurableObjectAlarm(inboxStub(env, inbox.id))).toBe(true);
    expect((await env.MAIL.list({ prefix: messagePrefix(inbox.id, id) })).objects).toEqual([]);
  });
});

describe("erasure", () => {
  it("erases a feed item by id, R2 object included, and the next fetch does not deliver it again", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    const at = await baselined(url, subscriptionId);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEW, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000);
    const [item] = await listMessages(reader.token, inbox.id);
    const id = item!["id"] as string;

    expect(await eraseIds(org, inbox.id, [id])).toMatchObject({ erased: 1, skipped: 0 });
    expect(await listMessages(reader.token, inbox.id)).toEqual([]);
    expect((await get(reader.token, `/v1/inboxes/${inbox.id}/messages/${id}`)).status).toBe(404);
    expect(await runDurableObjectAlarm(inboxStub(env, inbox.id))).toBe(true);
    expect((await env.MAIL.list({ prefix: messagePrefix(inbox.id, id) })).objects).toEqual([]);

    // The feed still lists the post; only a post published since arrives.
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWER, NEW, OLD]) });
    await cronAndFetch(subscriptionId, at + 2 * HOUR_MS + 2 * 60_000);
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["Newer post"]);
  });

  it("never matches a feed item when erasing by sender, even an author named like the address", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    const at = await baselined(url, subscriptionId);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [{ ...NEW, author: SENDER }, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000);
    await deliverRaw(inbox.address, plainMail(inbox.address, "A mail", "from the sender"));

    const erased = ok(await env.PROVISIONING.eraseMessages(contextFor(org.organizationId), { schemaVersion: 1, inboxId: inbox.id, sender: SENDER }));
    expect(erased).toMatchObject({ erased: 1 });
    expect((await listMessages(reader.token, inbox.id)).map((message) => message["source"])).toEqual(["feed_item"]);
    const found = ok(await env.PROVISIONING.findMessages(contextFor(org.organizationId), { schemaVersion: 1, inboxId: inbox.id, sender: SENDER }));
    expect(found.messages).toEqual([]);
  });
});

describe("purge", () => {
  it("leaves nothing of the inbox's feeds in D1, the inbox or R2", async () => {
    const { org, inbox, url, subscriptionId } = await subscribedInbox();
    const removedUrl = `https://${freshFeedHost()}/feed.xml`;
    const removed = ok(await org.addFeedSubscription(inbox.id, removedUrl)).subscription.subscriptionId;
    ok(await org.removeFeedSubscription(inbox.id, removed));
    const at = await baselined(url, subscriptionId);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEW, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000);
    // A feed-fetch message that exhausted its retries, as the dead-letter consumer records it.
    await consumeDeadLetter({ subscriptionId, inboxId: inbox.id });
    expect((await env.MAIL.list({ prefix: `${inbox.id}/` })).objects).toHaveLength(1);

    const deletion = await introspectWorkflowInstance(env.INBOX_DELETION, inbox.id);
    await deletion.modify(async (m) => {
      await m.disableSleeps();
    });
    ok(await org.deleteInbox(inbox.id));
    await deletion.waitForStatus("complete");
    await deletion.dispose();

    const rows = await env.CONTROL.prepare(`SELECT
        (SELECT count(*) FROM feed_subscriptions WHERE inbox_id = ?1) AS subscriptions,
        (SELECT count(*) FROM dead_letters WHERE json_extract(body, '$.inboxId') = ?1) AS deadLetters`)
      .bind(inbox.id).first();
    expect(rows).toEqual({ subscriptions: 0, deadLetters: 0 });
    expect((await env.MAIL.list({ prefix: `${inbox.id}/` })).objects).toEqual([]);
    const tables = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
      ).toArray().map(({ name }) => name));
    expect(tables).toEqual([]);
  });
});

describe("a removed subscription's records in the inbox", () => {
  /** The subscriptions the inbox still keeps seen keys or a first-fetch record for. */
  const remembered = (inboxId: string) =>
    runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) => ({
      seen: state.storage.sql.exec<{ id: string }>("SELECT DISTINCT subscription_id AS id FROM feed_seen_items ORDER BY id")
        .toArray().map(({ id }) => id),
      baselines: state.storage.sql.exec<{ id: string }>("SELECT subscription_id AS id FROM feed_baselines ORDER BY id")
        .toArray().map(({ id }) => id),
    }));

  it("go when its tombstone does; a live subscription keeps its seen keys, erased items' included", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    const goneUrl = `https://${freshFeedHost()}/feed.xml`;
    const gone = ok(await org.addFeedSubscription(inbox.id, goneUrl)).subscription.subscriptionId;
    await scriptFeed(goneUrl, { status: 200, headers: RSS_HEADERS, body: rssFeed("Gone", [OLD]) });
    const at = await baselined(url, subscriptionId);
    await consumeFeed({ subscriptionId: gone, inboxId: inbox.id });
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEW, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000);
    const [item] = await listMessages(reader.token, inbox.id);
    await eraseIds(org, inbox.id, [item!["id"] as string]);
    ok(await org.removeFeedSubscription(inbox.id, gone));
    const live = [subscriptionId].sort();
    expect(await remembered(inbox.id)).toEqual({ seen: [gone, subscriptionId].sort(), baselines: [gone, subscriptionId].sort() });

    // Within the tombstone's period a late retry of the add still finds it; the records stay.
    await runCron(Date.now() + HOUR_MS, subscriptionId);
    expect((await remembered(inbox.id)).baselines).toContain(gone);

    const period = env.RETENTION_LIMITS.servicePeriodsDays.removedFeedSubscriptions * DAY_MS;
    await runCron(Date.now() + period + HOUR_MS, subscriptionId);
    expect(await env.CONTROL.prepare("SELECT count(*) AS n FROM feed_subscriptions WHERE id = ?").bind(gone).first()).toEqual({ n: 0 });
    expect(await remembered(inbox.id)).toEqual({ seen: live, baselines: live });

    // The erased post is still not delivered again.
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [NEWER, NEW, OLD]) });
    await consumeFeed({ subscriptionId, inboxId: inbox.id });
    expect(await feedTitles(reader.token, inbox.id)).toEqual(["Newer post"]);
  });
});

describe("forgetting a removed subscription with many seen keys", () => {
  it("spreads over runs, at most rowsPerRun keys each, and keeps the tombstone until the inbox is done", async () => {
    const { org, inbox, url, subscriptionId } = await subscribedInbox();
    const entries = Array.from({ length: 3 }, (_, n): RssEntry => ({ guid: `seen-${n}`, title: `Seen ${n}` }));
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", entries) });
    await cronAndFetch(subscriptionId, Date.now());
    ok(await org.removeFeedSubscription(inbox.id, subscriptionId));
    const later = Date.now() + env.RETENTION_LIMITS.servicePeriodsDays.removedFeedSubscriptions * DAY_MS + HOUR_MS;
    const tight: Env = { ...env, RETENTION_LIMITS: { ...env.RETENTION_LIMITS, rowsPerRun: 2 } };
    const tombstones = async () =>
      (await env.CONTROL.prepare("SELECT count(*) AS n FROM feed_subscriptions WHERE id = ?").bind(subscriptionId).first<{ n: number }>())!.n;

    await runCron(later, subscriptionId, tight);
    expect(await tombstones()).toBe(1);
    await runCron(later + 60_000, subscriptionId, tight);
    expect(await tombstones()).toBe(0);
  });
});

describe("the sender policy", () => {
  it("never holds, quarantines, releases or changes a feed item", async () => {
    const { org, inbox, reader, url, subscriptionId } = await subscribedInbox();
    // Allowlist mode with no entries: mail is quarantined, feed items still arrive.
    ok(await org.removeAllowlistEntries(inbox.id, [SENDER]));
    const at = await baselined(url, subscriptionId);
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Blog", [{ ...NEW, author: SENDER }, OLD]) });
    await cronAndFetch(subscriptionId, at + HOUR_MS + 60_000);
    await deliverRaw(inbox.address, plainMail(inbox.address, "Held mail", "quarantined"));
    const [before] = await listMessages(reader.token, inbox.id);
    expect(before).toMatchObject({ source: "feed_item", delivery_sequence: 1 });
    expect(ok(await org.listQuarantine(inbox.id)).messages).toHaveLength(1);

    ok(await org.addAllowlistEntries(inbox.id, [SENDER, "example.com"]));
    ok(await org.removeAllowlistEntries(inbox.id, [SENDER, "example.com"]));
    ok(await org.setPolicyMode(inbox.id, "any_authenticated"));
    ok(await org.setPolicyMode(inbox.id, "allowlist"));

    // The held mail was released as a new delivery; the feed item is exactly as it was.
    const after = await listMessages(reader.token, inbox.id);
    expect(after.map((message) => message["source"])).toEqual(["inbound_email", "feed_item"]);
    expect(after[1]).toEqual(before);
    expect(ok(await org.listQuarantine(inbox.id)).messages).toEqual([]);
  });
});
