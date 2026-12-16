/**
 * The feed fetcher (ADR 0014): one HTTP request for a subscription's feed,
 * with a generic `User-Agent` and nothing that names a customer: no cookies,
 * no credentials, no organization or inbox id.
 *
 * Redirects are never followed by the runtime (`redirect: "manual"`), so every
 * hop can be checked against the URL rules before it is fetched. This module
 * returns what the server answered; deciding what each status means for the
 * subscription (backoff, `gone`, `moved`, conditional requests, body caps) is
 * the consumer's, in `feed-consumer.ts`.
 */

/** Names no customer; the same for every request (spec #195, story 33). */
export const FEED_USER_AGENT = "Mozilla/5.0 (compatible; FeedFetcher/1.0)";

const ACCEPT = [
  "application/rss+xml", "application/atom+xml", "application/feed+json", "application/rdf+xml",
  "application/xml;q=0.9", "text/xml;q=0.9", "application/json;q=0.8", "*/*;q=0.1",
].join(", ");

export type FetchOutcome =
  /** `200`: the body as text, its size in bytes, the URL it came from, and its validators. */
  | {
    readonly kind: "ok"; readonly status: 200; readonly body: string; readonly bytes: number; readonly url: string;
    readonly etag: string | null; readonly lastModified: string | null;
  }
  /** Any other status; its body is discarded unread. `304` may repeat or update the validators. */
  | {
    readonly kind: "status"; readonly status: number;
    readonly etag: string | null; readonly lastModified: string | null; readonly retryAfter: string | null;
  };

export interface FetchOptions {
  readonly timeoutMs: number;
  /** The last response's validators, sent as `If-None-Match` and `If-Modified-Since`. */
  readonly etag?: string | null;
  readonly lastModified?: string | null;
}

const conditionalHeaders = (options: FetchOptions): Record<string, string> => ({
  ...options.etag == null ? {} : { "if-none-match": options.etag },
  ...options.lastModified == null ? {} : { "if-modified-since": options.lastModified },
});

/** Fetches `url` once. Throws on a network failure or a timeout, like `fetch()`. */
export const fetchFeed = async (url: string, options: FetchOptions): Promise<FetchOutcome> => {
  const response = await fetch(url, {
    method: "GET",
    redirect: "manual",
    headers: { "user-agent": FEED_USER_AGENT, accept: ACCEPT, ...conditionalHeaders(options) },
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  const etag = response.headers.get("etag");
  const lastModified = response.headers.get("last-modified");
  if (response.status !== 200) {
    await response.body?.cancel();
    return { kind: "status", status: response.status, etag, lastModified, retryAfter: response.headers.get("retry-after") };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { kind: "ok", status: 200, body: new TextDecoder().decode(bytes), bytes: bytes.byteLength, url, etag, lastModified };
};
