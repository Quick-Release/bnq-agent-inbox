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
  /** `200`: the body as text, its size in bytes, and the URL it came from. */
  | { readonly kind: "ok"; readonly status: 200; readonly body: string; readonly bytes: number; readonly url: string }
  /** Any other status; its body is discarded unread. */
  | { readonly kind: "status"; readonly status: number };

export interface FetchOptions {
  readonly timeoutMs: number;
}

/** Fetches `url` once. Throws on a network failure or a timeout, like `fetch()`. */
export const fetchFeed = async (url: string, options: FetchOptions): Promise<FetchOutcome> => {
  const response = await fetch(url, {
    method: "GET",
    redirect: "manual",
    headers: { "user-agent": FEED_USER_AGENT, accept: ACCEPT },
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    return { kind: "status", status: response.status };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { kind: "ok", status: 200, body: new TextDecoder().decode(bytes), bytes: bytes.byteLength, url };
};
