/**
 * The feed fetcher (ADR 0016, spike 0009): the HTTP requests for one fetch of
 * a subscription's feed, with a generic `User-Agent` and nothing that names a
 * customer: no cookies, no credentials, no organization or inbox id.
 *
 * Redirects are never followed by the runtime (`redirect: "manual"`): each
 * `Location` is checked against the URL rules (`checkFeedUrl`) before it is
 * fetched, at most `maxRedirects` of them. The body is read as a stream and
 * abandoned past `maxBodyBytes`, and one deadline covers every request and
 * body of the fetch. Cloudflare's own refusals of private targets are told
 * apart from the feed host's answers. The last response's validators go on
 * every request as `If-None-Match` and `If-Modified-Since` (ticket #198).
 * This module reports what happened;
 * what it means for the subscription (backoff, `gone`, conditional requests)
 * is the consumer's, in `feed-consumer.ts`.
 */
import type { FeedErrorReasonV1 } from "./contract/provisioning.ts";
import type { FeedUrlCheck, FeedUrlRefusal } from "./feed-url.ts";

/** Names no customer; the same for every request (spec #195, story 33). */
export const FEED_USER_AGENT = "Mozilla/5.0 (compatible; FeedFetcher/1.0)";

const ACCEPT = [
  "application/rss+xml", "application/atom+xml", "application/feed+json", "application/rdf+xml",
  "application/xml;q=0.9", "text/xml;q=0.9", "application/json;q=0.8", "*/*;q=0.1",
].join(", ");

/**
 * Cloudflare's refusals of a private or unreachable target, by status and the
 * code in their `error code: NNNN` body (spike 0009): 1016 a name that
 * resolves to a private address or to nothing, 1002 a name that resolves to
 * shared address space (100.64/10), 1003 an IP literal.
 */
export const PLATFORM_REFUSALS = { 530: [1016], 403: [1002, 1003] } as const satisfies Record<number, ReadonlyArray<number>>;
export type PlatformRefusalCode = 1016 | 1002 | 1003;

/** Long enough for `error code: NNNN` and a line end; a refusal body is no longer. */
const REFUSAL_BODY_BYTES = 64;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const PERMANENT = new Set([301, 308]);

/** Why the fetch failed, with what the logs may say about it. */
export interface FetchFailure {
  readonly kind: "failed";
  readonly reason: FeedErrorReasonV1;
  /** The URL whose request failed, or the refused redirect target when it is a URL. */
  readonly url: string;
  /** The status of the response that failed, when there was one. */
  readonly status?: number;
  readonly platformCode?: PlatformRefusalCode;
  readonly urlRefusal?: FeedUrlRefusal;
}

export type FetchOutcome = (
  /** `200`: the body as text, its size in bytes, the URL it came from (the last hop), and its validators. */
  | {
    readonly kind: "ok"; readonly status: 200; readonly body: string; readonly bytes: number; readonly url: string;
    readonly etag: string | null; readonly lastModified: string | null;
  }
  /** Any other final status; its body is discarded unread. `304` may repeat or update the validators. */
  | {
    readonly kind: "status"; readonly status: number;
    readonly etag: string | null; readonly lastModified: string | null; readonly retryAfter: string | null;
  }
  /**
   * A permanent redirect (`301`/`308`) to another host, before any temporary
   * one: not fetched. `to` passed the URL check.
   */
  | { readonly kind: "moved"; readonly to: string }
  | FetchFailure
) & {
  /**
   * Set when permanent redirects within the feed's host, before any
   * temporary one, led to a new URL: the subscription's URL from now on.
   */
  readonly permanentUrl?: string;
};

export interface FetchOptions {
  /** One deadline for every request and body of the fetch. */
  readonly timeoutMs: number;
  readonly maxBodyBytes: number;
  readonly maxRedirects: number;
  /** The URL check (`checkFeedUrl` with our own hosts), run on every `Location`. */
  readonly checkUrl: (raw: string) => FeedUrlCheck;
  /** The last response's validators, sent as `If-None-Match` and `If-Modified-Since`. */
  readonly etag?: string | null;
  readonly lastModified?: string | null;
}

const conditionalHeaders = (options: FetchOptions): Record<string, string> => ({
  ...options.etag == null ? {} : { "if-none-match": options.etag },
  ...options.lastModified == null ? {} : { "if-modified-since": options.lastModified },
});

const request = (url: string, options: FetchOptions, signal: AbortSignal) =>
  fetch(url, {
    method: "GET", redirect: "manual", headers: { "user-agent": FEED_USER_AGENT, accept: ACCEPT, ...conditionalHeaders(options) }, signal,
  });

/**
 * Reads at most `limit` bytes; `undefined` once the body runs past it, after
 * cancelling the rest. The deadline cancels a stalled read and then throws,
 * so a cut-off body is never taken for a whole one.
 */
const readCapped = async (body: ReadableStream<Uint8Array>, limit: number, signal: AbortSignal): Promise<Uint8Array | undefined> => {
  const reader = body.getReader();
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", stop);
  try {
    return await readAll(reader, limit, signal);
  } finally {
    signal.removeEventListener("abort", stop);
  }
};

const readAll = async (reader: ReadableStreamDefaultReader<Uint8Array>, limit: number, signal: AbortSignal) => {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    signal.throwIfAborted();
    const { done, value } = await reader.read();
    signal.throwIfAborted();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

/** The code of a Cloudflare refusal, or `undefined` when the response is the host's own. */
const platformRefusal = async (response: Response, signal: AbortSignal): Promise<PlatformRefusalCode | undefined> => {
  const codes: ReadonlyArray<number> | undefined = PLATFORM_REFUSALS[response.status as keyof typeof PLATFORM_REFUSALS];
  if (codes === undefined || response.body === null) return undefined;
  // A longer body is the host's own page.
  const head = await readCapped(response.body, REFUSAL_BODY_BYTES, signal);
  if (head === undefined) return undefined;
  const match = /^error code: (\d{4})\s*$/.exec(new TextDecoder().decode(head));
  const code = match === null ? undefined : Number(match[1]);
  return code !== undefined && codes.includes(code) ? code as PlatformRefusalCode : undefined;
};

const isTimeout = (error: unknown, signal: AbortSignal) =>
  signal.aborted || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"));

/**
 * Fetches the feed at `url` (already checked), following up to
 * `maxRedirects` redirects. Never throws for what the network or the host
 * did: a timeout, a network failure, a refused hop or an oversized body is a
 * `failed` outcome with its reason.
 */
export const fetchFeed = async (url: string, options: FetchOptions): Promise<FetchOutcome> => {
  const signal = AbortSignal.timeout(options.timeoutMs);
  const host = new URL(url).hostname;
  let current = url;
  let permanentUrl: string | undefined;
  /** Still on permanent redirects only: a later permanent one may update the stored URL. */
  let permanentSoFar = true;
  let redirects = 0;
  const withUrl = <T extends object>(outcome: T) => permanentUrl === undefined ? outcome : { ...outcome, permanentUrl };
  const failed = (reason: FeedErrorReasonV1, at: string, detail: Partial<FetchFailure> = {}): FetchOutcome =>
    withUrl({ kind: "failed" as const, reason, url: at, ...detail });

  // The stored URL passed the rules when it was added; checked again, as our own hosts can grow (a new custom mail domain).
  const start = options.checkUrl(url);
  if (!start.ok) return failed("url_refused", url, { urlRefusal: start.refused });
  try {
    for (;;) {
      const response = await request(current, options, signal);
      if (REDIRECTS.has(response.status)) {
        await response.body?.cancel();
        if (redirects === options.maxRedirects) return failed("too_many_redirects", current, { status: response.status });
        const location = response.headers.get("location");
        if (location === null || !URL.canParse(location, current)) return failed("http_status", current, { status: response.status });
        const target = new URL(location, current).href;
        const checked = options.checkUrl(target);
        if (!checked.ok) return failed("redirect_refused", target, { status: response.status, urlRefusal: checked.refused });
        redirects += 1;
        if (PERMANENT.has(response.status) && permanentSoFar) {
          if (checked.host !== host) return withUrl({ kind: "moved" as const, to: checked.url });
          permanentUrl = checked.url === url ? undefined : checked.url;
        } else {
          permanentSoFar = false;
        }
        current = checked.url;
        continue;
      }
      const etag = response.headers.get("etag");
      const lastModified = response.headers.get("last-modified");
      if (response.status !== 200) {
        const code = await platformRefusal(response, signal);
        await response.body?.cancel().catch(() => undefined);
        if (code !== undefined) return failed("platform_refused", current, { status: response.status, platformCode: code });
        return withUrl({ kind: "status" as const, status: response.status, etag, lastModified, retryAfter: response.headers.get("retry-after") });
      }
      const declared = Number(response.headers.get("content-length") ?? Number.NaN);
      if (declared > options.maxBodyBytes) {
        await response.body?.cancel();
        return failed("too_large", current, { status: 200 });
      }
      const bytes = response.body === null ? new Uint8Array() : await readCapped(response.body, options.maxBodyBytes, signal);
      if (bytes === undefined) return failed("too_large", current, { status: 200 });
      return withUrl({ kind: "ok" as const, status: 200 as const, body: new TextDecoder().decode(bytes), bytes: bytes.byteLength, url: current, etag, lastModified });
    }
  } catch (error) {
    return failed(isTimeout(error, signal) ? "timeout" : "network_error", current);
  }
};
