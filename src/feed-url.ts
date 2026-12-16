/**
 * The feed URL check (ADR 0014): one rule for the URL Banquinha adds and,
 * later, for every redirect hop the fetcher follows. Cloudflare documents no
 * block on `fetch()` to private addresses (spike 0009), so the host must be a
 * public DNS name we do not own.
 *
 * The WHATWG URL parser lower-cases the host, turns an international name
 * into its A-label form, and rewrites an IPv4 address in any notation
 * (`0xC0.0.2.1`, `3221225985`, `127.1`, octal) into dotted decimal, so the
 * checks below see one form of each.
 */

export const FEED_URL_REFUSALS = ["malformed", "length", "scheme", "userinfo", "port", "ip_address", "host", "local_host", "own_domain"] as const;
/** Why a URL was refused; recorded in the audit, never shown as the URL. */
export type FeedUrlRefusal = (typeof FEED_URL_REFUSALS)[number];

export type FeedUrlCheck =
  | { readonly ok: true; readonly url: string; readonly host: string }
  | { readonly ok: false; readonly refused: FeedUrlRefusal };

/**
 * Names that resolve to the machine itself or to a private network:
 * `localhost` (RFC 6761), `.local` (mDNS, RFC 6762), `.internal` (private
 * use), `.arpa` (reverse lookups and `home.arpa`, RFC 8375).
 */
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".arpa"];

/** A DNS label in A-label form; `_` is allowed, as some hosting providers use it. */
const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;

const DOTTED_IPV4 = /^\d+\.\d+\.\d+\.\d+$/;

/** Control characters or white space anywhere: the parser would quietly drop or encode them. */
const UNSAFE_CHARACTERS = /[\p{Cc}\s]/u;

/**
 * Checks a feed URL and returns its normalised form: the host without a
 * trailing dot, no default port, no fragment. Path and query are kept as
 * given, so two URLs name the same feed only when the server would see the
 * same request. `ownHosts` holds lower-case host names without a trailing
 * dot: our stage domains, agent hosts and every custom mail domain.
 */
export const checkFeedUrl = (raw: string, ownHosts: ReadonlySet<string>, maxLength: number): FeedUrlCheck => {
  if (raw.length > maxLength) return { ok: false, refused: "length" };
  if (raw === "" || UNSAFE_CHARACTERS.test(raw) || !URL.canParse(raw)) return { ok: false, refused: "malformed" };
  const url = new URL(raw);
  if (url.protocol !== "https:") return { ok: false, refused: "scheme" };
  if (url.username !== "" || url.password !== "") return { ok: false, refused: "userinfo" };
  // The parser empties the port when it is the scheme's default (`:443`).
  if (url.port !== "") return { ok: false, refused: "port" };
  const host = url.hostname.endsWith(".") ? url.hostname.slice(0, -1) : url.hostname;
  if (host.startsWith("[") || DOTTED_IPV4.test(host)) return { ok: false, refused: "ip_address" };
  if (host === "localhost" || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return { ok: false, refused: "local_host" };
  const labels = host.split(".");
  if (host.length > 253 || labels.length < 2 || !labels.every((label) => LABEL.test(label))) return { ok: false, refused: "host" };
  // A numeric last label is never a top-level domain; the parser refuses most such hosts as bad IPv4 already.
  if (/^\d+$/.test(labels.at(-1)!)) return { ok: false, refused: "ip_address" };
  if (ownHosts.has(host)) return { ok: false, refused: "own_domain" };
  url.hostname = host;
  url.hash = "";
  const normalised = url.href;
  return normalised.length > maxLength ? { ok: false, refused: "length" } : { ok: true, url: normalised, host };
};

/**
 * A URL as the audit and logs may show it: no query or fragment, which can
 * hold a token, and no user name or password. `undefined` for a value that
 * is not a URL.
 */
export const urlWithoutQuery = (raw: string): { readonly url: string; readonly query: boolean } | undefined => {
  if (!URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  return { url: `${url.protocol}//${url.host}${url.pathname}`, query: url.search !== "" };
};
