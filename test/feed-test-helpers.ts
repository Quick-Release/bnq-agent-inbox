/**
 * Shared steps of the feed tests: subscribe an agent-readable inbox through
 * the provisioning binding, run the Worker's `scheduled()` and `queue()`
 * handlers against the fake feed host (seam A), and read as an agent.
 */
import { createExecutionContext, createMessageBatch, env, getQueueResult, waitOnExecutionContext } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import type { Env, FeedFetchMessage } from "../src/env.ts";
import worker from "../src/index.ts";
import { readableInbox } from "./agent-mail-helpers.ts";
import { freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { freshFeedHost, scriptFeed } from "./feed-host.ts";

/** An agent-readable inbox following a feed on a host of its own. */
export const subscribedInbox = async () => {
  const setup = await readableInbox();
  const url = `https://${freshFeedHost()}/feed.xml`;
  const { subscription } = ok(await setup.org.addFeedSubscription(setup.inbox.id, url));
  return { ...setup, url, subscriptionId: subscription.subscriptionId };
};

/** Delivers one feed-fetch message to the queue handler, as the queue would; fails unless it was acked. */
export const consumeFeed = async (body: FeedFetchMessage, testEnv: Env = env) => {
  const batch = createMessageBatch<FeedFetchMessage>(testEnv.FEED_FETCH_QUEUE, [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body }]);
  const ctx = createExecutionContext();
  await worker.queue(batch, testEnv);
  await waitOnExecutionContext(ctx);
  expect(await getQueueResult(batch, ctx)).toMatchObject({ explicitAcks: [expect.any(String)], retryMessages: [] });
};

interface Subscribed {
  readonly inbox: { readonly id: string };
  readonly url: string;
  readonly subscriptionId: string;
}

/** Scripts the feed to answer `body` and fetches it once, as the queue would after the cron sent it. */
export const fetchFeedNow = async ({ inbox, url, subscriptionId }: Subscribed, contentType: string, body: string, testEnv: Env = env) => {
  await scriptFeed(url, { status: 200, headers: { "content-type": contentType }, body });
  await consumeFeed({ subscriptionId, inboxId: inbox.id }, testEnv);
};

/** Fetches `empty` (the baseline, which delivers nothing), then `body`. */
export const baselineThen = async (setup: Subscribed, contentType: string, empty: string, body: string) => {
  await fetchFeedNow(setup, contentType, empty);
  await fetchFeedNow(setup, contentType, body);
};

export const get = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() } }));

export const listMessages = async (token: string, inboxId: string) =>
  (await (await get(token, `/v1/inboxes/${inboxId}/messages?limit=100`)).json()) as { messages: Array<Record<string, unknown>> };

/** Every delivered message in full, newest delivery first. */
export const readAll = async (token: string, inboxId: string) => {
  const { messages } = await listMessages(token, inboxId);
  return Promise.all(messages.map(async ({ id }) => (await get(token, `/v1/inboxes/${inboxId}/messages/${id}`)).json() as Promise<AgentFeedItem>));
};

interface Text { readonly value: string; readonly flags: ReadonlyArray<string> }

/** The parts of an agent's feed item view these tests read. */
export interface AgentFeedItem {
  readonly id: string;
  readonly duplicate_of: string | null;
  readonly feed?: { readonly item_url: Text | null };
  readonly untrusted: {
    readonly subject: Text | null;
    readonly date: { readonly value: string; readonly parsed: string | null; readonly flags: ReadonlyArray<string> } | null;
    readonly text: { readonly value: string; readonly source: string } | null;
    readonly enclosures?: ReadonlyArray<{ readonly url: Text; readonly declared_type: string | null; readonly declared_size: number | null }>;
  };
}

/** The `feed.fetched` events logged for a subscription. */
export const fetchedEvents = (info: { readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> } }, subscriptionId: string) =>
  info.mock.calls.map(([entry]) => entry as Record<string, unknown>)
    .filter((entry) => entry["event"] === "feed.fetched" && entry["subscriptionId"] === subscriptionId);
