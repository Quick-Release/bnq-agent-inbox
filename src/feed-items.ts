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

/** What every format gives, before the text is converted. */
interface RawEntry {
  readonly id: string | undefined;
  readonly title: TypedText | undefined;
  readonly author: string | undefined;
  readonly date: string | undefined;
  readonly link: string | undefined;
  /** Full content first, then the summary. */
  readonly bodies: ReadonlyArray<TypedText | undefined>;
}

const rawEntries = (parsed: AnyFeed<string>): { title: string | undefined; entries: RawEntry[] } => {
  switch (parsed.format) {
    case "rss":
    case "rdf": {
      const { feed } = parsed;
      // RSS and RDF items differ only in their id and author fields; read both shapes.
      const items = (feed.items ?? []) as ReadonlyArray<NonNullable<typeof feed.items>[number] & {
        readonly guid?: { readonly value?: string };
        readonly rdf?: { readonly about?: string };
        readonly authors?: ReadonlyArray<{ readonly name?: string }>;
        readonly pubDate?: string;
      }>;
      return {
        title: feed.title,
        entries: items.map((item) => ({
          id: item.guid?.value ?? item.rdf?.about,
          title: present(item.title) ? { value: item.title, html: false } : undefined,
          author: item.authors?.find((author) => present(author.name))?.name ?? item.dc?.creators?.find(present),
          date: item.pubDate ?? item.dc?.dates?.[0],
          link: item.link,
          bodies: [
            present(item.content?.encoded) ? { value: item.content.encoded, html: true } : undefined,
            present(item.description) ? { value: item.description, html: true } : undefined,
          ],
        })),
      };
    }
    case "atom": {
      const { feed } = parsed;
      return {
        title: atomText(feed.title)?.value,
        entries: (feed.entries ?? []).map((entry) => ({
          id: entry.id,
          title: atomText(entry.title),
          author: entry.authors?.find((author) => present(author.name))?.name,
          date: entry.published ?? entry.updated,
          link: (entry.links ?? []).find((link) => link.rel === undefined || link.rel === "alternate")?.href,
          // `src` content is never fetched (spec #195): only inline content counts.
          bodies: [entry.content?.src === undefined ? atomText(entry.content) : undefined, atomText(entry.summary)],
        })),
      };
    }
    case "json": {
      const { feed } = parsed;
      return {
        title: feed.title,
        entries: (feed.items ?? []).map((item) => ({
          id: item.id,
          title: present(item.title) ? { value: item.title, html: false } : undefined,
          author: item.authors?.find((author) => present(author.name))?.name,
          date: item.date_published,
          link: item.url,
          bodies: [
            present(item.content_html) ? { value: item.content_html, html: true } : undefined,
            present(item.content_text) ? { value: item.content_text, html: false } : undefined,
            present(item.summary) ? { value: item.summary, html: false } : undefined,
          ],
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
  const { title, entries } = rawEntries(parsed);
  const feedTitle = present(title) ? title.trim() : null;
  const items: FeedItem[] = [];
  for (const entry of entries) {
    items.push({
      id: typeof entry.id === "string" && entry.id !== "" ? entry.id : null,
      title: await plainTitle(entry.title),
      author: present(entry.author) ? entry.author.trim() : feedTitle,
      date: present(entry.date) ? entry.date.trim() : null,
      link: absoluteLink(entry.link, feedUrl),
      ...(await toText(entry.bodies.find((text) => text !== undefined))),
    });
  }
  return { ok: true, title: feedTitle, items, ttlMinutes: feedTtl(parsed) };
};

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * The item's identity within its subscription: a hash of the subscription
 * id, the kind of value and the value. The kind is `id`, the feed's own id;
 * undefined for an item without one, which is not stored.
 */
export const feedItemKey = async (subscriptionId: string, item: FeedItem): Promise<string | undefined> => {
  if (item.id === null) return undefined;
  const material = new TextEncoder().encode(`${subscriptionId}\n${"id"}\n${item.id}`);
  return hex(await crypto.subtle.digest("SHA-256", material));
};
