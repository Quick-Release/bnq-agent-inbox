/**
 * The tests' side of the fake feed host (`test/fake-feed-host.ts`, seam A):
 * scripts a feed URL's response and reads the requests it received.
 */
import { CONTROL_ORIGIN, type ScriptedResponse, type SeenRequest } from "./fake-feed-host.ts";

export const scriptFeed = async (url: string, response: ScriptedResponse): Promise<void> => {
  const answer = await fetch(`${CONTROL_ORIGIN}/script`, { method: "PUT", body: JSON.stringify({ url, response }) });
  if (answer.status !== 204) throw new Error(`fake feed host refused the script: ${answer.status}`);
};

export const feedRequests = async (url: string): Promise<SeenRequest[]> =>
  (await fetch(`${CONTROL_ORIGIN}/requests?url=${encodeURIComponent(url)}`)).json();

/** A feed host name no other test uses. */
export const freshFeedHost = (stem = "blog") => `${stem}-${crypto.randomUUID().slice(0, 8)}.example.com`;

export interface RssEntry {
  readonly guid: string;
  readonly title: string;
  readonly link?: string;
  readonly author?: string;
  readonly pubDate?: string;
  readonly html?: string;
}

/** An RSS 2.0 feed with `content:encoded` items. */
export const rssFeed = (title: string, entries: ReadonlyArray<RssEntry>): string => `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${title}</title>
    <link>https://example.com/</link>
    <description>Test feed</description>
${entries.map((entry) => `    <item>
      <guid isPermaLink="false">${entry.guid}</guid>
      <title>${entry.title}</title>
${entry.link === undefined ? "" : `      <link>${entry.link}</link>\n`}${entry.author === undefined ? "" : `      <dc:creator>${entry.author}</dc:creator>\n`}${entry.pubDate === undefined ? "" : `      <pubDate>${entry.pubDate}</pubDate>\n`}${entry.html === undefined ? "" : `      <content:encoded><![CDATA[${entry.html}]]></content:encoded>\n`}    </item>`).join("\n")}
  </channel>
</rss>
`;

export const RSS_HEADERS = { "content-type": "application/rss+xml; charset=utf-8" } as const;
