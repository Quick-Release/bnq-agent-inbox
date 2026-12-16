/**
 * Faithful feed items (ticket #200, spec #195): whatever the feed's format or
 * quirks (spike 0009's gaps), the agent reads the post as published. Through
 * the fake feed host (seam A) and the agent API.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { RSS_HEADERS, rssFeed } from "./feed-host.ts";
import { feedRequests } from "./feed-host.ts";
import { ok } from "./agent-test-helpers.ts";
import { baselineThen, fetchedEvents, fetchFeedNow, listMessages, readAll, subscribedInbox } from "./feed-test-helpers.ts";
import atomFixture from "../spikes/feeds/local/fixtures/synthetic-xml-base.atom.xml?raw";
import jsonFeedFixture from "../spikes/feeds/local/fixtures/synthetic-jsonfeed-1.1.json?raw";
import noGuidFixture from "../spikes/feeds/local/fixtures/synthetic-no-guid.rss.xml?raw";
import quadratic from "../spikes/feeds/local/fixtures/attack-quadratic.rss.xml?raw";
import xxe from "../spikes/feeds/local/fixtures/attack-xxe.rss.xml?raw";
import doctypeSystem from "../spikes/feeds/local/fixtures/attack-doctype-system.rss.xml?raw";
import invalidFeed from "../spikes/feeds/local/fixtures/synthetic-invalid.xml?raw";
import htmlPage from "../spikes/feeds/local/fixtures/synthetic-html-page.xml?raw";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const RSS = RSS_HEADERS["content-type"];

describe("RSS items without a guid", () => {
  it("are delivered with absolute links, and a bad date is kept as flagged text", async () => {
    const setup = await subscribedInbox();
    await baselineThen(setup, RSS, rssFeed("No guid", []), noGuidFixture);

    const items = await readAll(setup.reader.token, setup.inbox.id);
    // Newest delivery first; the feed's first item was delivered first.
    expect(items.map(({ feed, untrusted }) => ({
      title: untrusted.subject?.value ?? null,
      link: feed?.item_url?.value ?? null,
      date: untrusted.date,
      text: untrusted.text?.value.trim(),
    }))).toEqual([
      {
        title: null,
        link: null,
        date: { value: "not a date", parsed: null, flags: ["unparseable"] },
        text: "Only a description, no title, no link.",
      },
      {
        title: "First",
        link: new URL("/2026/12/first", setup.url).href,
        date: { value: "Tue, 01 Dec 26 10:00:00 GMT", parsed: "2026-12-01T10:00:00.000Z", flags: [] },
        // Full content is preferred over the description.
        text: "Full content with and (/x) a link.",
      },
    ]);

    // Keyed by link and by title and date: the same items fetched again are not delivered twice.
    await fetchFeedNow(setup, RSS, noGuidFixture);
    expect(await readAll(setup.reader.token, setup.inbox.id)).toHaveLength(2);
  });
});

const EMPTY_ATOM = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title><id>x</id><updated>2026-12-01T00:00:00Z</updated></feed>';
const EMPTY_JSON = JSON.stringify({ version: "https://jsonfeed.org/version/1.1", title: "JSON synthetic", items: [] });

describe("links and enclosures", () => {
  it("resolves Atom links against the entry's xml:base, then the feed's", async () => {
    const setup = await subscribedInbox();
    await baselineThen(setup, "application/atom+xml", EMPTY_ATOM, atomFixture);

    const items = await readAll(setup.reader.token, setup.inbox.id);
    expect(items.map(({ feed, untrusted }) => [untrusted.subject?.value, feed?.item_url?.value, untrusted.enclosures])).toEqual([
      ["Post two", "https://other.example.org/archive/2026/two.html", []],
      ["Post one", "https://blog.example.org/posts/one/", [
        { url: { value: "https://blog.example.org/media/one.mp3", flags: [] }, declared_type: "audio/mpeg", declared_size: 12345 },
      ]],
    ]);
  });

  it("lists RSS enclosures and JSON Feed attachments as metadata and never fetches them", async () => {
    const rss = await subscribedInbox();
    await baselineThen(rss, RSS, rssFeed("No guid", []), noGuidFixture);
    const json = await subscribedInbox();
    await baselineThen(json, "application/feed+json", EMPTY_JSON, jsonFeedFixture);

    const [, first] = await readAll(rss.reader.token, rss.inbox.id);
    expect(first?.untrusted.enclosures).toEqual([
      { url: { value: "http://news.example.org/a.mp3", flags: [] }, declared_type: "audio/mpeg", declared_size: 999 },
    ]);
    // The item without an id is dropped (the JSON Feed rule).
    const items = await readAll(json.reader.token, json.inbox.id);
    expect(items.map(({ feed, untrusted }) => [untrusted.subject?.value, feed?.item_url?.value, untrusted.enclosures])).toEqual([
      ["Numeric id", new URL("/posts/42", json.url).href, [
        { url: { value: "https://json.example.org/a.mp3", flags: [] }, declared_type: "audio/mpeg", declared_size: 100 },
      ]],
    ]);
    // The fake host answers every URL it is asked for, so an enclosure fetch would show up here.
    expect(await feedRequests("http://news.example.org/a.mp3")).toEqual([]);
    expect(await feedRequests("https://json.example.org/a.mp3")).toEqual([]);
  });
});

describe("probable duplicates", () => {
  it("delivers a re-published post with a new id and flags it as a probable duplicate of the first", async () => {
    const setup = await subscribedInbox();
    const post = { guid: "post-1", title: "Walrus", link: "/2026/12/walrus", html: "<p>Walrus</p>" };
    await baselineThen(setup, RSS, rssFeed("Blog", []), rssFeed("Blog", [post]));
    // Same post, new guid, and the link with a fragment: still the same page.
    await fetchFeedNow(setup, RSS, rssFeed("Blog", [{ ...post, guid: "post-1-republished", link: "/2026/12/walrus#top" }, post]));

    const [republished, original] = await readAll(setup.reader.token, setup.inbox.id);
    expect(original?.duplicate_of).toBeNull();
    expect(republished?.duplicate_of).toBe(original?.id);
    expect(republished?.feed?.item_url?.value).toBe(new URL("/2026/12/walrus#top", setup.url).href);
  });

  it("reads an http link as https and ignores utm_ parameters, keeping the other query parameters", async () => {
    const setup = await subscribedInbox();
    const post = { guid: "p", title: "Walrus", link: "https://news.example.net/walrus?id=7", html: "<p>Walrus</p>" };
    await baselineThen(setup, RSS, rssFeed("Blog", []), rssFeed("Blog", [post]));
    const tracked = { ...post, guid: "p-tracked", link: "http://news.example.net/walrus?utm_source=rss&id=7&UTM_Medium=feed" };
    const otherId = { ...post, guid: "p-other", link: "https://news.example.net/walrus?id=8&utm_source=rss" };
    await fetchFeedNow(setup, RSS, rssFeed("Blog", [otherId, tracked, post]));

    const all = await readAll(setup.reader.token, setup.inbox.id);
    const byLink = (link: string) => all.find((m) => m.feed?.item_url?.value === link);
    const [original, republished, other] = [byLink(post.link), byLink(tracked.link), byLink(otherId.link)];
    expect(all).toHaveLength(3);
    expect(republished?.duplicate_of).toBe(original?.id);
    // The link as the feed gave it: only the comparison ignores scheme and utm_.
    expect(republished?.feed?.item_url?.value).toBe(tracked.link);
    expect(other?.duplicate_of).toBeNull();
  });

  it("flags a post that another subscription of the inbox already delivered", async () => {
    const first = await subscribedInbox();
    const url = `${first.url}?second`;
    const { subscription } = ok(await first.org.addFeedSubscription(first.inbox.id, url));
    const second = { ...first, url, subscriptionId: subscription.subscriptionId };
    const post = { guid: "a", title: "Shared", link: "https://news.example.net/shared", html: "<p>x</p>" };
    await baselineThen(first, RSS, rssFeed("A", []), rssFeed("A", [post]));
    await baselineThen(second, RSS, rssFeed("B", []), rssFeed("B", [{ ...post, guid: "b" }]));

    const [later, earlier] = await readAll(first.reader.token, first.inbox.id);
    expect(later?.duplicate_of).toBe(earlier?.id);
  });
});

describe("item caps", () => {
  /** 25 items, every guid new on each call, as a feed that rewrites its ids does. */
  const rewritten = (round: number) =>
    rssFeed("Flood", Array.from({ length: 25 }, (_, i) => ({ guid: `round-${round}-item-${i}`, title: `Item ${i}` })));

  it("delivers at most 20 new items per fetch and 100 per subscription per day, and logs the overflow", async () => {
    const setup = await subscribedInbox();
    const day = Date.UTC(2026, 11, 16);
    vi.setSystemTime(day + 10 * 60 * 60 * 1000);
    const info = vi.spyOn(console, "info");
    await fetchFeedNow(setup, RSS, rssFeed("Flood", []));
    // The newest delivery's sequence: how many items the inbox has received.
    const delivered = async () => ((await listMessages(setup.reader.token, setup.inbox.id)).messages[0]?.["delivery_sequence"] as number | undefined) ?? 0;

    const perFetch: number[] = [];
    for (let round = 1; round <= 6; round++) {
      const before = await delivered();
      await fetchFeedNow(setup, RSS, rewritten(round));
      perFetch.push((await delivered()) - before);
    }
    expect(perFetch).toEqual([20, 20, 20, 20, 20, 0]);
    // Each fetch delivers the held items first: the backlog grows by 5 a fetch, and by all 25 once the day's 100 are used.
    expect(fetchedEvents(info, setup.subscriptionId).map(({ itemsNew, itemsOverCap, itemsHeld }) => [itemsNew, itemsOverCap, itemsHeld]))
      .toEqual([[0, 0, 0], [20, 5, 5], [20, 10, 10], [20, 15, 15], [20, 20, 20], [20, 25, 25], [0, 25, 50]]);

    // A new UTC day starts a new allowance.
    vi.setSystemTime(day + 24 * 60 * 60 * 1000);
    await fetchFeedNow(setup, RSS, rewritten(7));
    expect(await delivered()).toBe(120);
    // The 20 oldest held items arrive; the 25 new ones join the backlog.
    expect(fetchedEvents(info, setup.subscriptionId).at(-1)).toMatchObject({ itemsNew: 20, itemsOverCap: 25, itemsHeld: 55 });
  });

  it("delivers the items held back by the per-fetch cap on the next fetch", async () => {
    const setup = await subscribedInbox();
    await fetchFeedNow(setup, RSS, rssFeed("Busy", []));
    const busy = rssFeed("Busy", Array.from({ length: 30 }, (_, i) => ({ guid: `post-${i}`, title: `Post ${i}` })));
    await fetchFeedNow(setup, RSS, busy);
    await fetchFeedNow(setup, RSS, busy);

    const titles = (await readAll(setup.reader.token, setup.inbox.id)).map(({ untrusted }) => untrusted.subject?.value);
    expect(titles).toHaveLength(30);
    expect(new Set(titles).size).toBe(30);
  });
});

describe("hostile and broken feeds", () => {
  it("keeps a quadratic-blowup entity as literal text", async () => {
    const setup = await subscribedInbox();
    await baselineThen(setup, RSS, rssFeed("Q", []), quadratic);
    const [item] = await readAll(setup.reader.token, setup.inbox.id);
    // Expanded, the description would be 2 GB; the references stay as written.
    expect(item?.untrusted.text?.value).toMatch(/^(&a;)+$/);
  });

  it("never fetches a DOCTYPE's DTD, and decodes only the standard entities", async () => {
    const setup = await subscribedInbox();
    await baselineThen(setup, RSS, rssFeed("D", []), doctypeSystem);
    const items = await readAll(setup.reader.token, setup.inbox.id);
    expect(items.map(({ untrusted }) => untrusted.subject?.value)).toEqual(["t"]);
    expect(await feedRequests("http://attacker.example/rss.dtd")).toEqual([]);
  });

  it.each([
    ["external entities", xxe],
    ["malformed XML", invalidFeed],
    ["an HTML page", htmlPage],
  ])("delivers nothing from %s and fetches nothing else", async (_name, body) => {
    const setup = await subscribedInbox();
    const info = vi.spyOn(console, "info");
    await baselineThen(setup, RSS, rssFeed("Fine", []), body);
    expect((await listMessages(setup.reader.token, setup.inbox.id)).messages).toEqual([]);
    // The baseline's fetch is the only `feed.fetched`; the refused body is a fetch error.
    expect(fetchedEvents(info, setup.subscriptionId)).toHaveLength(1);
    const errors = info.mock.calls.map(([entry]) => entry as Record<string, unknown>)
      .filter((entry) => entry["event"] === "feed.fetch-error" && entry["subscriptionId"] === setup.subscriptionId);
    expect(errors).toMatchObject([{ status: 200, reason: "invalid_feed" }]);
    expect(await feedRequests("http://169.254.169.254/latest/meta-data/")).toEqual([]);
    expect(await feedRequests("http://attacker.example/evil.dtd")).toEqual([]);
  });
});
