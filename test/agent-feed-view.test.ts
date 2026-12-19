/**
 * The agent's view of feeds (ADR 0016, ticket #201), over HTTP and MCP:
 * the `source` filter on list and the delivery feed, `list_feed_subscriptions`,
 * acts on feed items, and that no agent operation changes a subscription.
 * Feed items arrive through the real feed-fetch consumer and the fake feed
 * host (seam A).
 */
import { createExecutionContext, createMessageBatch, env, waitOnExecutionContext } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { FeedFetchMessage } from "../src/env.ts";
import worker from "../src/index.ts";
import { decisionHttp, historyHttp, labelsMcp, readLabels, readState, setStateHttp, toolErrorOf } from "./agent-act-helpers.ts";
import { deliverRaw, plainMail, readableInbox } from "./agent-mail-helpers.ts";
import { freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { freshFeedHost, type RssEntry, RSS_HEADERS, rssFeed, scriptFeed } from "./feed-host.ts";
import { callTool, LANES, mcpFetch, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";
import * as OpenApi from "effect/http-api/OpenApi";
import { AgentApi } from "../src/agent-api.ts";

/** Delivers one feed-fetch message to the queue handler, as the queue would. */
const consumeFeed = async (body: FeedFetchMessage) => {
  const batch = createMessageBatch<FeedFetchMessage>(env.FEED_FETCH_QUEUE, [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body }]);
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  await waitOnExecutionContext(ctx);
};

/** An inbox following a feed on a host of its own, with its first fetch (which delivers nothing) done. */
const subscribedInbox = async (scopes: ReadonlyArray<"read" | "act"> = ["read"]) => {
  const setup = await readableInbox(scopes);
  const url = `https://${freshFeedHost()}/feed.xml`;
  const { subscription } = ok(await setup.org.addFeedSubscription(setup.inbox.id, url));
  const message = { subscriptionId: subscription.subscriptionId, inboxId: setup.inbox.id };
  const entries: RssEntry[] = [{ guid: "baseline", title: "Before the subscription" }];
  await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", entries) });
  await consumeFeed(message);
  /** Publishes a new entry and fetches the feed: one feed item is delivered. */
  const publish = async (title: string) => {
    entries.unshift({ guid: crypto.randomUUID(), title, author: "Ada Writer", html: `<p>${title} body</p>` });
    await scriptFeed(url, { status: 200, headers: RSS_HEADERS, body: rssFeed("Walrus Blog", entries) });
    await consumeFeed(message);
  };
  return { ...setup, url, subscription, publish };
};

const get = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() } }));

interface Summary {
  readonly id: string;
  readonly source: string;
  readonly untrusted: { readonly subject: { readonly value: string } | null };
}

const subjects = (messages: ReadonlyArray<Summary>) => messages.map((message) => [message.source, message.untrusted.subject?.value]);

/** An inbox with mail and feed items interleaved: mail 1, item A, mail 2, item B (delivery order). */
const mixedInbox = async (scopes: ReadonlyArray<"read" | "act"> = ["read"]) => {
  const setup = await subscribedInbox(scopes);
  await deliverRaw(setup.inbox.address, plainMail(setup.inbox.address, "Mail one", "Body"));
  await setup.publish("Item A");
  await deliverRaw(setup.inbox.address, plainMail(setup.inbox.address, "Mail two", "Body"));
  await setup.publish("Item B");
  return setup;
};

describe("list_messages filtered by source", () => {
  it("returns only feed items, or only mail, page by page without skipping", async () => {
    const { inbox, reader } = await mixedInbox();
    const page = async (query: string) => {
      const response = await get(reader.token, `/v1/inboxes/${inbox.id}/messages?${query}`);
      expect(response.status).toBe(200);
      return await response.json() as { messages: Summary[]; next_cursor: string | null };
    };

    const first = await page("source=feed_item&limit=1");
    expect(subjects(first.messages)).toEqual([["feed_item", "Item B"]]);
    const second = await page(`source=feed_item&limit=1&cursor=${first.next_cursor}`);
    expect(subjects(second.messages)).toEqual([["feed_item", "Item A"]]);
    expect(second.next_cursor).toBeNull();

    const mail = await page("source=inbound_email");
    expect(subjects(mail.messages)).toEqual([["inbound_email", "Mail two"], ["inbound_email", "Mail one"]]);

    // A cursor is bound to its filter.
    const unfiltered = await get(reader.token, `/v1/inboxes/${inbox.id}/messages?limit=1&cursor=${first.next_cursor}`);
    expect(unfiltered.status).toBe(400);
    expect(await unfiltered.json()).toMatchObject({ code: "bad_cursor" });
    expect((await get(reader.token, `/v1/inboxes/${inbox.id}/messages?source=mail`)).status).toBe(400);
  });

  it.each(LANES)("filters the same way over MCP (%s lane)", async (lane) => {
    const { inbox, reader } = await mixedInbox();
    const result = await toolResult(await mcpFetch(callTool("list_messages", { inboxId: inbox.id, source: "feed_item" }, { lane, token: reader.token })));
    expect(subjects(result.messages)).toEqual([["feed_item", "Item B"], ["feed_item", "Item A"]]);
  });
});

interface FeedPage {
  readonly messages: Summary[];
  readonly cursor: string;
  readonly has_more: boolean;
}

describe("messages_since filtered by source", () => {
  it("polls only feed items, page by page, and picks up the next one after mail in between", async () => {
    const { inbox, reader, publish } = await mixedInbox();
    const poll = async (query: string) => {
      const response = await get(reader.token, `/v1/inboxes/${inbox.id}/feed?${query}`);
      expect(response.status).toBe(200);
      return await response.json() as FeedPage;
    };

    const first = await poll("source=feed_item&limit=1");
    expect(subjects(first.messages)).toEqual([["feed_item", "Item A"]]);
    expect(first.has_more).toBe(true);
    const second = await poll(`source=feed_item&limit=1&cursor=${first.cursor}`);
    expect(subjects(second.messages)).toEqual([["feed_item", "Item B"]]);
    expect(second.has_more).toBe(false);

    await deliverRaw(inbox.address, plainMail(inbox.address, "Mail three", "Body"));
    await publish("Item C");
    const third = await poll(`source=feed_item&cursor=${second.cursor}`);
    expect(subjects(third.messages)).toEqual([["feed_item", "Item C"]]);

    const mail = await poll("source=inbound_email");
    expect(subjects(mail.messages)).toEqual([["inbound_email", "Mail one"], ["inbound_email", "Mail two"], ["inbound_email", "Mail three"]]);
  });

  it("refuses a filtered cursor on another filter, which would skip messages, but takes an unfiltered one", async () => {
    const { inbox, reader, publish } = await mixedInbox();
    const status = async (query: string) => (await get(reader.token, `/v1/inboxes/${inbox.id}/feed?${query}`)).status;
    const { cursor: itemsCursor } = await (await get(reader.token, `/v1/inboxes/${inbox.id}/feed?source=feed_item`)).json() as FeedPage;
    expect(await status(`cursor=${itemsCursor}`)).toBe(400);
    expect(await status(`source=inbound_email&cursor=${itemsCursor}`)).toBe(400);

    // `get_inbox`'s cursor starts a filtered poll from now.
    const { feed } = await (await get(reader.token, `/v1/inboxes/${inbox.id}`)).json() as { feed: { cursor: string } };
    await deliverRaw(inbox.address, plainMail(inbox.address, "Mail three", "Body"));
    await publish("Item C");
    const fromNow = await (await get(reader.token, `/v1/inboxes/${inbox.id}/feed?source=feed_item&cursor=${feed.cursor}`)).json() as FeedPage;
    expect(subjects(fromNow.messages)).toEqual([["feed_item", "Item C"]]);
  });

  it.each(LANES)("filters the same way over MCP (%s lane)", async (lane) => {
    const { inbox, reader } = await mixedInbox();
    const result = await toolResult(await mcpFetch(callTool("messages_since", { inboxId: inbox.id, source: "inbound_email" }, { lane, token: reader.token })));
    expect(subjects(result.messages)).toEqual([["inbound_email", "Mail one"], ["inbound_email", "Mail two"]]);
  });
});

describe("list_feed_subscriptions", () => {
  it.each(LANES)("lists the inbox's live subscriptions with a read grant, never a removed one (%s lane)", async (lane) => {
    const { org, inbox, reader, url, subscription } = await subscribedInbox();
    const other = `https://${freshFeedHost("news")}/atom.xml`;
    const { subscription: removed } = ok(await org.addFeedSubscription(inbox.id, other));
    ok(await org.removeFeedSubscription(inbox.id, removed.subscriptionId));

    const expected = {
      subscriptions: [{
        id: subscription.subscriptionId,
        url,
        status: "active",
        created_at: new Date(subscription.createdAt).toISOString(),
      }],
    };
    const http = await get(reader.token, `/v1/inboxes/${inbox.id}/feed-subscriptions`);
    expect(http.status).toBe(200);
    expect(await http.json()).toEqual(expected);
    expect(await toolResult(await mcpFetch(callTool("list_feed_subscriptions", { inboxId: inbox.id }, { lane, token: reader.token }))))
      .toEqual(expected);
  });

  it("lists none for an inbox without subscriptions", async () => {
    const { inbox, reader } = await readableInbox();
    expect(await (await get(reader.token, `/v1/inboxes/${inbox.id}/feed-subscriptions`)).json()).toEqual({ subscriptions: [] });
  });

  it.each(LANES)("is not_found without a grant on the inbox, as an unknown inbox is (%s lane)", async (lane) => {
    const { inbox } = await subscribedInbox();
    const { reader: stranger } = await readableInbox();
    const http = await get(stranger.token, `/v1/inboxes/${inbox.id}/feed-subscriptions`);
    expect(http.status).toBe(404);
    expect(await http.json()).toEqual({ _tag: "NotFound", code: "not_found" });
    const tool = await mcpFetch(callTool("list_feed_subscriptions", { inboxId: inbox.id }, { lane, token: stranger.token }));
    expect(await toolErrorOf(tool)).toEqual({ error: "not_found" });
  });
});

describe("acts on feed items", () => {
  it("sets state, labels and decisions on a feed item as on mail, and filters by them with source", async () => {
    const { inbox, reader, publish } = await subscribedInbox(["read", "act"]);
    await deliverRaw(inbox.address, plainMail(inbox.address, "A mail", "Body"));
    await publish("Walrus launch");
    const list = async (query: string) =>
      (await (await get(reader.token, `/v1/inboxes/${inbox.id}/messages?${query}`)).json() as { messages: Summary[] }).messages;
    const [{ id }] = await list("source=feed_item") as [Summary];
    const call = { token: reader.token, inboxId: inbox.id, messageId: id };

    expect((await setStateHttp({ ...call, state: "processed" })).status).toBe(200);
    expect(await readState(reader.token, inbox.id, id)).toEqual({ agent_state: "processed", version: 1 });

    expect((await labelsMcp("add_labels", { ...call, labels: ["news"] })).status).toBe(200);
    expect((await readLabels(reader.token, inbox.id, id)).map(({ name }) => name)).toEqual(["news"]);

    const decided = await decisionHttp({ ...call, body: { summary: "Relevant launch", data: { relevant: true }, state: "needs_human", labels: { add: ["launch"] } } });
    expect(decided.status).toBe(201);
    const history = await (await historyHttp(reader.token, inbox.id, id)).json() as { decisions: Array<{ summary: { value: string } | string }> };
    expect(history.decisions).toHaveLength(1);

    expect(subjects(await list("source=feed_item&state=needs_human&label=launch"))).toEqual([["feed_item", "Walrus launch"]]);
    expect(await list("source=inbound_email&label=launch")).toEqual([]);
    expect(subjects(await list("source=feed_item&changed_since=0"))).toEqual([["feed_item", "Walrus launch"]]);

    const found = await (await get(reader.token, `/v1/inboxes/${inbox.id}/search?q=walrus`)).json() as { messages: Summary[] };
    expect(found.messages.map((message) => [message.id, message.source])).toEqual([[id, "feed_item"]]);
  });
});

/** What an agent operation may change: message state, labels and decisions, never a subscription. */
const ACT_PATHS = [
  "delete /v1/inboxes/{inboxId}/messages/{messageId}",
  "post /v1/inboxes/{inboxId}/messages/{messageId}/decisions",
  "post /v1/inboxes/{inboxId}/messages/{messageId}/labels",
  "post /v1/inboxes/{inboxId}/messages/{messageId}/state",
];

describe("no agent operation changes a subscription", () => {
  it("offers only reads of subscriptions over HTTP", () => {
    const spec = OpenApi.fromApi(AgentApi) as unknown as { paths: Record<string, Record<string, unknown>> };
    const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
      Object.keys(methods).filter((method) => ["get", "put", "post", "patch", "delete"].includes(method)).map((method) => `${method} ${path}`));
    expect(operations.filter((operation) => !operation.startsWith("get ")).sort()).toEqual(ACT_PATHS);
    expect(operations.filter((operation) => operation.includes("subscription"))).toEqual(["get /v1/inboxes/{inboxId}/feed-subscriptions"]);
  });

  it.each(LANES)("lists no MCP tool that changes one, even to a principal with an act grant (%s lane)", async (lane) => {
    const { inbox, reader: actor } = await subscribedInbox(["read", "act"]);
    const { result } = await readRpc(await mcpFetch(rpc("tools/list", {}, { lane, token: actor.token })));
    const tools = result.tools as Array<{ name: string; annotations: { readOnlyHint: boolean } }>;
    expect(tools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name).sort())
      .toEqual(["add_labels", "record_decision", "remove_labels", "set_state"]);
    expect(tools.filter((tool) => tool.name.includes("subscription")).map((tool) => [tool.name, tool.annotations.readOnlyHint]))
      .toEqual([["list_feed_subscriptions", true]]);
    const attempt = await readRpc(await mcpFetch(callTool("remove_feed_subscription", { inboxId: inbox.id }, { lane, token: actor.token })));
    expect(attempt.error).toEqual({ code: -32602, message: "Unknown tool" });
  });

  it.each(LANES)("describes both sources in the message tools (%s lane)", async (lane) => {
    const { reader } = await subscribedInbox();
    const { result } = await readRpc(await mcpFetch(rpc("tools/list", {}, { lane, token: reader.token })));
    const description = (name: string) => (result.tools as Array<{ name: string; description: string }>).find((tool) => tool.name === name)!.description;
    for (const name of ["list_messages", "messages_since", "get_message", "search_messages"]) {
      expect(description(name)).toContain("inbound_email");
      expect(description(name)).toContain("feed_item");
    }
  });
});
