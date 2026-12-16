/**
 * The entry cap of ADR 0014, checked before a feed is parsed: parsing costs
 * memory by the number of nodes, not bytes, and 2 MiB of 14,000 tiny items
 * peaked near 90 MiB (spike 0009). Counting is a scan of the text, so a feed
 * refused here never reaches the parser.
 */

/** An RSS `<item>` or Atom `<entry>` start tag, with or without a namespace prefix. */
const ENTRY_TAG = /<(?:[A-Za-z_][\w.-]*:)?(?:item|entry)[\s/>]/g;

/** A JSON Feed item: every member of the top-level `items` array opens an object. */
const JSON_START = /^\s*\{/;

/**
 * Counts the entries `body` would yield, without parsing it as a feed:
 * start tags for XML, `items` members for JSON Feed (whose `JSON.parse` is
 * far cheaper than a feed parser's tree). Stops counting past `limit`.
 */
export const countFeedEntries = (body: string, limit: number): number => {
  if (JSON_START.test(body)) {
    try {
      const items = (JSON.parse(body) as { items?: unknown } | null)?.items;
      return Array.isArray(items) ? items.length : 0;
    } catch {
      return 0;
    }
  }
  let count = 0;
  for (const _ of body.matchAll(ENTRY_TAG)) {
    count += 1;
    if (count > limit) break;
  }
  return count;
};

/** True when the feed has more entries than `limit` and must not be parsed. */
export const tooManyEntries = (body: string, limit: number): boolean => countFeedEntries(body, limit) > limit;
