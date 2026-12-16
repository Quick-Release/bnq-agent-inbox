/**
 * Feed parsing and normalising (ADR 0014, spike 0009): `feedsmith` parses
 * RSS, Atom, RDF and JSON Feed, and this module maps its four output shapes
 * to one `FeedItem` per entry. feedsmith never expands entities or fetches
 * external ones (spike 0009), and leaves links, dates and Atom text
 * constructs as written; the mapping here does the rest.
 *
 * Every value is publisher text: the agent view cleans it on read, like mail.
 */
import { type AnyFeed, parseFeed } from "feedsmith";
import { htmlToText } from "./parse.ts";

/** Where an item's text came from: as in mail, `html_derived` means converted from HTML (ADR 0007). */
export type FeedTextSource = "text/plain" | "html_derived" | "none";

/** An enclosure as the publisher declared it (RSS `enclosure`, Atom `rel="enclosure"`, JSON Feed `attachments`); never downloaded. */
export interface FeedEnclosure {
  /** Absolute; an enclosure whose URL is missing or not `http(s)` is left out. */
  readonly url: string;
  /** A `type/subtype` media type, lower case, without parameters; null when absent or malformed. */
  readonly type: string | null;
  /** The declared size in bytes; null when absent or not a whole number. */
  readonly size: number | null;
}

/** At most this many enclosures are kept per feed item: a podcast episode has one. */
export const MAX_ENCLOSURES_PER_ITEM = 20;

/** One feed entry, normalised. Stored as is, as JSON, under the feed item's R2 prefix. */
export interface FeedItem {
  /** The feed's own id for the entry (RSS `guid`, Atom `id`, JSON Feed `id`), byte for byte. */
  readonly id: string | null;
  /** Plain text: Atom `html` and `xhtml` titles are converted. */
  readonly title: string | null;
  /** The entry's author name, else the feed's title. */
  readonly author: string | null;
  /** The publisher's date as written. */
  readonly date: string | null;
  /** The entry's link, absolute; null when it is missing or not an `http(s)` URL. */
  readonly link: string | null;
  /** Full content when there is any, else the summary. */
  readonly text: string | null;
  readonly textSource: FeedTextSource;
  readonly enclosures: ReadonlyArray<FeedEnclosure>;
}

export type ParsedFeed =
  | {
    readonly ok: true; readonly title: string | null; readonly items: ReadonlyArray<FeedItem>;
    /** RSS `<ttl>`: minutes the publisher asks to wait between fetches; `null` when absent. */
    readonly ttlMinutes: number | null;
  }
  | { readonly ok: false; readonly reason: "invalid_feed" };

/** A text value with its type: `text`, `html` or `xhtml` (Atom), or plain or HTML by field (RSS, JSON Feed). */
interface TypedText {
  readonly value: string;
  readonly html: boolean;
}

const present = (value: string | undefined | null): value is string => typeof value === "string" && value.trim() !== "";

const atomText = (text: { readonly value?: string; readonly type?: string } | undefined): TypedText | undefined =>
  text !== undefined && present(text.value) ? { value: text.value, html: text.type === "html" || text.type === "xhtml" } : undefined;

/** Text as an agent reads it: HTML through the mail converter, leading white space trimmed. */
const toText = async (text: TypedText | undefined): Promise<{ text: string | null; textSource: FeedTextSource }> => {
  if (text === undefined) return { text: null, textSource: "none" };
  if (!text.html) return { text: text.value.trimStart(), textSource: "text/plain" };
  return { text: (await htmlToText(text.value)).trimStart(), textSource: "html_derived" };
};

const plainTitle = async (title: TypedText | undefined): Promise<string | null> =>
  title === undefined ? null : (title.html ? (await htmlToText(title.value)) : title.value).trim() || null;

/** The link resolved against the feed URL; only `http:` and `https:` links are kept. */
const absoluteLink = (link: string | undefined, base: string): string | null => {
  if (!present(link) || !URL.canParse(link.trim(), base)) return null;
  const url = new URL(link.trim(), base);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
};

/**
 * An `xml:base` resolved against the base around it (entry, then feed, then
 * the final feed URL, spike 0009). One that does not resolve is ignored.
 */
const resolveBase = (base: string | undefined, outer: string): string =>
  present(base) && URL.canParse(base.trim(), outer) ? new URL(base.trim(), outer).href : outer;

/** An enclosure as the format gives it, before its URL is resolved. */
interface RawEnclosure {
  readonly url: string | undefined;
  readonly type: string | undefined;
  readonly size: number | string | undefined;
}

const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

const declaredType = (type: string | undefined): string | null => {
  const bare = type?.split(";")[0]?.trim().toLowerCase();
  return bare !== undefined && bare.length <= 255 && MEDIA_TYPE.test(bare) ? bare : null;
};

const declaredSize = (size: number | string | undefined): number | null => {
  const value = typeof size === "string" && /^\d+$/.test(size.trim()) ? Number(size.trim()) : size;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
};

const enclosures = (raw: ReadonlyArray<RawEnclosure>, base: string): FeedEnclosure[] =>
  raw.flatMap((enclosure) => {
    const url = absoluteLink(enclosure.url, base);
    return url === null ? [] : [{ url, type: declaredType(enclosure.type), size: declaredSize(enclosure.size) }];
  }).slice(0, MAX_ENCLOSURES_PER_ITEM);

/** What every format gives, before the text is converted. */
interface RawEntry {
  readonly id: string | undefined;
  readonly title: TypedText | undefined;
  readonly author: string | undefined;
  readonly date: string | undefined;
  readonly link: string | undefined;
  /** The entry's own `xml:base`, as written. */
  readonly base: string | undefined;
  /** Full content first, then the summary. */
  readonly bodies: ReadonlyArray<TypedText | undefined>;
  readonly enclosures: ReadonlyArray<RawEnclosure>;
}

const rawEntries = (parsed: AnyFeed<string>): { title: string | undefined; base: string | undefined; entries: RawEntry[] } => {
  switch (parsed.format) {
    case "rss":
    case "rdf": {
      const { feed } = parsed;
      // RSS and RDF items differ in their id, author and enclosure fields; read both shapes.
      const items = (feed.items ?? []) as ReadonlyArray<NonNullable<typeof feed.items>[number] & {
        readonly guid?: { readonly value?: string };
        readonly rdf?: { readonly about?: string };
        readonly authors?: ReadonlyArray<{ readonly name?: string }>;
        readonly pubDate?: string;
        readonly xml?: { readonly base?: string };
        readonly enclosures?: ReadonlyArray<{ readonly url?: string; readonly type?: string; readonly length?: number }>;
      }>;
      return {
        title: feed.title,
        base: (feed as { readonly xml?: { readonly base?: string } }).xml?.base,
        entries: items.map((item) => ({
          id: item.guid?.value ?? item.rdf?.about,
          title: present(item.title) ? { value: item.title, html: false } : undefined,
          author: item.authors?.find((author) => present(author.name))?.name ?? item.dc?.creators?.find(present),
          date: item.pubDate ?? item.dc?.dates?.[0],
          link: item.link,
          base: item.xml?.base,
          bodies: [
            present(item.content?.encoded) ? { value: item.content.encoded, html: true } : undefined,
            present(item.description) ? { value: item.description, html: true } : undefined,
          ],
          enclosures: (item.enclosures ?? []).map(({ url, type, length }) => ({ url, type, size: length })),
        })),
      };
    }
    case "atom": {
      const { feed } = parsed;
      return {
        title: atomText(feed.title)?.value,
        base: feed.xml?.base,
        entries: (feed.entries ?? []).map((entry) => ({
          id: entry.id,
          title: atomText(entry.title),
          author: entry.authors?.find((author) => present(author.name))?.name,
          date: entry.published ?? entry.updated,
          link: (entry.links ?? []).find((link) => link.rel === undefined || link.rel === "alternate")?.href,
          base: entry.xml?.base,
          // `src` content is never fetched (spec #195): only inline content counts.
          bodies: [entry.content?.src === undefined ? atomText(entry.content) : undefined, atomText(entry.summary)],
          enclosures: (entry.links ?? []).filter((link) => link.rel === "enclosure")
            .map(({ href, type, length }) => ({ url: href, type, size: length })),
        })),
      };
    }
    case "json": {
      const { feed } = parsed;
      return {
        title: feed.title,
        base: undefined,
        // JSON Feed requires an id; an item without one is dropped (spike 0009).
        entries: (feed.items ?? []).filter((item) => present(item.id)).map((item) => ({
          id: item.id,
          title: present(item.title) ? { value: item.title, html: false } : undefined,
          author: item.authors?.find((author) => present(author.name))?.name,
          date: item.date_published,
          link: item.url,
          base: undefined,
          bodies: [
            present(item.content_html) ? { value: item.content_html, html: true } : undefined,
            present(item.content_text) ? { value: item.content_text, html: false } : undefined,
            present(item.summary) ? { value: item.summary, html: false } : undefined,
          ],
          enclosures: (item.attachments ?? []).map(({ url, mime_type, size_in_bytes }) => ({ url, type: mime_type, size: size_in_bytes })),
        })),
      };
    }
  }
};

const feedTtl = (parsed: AnyFeed<string>): number | null => {
  const ttl = parsed.format === "rss" ? parsed.feed.ttl : undefined;
  return typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0 ? ttl : null;
};

/** Parses a feed body fetched from `feedUrl`; anything feedsmith refuses is `invalid_feed`. */
export const parseFeedItems = async (body: string, feedUrl: string): Promise<ParsedFeed> => {
  let parsed: AnyFeed<string>;
  try {
    parsed = parseFeed(body);
  } catch {
    return { ok: false, reason: "invalid_feed" };
  }
  const { title, base, entries } = rawEntries(parsed);
  const feedTitle = present(title) ? title.trim() : null;
  const feedBase = resolveBase(base, feedUrl);
  const items: FeedItem[] = [];
  for (const entry of entries) {
    const entryBase = resolveBase(entry.base, feedBase);
    items.push({
      id: typeof entry.id === "string" && entry.id !== "" ? entry.id : null,
      title: await plainTitle(entry.title),
      author: present(entry.author) ? entry.author.trim() : feedTitle,
      date: present(entry.date) ? entry.date.trim() : null,
      link: absoluteLink(entry.link, entryBase),
      ...(await toText(entry.bodies.find((text) => text !== undefined))),
      enclosures: enclosures(entry.enclosures, entryBase),
    });
  }
  return { ok: true, title: feedTitle, items, ttlMinutes: feedTtl(parsed) };
};

/**
 * An item link as compared for probable duplicates: the absolute link with
 * `http:` read as `https:`, without its `utm_*` parameters (any case) and
 * without its fragment. The query is always re-serialised, so two links that
 * differ only in how they encode the same parameters compare equal. Null when
 * the item has no link.
 */
export const normalisedFeedLink = (link: string | null): string | null => {
  if (link === null || !URL.canParse(link)) return null;
  const url = new URL(link);
  if (url.protocol === "http:") url.protocol = "https:";
  const params = new URLSearchParams(url.search);
  for (const name of [...params.keys()]) {
    if (name.toLowerCase().startsWith("utm_")) params.delete(name);
  }
  url.search = params.toString();
  url.hash = "";
  return url.href;
};

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Which value identifies a feed item (spec #195): the feed's id, else its resolved link, else its title and date. */
export type FeedItemKeyKind = "id" | "link" | "hash";

const sha256 = async (text: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

/**
 * The item's identity within its subscription: a hash of the subscription
 * id, the kind of value and the value. The kind is `id` (the feed's own id,
 * byte for byte), else `link` (the resolved item link), else `hash` (a hash
 * of the title and the date as written).
 */
export const feedItemKey = async (subscriptionId: string, item: FeedItem): Promise<string> => {
  const [kind, value]: readonly [FeedItemKeyKind, string] = item.id !== null
    ? ["id", item.id]
    : item.link !== null
    ? ["link", item.link]
    : ["hash", await sha256(JSON.stringify([item.title, item.date]))];
  return sha256(`${subscriptionId}\n${kind}\n${value}`);
};
