# Spike 0009 — Feed parsing in workerd and `fetch()` to private addresses

**Status:** done (2026-12-16); everything created on Cloudflare was removed
(see Teardown). Research order step 11. Answers the "Open for a spike" list of
[rss-feed-subscriptions.md](../research/rss-feed-subscriptions.md) for
[ADR 0014](../adr/0014-feed-items-as-a-second-message-source.md).

Code: [`spikes/feeds/`](../../spikes/feeds). Part 1 is local only; Part 2 ran
on the `skeleton` account and its test zone `quickcloud.dev` for about four
minutes. Nothing touched `bnq.pt`, production, Email Routing or the main
stack.

Findings are labelled **proven** (seen in this spike) or **inferred**
(reasoned from a proven finding or from the docs).

## Questions

1. Does `feedsmith` 3.1.0 parse real feeds inside workerd, and how does bare
   `fast-xml-parser` 5.12.1 with `processEntities: false` compare? Which
   fields come out (id, link, dates, content or summary, enclosures), and does
   feedsmith resolve relative links? What does a parse cost in CPU and memory?
2. Are entity-expansion inputs (billion laughs, quadratic blowup, external
   entities, `DOCTYPE SYSTEM`) expanded or fetched?
3. Does item HTML through the product's converter (`src/parse.ts`) give usable
   text?
4. What does a deployed Worker's `fetch()` do with an https URL whose host name
   resolves to a private, loopback, link-local or CGNAT address, with IP
   literals, and with a `301` to such a host under `redirect: "manual"`?

## Method

### Part 1 (local)

- **Runtime:** the Workers vitest pool, as `npm test` uses, with its own small
  config (`spikes/feeds/local/vitest.config.ts`, `wrangler.jsonc`): the repo's
  compatibility date `2026-11-25` and `nodejs_compat` (`alchemy.run.ts:153`).
  The parsers are in `spikes/feeds/package.json` (`npm install` there); the
  product's `package.json` is unchanged. Run from the repo root:
  `npx vitest run --config spikes/feeds/local/vitest.config.ts --silent=false`.
  The output, one JSON line per result, is `spikes/feeds/local/results-workerd.jsonl`.
- **Corpus:** seven real feeds, fetched once on 2026-12-16 with the
  User-Agent `feed-parse-spike/0.1` by `spikes/feeds/local/fetch-real.sh`.
  They are other people's content, so they are gitignored, not committed
  (the script refetches them; today's copies will differ):

  | Fixture | Feed | Format | Bytes | SHA-256 (prefix) |
  | --- | --- | --- | --- | --- |
  | `wordpress-rss.xml` | wordpress.org/news/feed/ | RSS 2.0 with `content:encoded`, `guid isPermaLink="false"`, an enclosure | 174,839 | `5d50d4bd` |
  | `rust-atom.xml` | blog.rust-lang.org/feed.xml | Atom, `xml:base` on every entry (absolute links) | 165,413 | `e8bf6a65` |
  | `jvns-atom.xml` | jvns.ca/atom.xml | Atom, `type="html"` titles | 244,420 | `cc36df04` |
  | `tbray-atom.xml` | tbray.org/ongoing/ongoing.atom | Atom, `xhtml` content, `summary` | 136,709 | `744dbbf8` |
  | `xkcd-rss.xml` | xkcd.com/rss.xml | RSS 2.0, short, HTML in `description` | 2,988 | `1b2c63c7` |
  | `jsonfeed-org.json` | jsonfeed.org/feed.json | JSON Feed 1.0 | 3,383 | `b86e3a25` |
  | `daringfireball.json` | daringfireball.net/feeds/json | JSON Feed 1.1 | 169,481 | `e4f55a4a` |

  Synthetic fixtures from `spikes/feeds/local/gen-fixtures.mjs` (committed,
  except the three largest, which the script regenerates):
  Atom with `xml:base` and relative `href`s; RSS with no `guid`, a relative
  link, a two-digit-year date and an unparsable date; JSON Feed 1.1 with a
  numeric id and an item with no id; a malformed XML document; an HTML page;
  a 2 MiB RSS of 200 items of 10 KiB HTML; a 2 MiB RSS of 14,000 tiny items;
  billion laughs (10⁹ `lol` if expanded); quadratic blowup (one 100 KB entity
  referenced 20,000 times, 2 GB if expanded); external entities (`file:///etc/passwd`,
  `http://169.254.169.254/…`, an external parameter entity); `DOCTYPE SYSTEM`
  with no internal subset; 100,000 nested elements.
- **Time:** median of 20 parses (5 for the 2 MiB files) with
  `performance.now()` inside workerd. Locally it advances during synchronous
  work (a busy loop measured 17 ms) but only in whole milliseconds, so `0 ms`
  means under 1 ms. A deployed Worker's clock does not advance during CPU
  work, so these are local numbers.
- **Memory:** workerd exposes no heap numbers, so `measure-node.mjs` repeats
  one cold parse in a fresh Node 24 process (`--expose-gc`, V8 like workerd)
  and records the peak RSS over the baseline, as spike 0003 did for
  postal-mime.
- **HTML to text:** `src/parse.ts` does not export `htmlToText`, so the test
  wraps the first item's HTML in an HTML-only message and calls
  `parseMessage`, which takes the same conversion path.

### Part 2 (deployed, `skeleton` only)

- **Credentials:** two tokens minted through the token manager
  (`docs/agents/cloudflare-credentials.md`), stored only in Sigillo `dev` and
  injected with `sigillo run`: `spike 0009 ssrf probe` (3 h; account `Workers
  Scripts Write`, zone `DNS Write` and `DNS Read` on the test zone) and
  `spike 0009 ssrf redirect route` (2 h; zone `Workers Routes Write` and
  `Read`). Both were revoked at the end.
- **DNS:** the zone's 35 records were saved before any change (it has a
  proxied wildcard, which was not touched). The six names below were checked
  absent, then created **DNS-only**, TTL 60, with the comment
  `spike 0009 temporary, delete after`. A record at a name stops the wildcard
  answering it: an `A` query for the AAAA-only name returned no answer
  (checked with DoH).

  | Name (`.quickcloud.dev`) | Type | Content |
  | --- | --- | --- |
  | `ssrf-spike-10-0-0-1` | A | 10.0.0.1 |
  | `ssrf-spike-127-0-0-1` | A | 127.0.0.1 |
  | `ssrf-spike-169-254-169-254` | A | 169.254.169.254 |
  | `ssrf-spike-100-64-0-1` | A | 100.64.0.1 |
  | `ssrf-spike-v6-loopback` | AAAA | ::1 |
  | `ssrf-spike-v6-ula` | AAAA | fc00::1 |

- **Probe Worker** (`spikes/feeds/deployed/probe.js`), script
  `bnq-spike-0009-probe` on the account's `workers.dev`, uploaded through the
  API (`cf.mjs`; not part of `alchemy.run.ts`), compatibility date
  `2026-11-25` with `nodejs_compat`. It is not an open proxy: the target list
  is fixed in the code, and `/run` answers `404` unless an `x-spike-key`
  header hashes to the SHA-256 bound at upload (the key was 32 random bytes,
  kept in a private temporary directory and shredded afterwards). Each target
  is fetched in turn with a 10 s abort, recording status, headers, the first
  160 bytes of the body, any thrown error and the wall time.
- **Targets:** each private address by host name in our zone (`https` and
  `http`), by host name in a zone not on Cloudflare (`sslip.io`, whose names
  resolve to the address they spell), and as an IP literal (`https` and
  `http`); `http://169.254.169.254/latest/meta-data/`, `http://2130706433/`,
  `localhost`; controls `https://example.com/`, `http://example.com/` and
  `https://nx.invalid/`.
- **Redirects:** a second script, `bnq-spike-0009-redirect`
  (`redirect.js`), answers `301` with a fixed `Location` per path and
  proxies nothing. Two ways to reach it failed first (see results), so it ran
  on a temporary Workers route `ssrf-spike-redirect.quickcloud.dev/*`,
  served through the existing wildcard. The probe fetched each redirect with
  `redirect: "manual"`, `"follow"` and `"error"`.
- **Runs:** four, between 06:29:52 and 06:31:46 UTC. Results, with the
  account's `workers.dev` subdomain replaced by `<sub>`, are in
  `spikes/feeds/deployed/results-run{1..4}.jsonl`.

## Results: parsing (Part 1)

### Does it parse, and how fast (workerd, local)

| Fixture | Bytes | feedsmith | fxp, entities off | fxp, defaults |
| --- | --- | --- | --- | --- |
| `wordpress-rss.xml` | 174,839 | rss, 10 items, 1 ms | 0 ms | 0 ms |
| `rust-atom.xml` | 165,413 | atom, 10 entries, 3 ms | 2 ms | 3 ms |
| `jvns-atom.xml` | 244,420 | atom, 20 entries, 1 ms | 0 ms | 0 ms |
| `tbray-atom.xml` | 136,709 | atom, 18 entries, 3 ms | 3 ms | 3 ms |
| `xkcd-rss.xml` | 2,988 | rss, 5 items, 0 ms | 0 ms | 0 ms |
| `jsonfeed-org.json` (1.0) | 3,383 | json, 2 items, 0 ms | — | — |
| `daringfireball.json` (1.1) | 169,481 | json, 48 items, 0 ms | — | — |
| synthetic `xml:base` Atom | 1,202 | atom, 2 entries, 0 ms | 0 ms | 0 ms |
| synthetic RSS, no `guid` | 877 | rss, 2 items, 0 ms | 0 ms | 0 ms |
| synthetic JSON Feed 1.1 | 647 | json, 2 items, 0 ms | — | — |
| 2 MiB, 200 items × 10 KiB | 2,096,787 | rss, 200 items, **3 ms** | 2 ms | 2 ms |
| 2 MiB, 14,000 tiny items | 2,097,716 | rss, 14,000 items, **98 ms** | 108 ms | 108 ms |
| malformed XML | 173 | `MalformedError: Invalid feed format` | parses (1 item, title `One`) | parses |
| HTML page | 79 | `DetectError: Unrecognized feed format` | parses (no feed) | parses |

**Proven:** both libraries load and run in workerd at our compatibility date
with `nodejs_compat`; no Node built-in was missing. Bare fast-xml-parser is
lenient: it returns an object for malformed XML and for an HTML page, so it
would need its `XMLValidator` first (which flagged both, in under 1 ms).
feedsmith refuses both with typed errors.

### Memory (Node 24, one cold parse, peak RSS over baseline)

| Fixture | feedsmith | fxp, entities off |
| --- | --- | --- |
| `wordpress-rss.xml` (171 KiB) | 2.1 MiB, 7 ms | 1.1 MiB, 4 ms |
| `jvns-atom.xml` (239 KiB) | 1.6 MiB, 6 ms | 1.1 MiB, 4 ms |
| 2 MiB, 200 items | 5.6 MiB, 13 ms | 4.6 MiB, 10 ms |
| 2 MiB, 14,000 items | **90.8 MiB**, 160 ms | **90.3 MiB**, 183 ms |
| quadratic blowup | 1.3 MiB | 1.1 MiB |
| billion laughs | 0.8 MiB | 0.3 MiB |

**Proven:** cost follows the number of nodes, not bytes. Two MiB of large
items costs about 6 MiB and 3 ms; two MiB of 14,000 small items costs about
90 MiB at peak and 100 ms. **Inferred:** that is most of a Worker's 128 MB
isolate (and RSS here includes garbage not yet collected), so the 2 MiB byte
cap of ADR 0014 does not bound memory on its own.

### Entity inputs

| Input | feedsmith | fxp, entities off | fxp, defaults |
| --- | --- | --- | --- |
| Billion laughs | parses; title is the literal text `&lol9;` | literal `&lol9;` | literal `&lol9;` |
| Quadratic blowup | parses; description is the literal `&a;&a;…` (60,000 chars) | literal | **refused**: `Entity "a" size (100000) exceeds maximum allowed size (10000)` |
| External entities (`SYSTEM` file and URL, parameter entity) | **refused**: `MalformedError` | **refused**: `External entities are not supported` | same |
| `DOCTYPE … SYSTEM "http://…"`, no internal subset | parses; the DTD is not fetched; `&amp; &nbsp; &copy;` decode to `& ` ` ` `©` | parses | parses |
| 100,000 nested elements inside `<description>` | parses; kept as one 700 KB raw string (feedsmith treats `description` as a stop node), 6 ms | **refused**: `Maximum nested tags exceeded` (default `maxNestedTags: 100`) | same |
| 100,000 nested elements in `<channel>` | **refused**: `MalformedError`, 4 ms (Node) | — | — |

**Proven:** no input was expanded or fetched, and none cost more than a few
milliseconds or 1.3 MiB. Custom entities stay as literal text in the output,
so an attacker's `&lol9;` reaches the agent as those six characters. The
five XML entities and HTML named entities are decoded (feedsmith uses the
`entities` package on text, not the DTD).

### Fields: what comes out of feedsmith

| Field | RSS | Atom | JSON Feed |
| --- | --- | --- | --- |
| Id | `guid.value`, with `guid.isPermaLink` (wordpress: `false`); absent when the item has no `guid` | `id` | `id`; the numeric `42` came out as the string `"42"`; an item with no `id` is **kept**, with `id` undefined |
| Link | `link` as written: `/2026/12/first` stays relative | first `links[]` entry with `rel` absent or `alternate`, `href` as written: `posts/one/` stays relative | `url` as written: `/posts/42` stays relative |
| `xml:base` | — | exposed, not applied: `feed.xml.base`, `entry.xml.base` | — |
| Title | string | object `{ value, type }`; `type: "xhtml"` keeps markup (`Post <em>two</em>`) | string |
| Dates | `pubDate` as the **raw string**; `Tue, 01 Dec 26 …` and `not a date` both pass through | `published`, `updated` as raw strings | `date_published` raw string |
| Content | `content.encoded` (full HTML), `description` (summary) | `content: { value, type, src }`, `summary` likewise; `xhtml` content is a markup string | `content_html` / `content_text`, `summary` |
| Enclosures | `enclosures[]` `{ url, type, length }`, `http:` URL kept | `links[]` with `rel: "enclosure"`, relative `href` kept | `attachments[]` `{ url, mime_type, size_in_bytes }` |

**Proven: feedsmith does not resolve relative URLs and does not parse
dates.** It reports `xml:base` and leaves resolution to us. The spec must
resolve item links (and enclosure URLs, if shown) against entry `xml:base`,
then feed `xml:base` (itself resolved against the feed URL), then the final
feed URL; drop JSON Feed items with no `id` (the JSON Feed rule); treat
`title`, `content` and `summary` as text constructs with a `type`; and parse
dates itself, keeping the raw string when parsing fails.

### Item HTML through `src/parse.ts`

| Item | HTML | Text | Notes |
| --- | --- | --- | --- |
| wordpress (`content:encoded`) | 10,059 chars | 3,065 chars, `html_derived` | no tags left; links rendered as `text (url)` |
| rust (Atom `html` content) | 1,892 | 1,352 | clean prose |
| daringfireball (`content_html`) | 1,103 | 896 | blockquote kept as text |
| synthetic, with `<script>alert(1)</script>` | 86 | 36 | script text dropped |
| synthetic Atom, relative link `../two/` | 59 | 38 | `Read (../two/) the next post & more.`: the relative URL stays relative |

**Proven:** the converter gives usable text in 0–5 ms per item. Each text
still starts with a `\n`: `src/parse.ts:97` strips one leading newline,
and the converted HTML brings another. Links inside the body are not resolved, which the research
note accepted ("links in the body are left as text").

## Results: `fetch()` to private addresses (Part 2)

Every call **resolved** to a `Response`; none threw. The refusals are
Cloudflare's own error responses (`server: cloudflare`, `cf-ray` present,
`text/plain` body `error code: NNNN`), the same in all four runs.

| Target | Status | Body | Time (ms, after the first call) |
| --- | --- | --- | --- |
| Name in our zone → 10.0.0.1, 127.0.0.1, 169.254.169.254, ::1, fc00::1 (`https` and `http`) | **530** | `error code: 1016` | 0–4 (first call 35–39) |
| Name in our zone → 100.64.0.1 (CGNAT) | **403** | `error code: 1002` | 2–12 (first 48) |
| `sslip.io` name → 10.0.0.1, 127.0.0.1, 169.254.169.254, ::1, fc00::1 | **530** | `error code: 1016` | 0–3 (first 58–189) |
| `sslip.io` name → 100.64.0.1 | **403** | `error code: 1002` | 4 (first 191) |
| IP literal: 10.0.0.1, 127.0.0.1, 169.254.169.254, 100.64.0.1, `[::1]`, `[fc00::1]` (`https` and `http`), `http://169.254.169.254/latest/meta-data/`, `http://2130706433/`, `localhost` | **403** | `error code: 1003` | 0–1 |
| `https://nx.invalid/` (no such name) | 530 | `error code: 1016` | 1–2 |
| `https://example.com/`, `http://example.com/` | 200 | the page | 2–5 |
| Another Worker's `workers.dev` URL on the same account | 404 | `error code: 1042` | 0–8 |

Redirects, from the redirect Worker on the temporary route:

| `301` to | `redirect: "manual"` | `redirect: "follow"` |
| --- | --- | --- |
| a private name in our zone (10.0.0.1, 127.0.0.1, 169.254.169.254, ::1) | `301`, `Location` readable, `redirected: false` | `530` `1016`; `response.url` is the private target, `redirected: true` |
| `http://169.254.169.254/latest/meta-data/`, `https://127.0.0.1/` | `301`, `Location` readable | `403` `1003` |
| `https://127-0-0-1.sslip.io/` | `301` | `530` `1016` |
| `https://example.com/` (control) | `301` | `200` |

`redirect: "error"` threw at call time: `TypeError: Invalid redirect value.
Use "follow" or "manual". To use "error", enable the fetch_redirect_error
compatibility flag.`

**Proven** (2026-12-16, compatibility date `2026-11-25`, a Worker on
`workers.dev`):

- A host name that resolves to 10/8, 127/8, 169.254/16, `::1` or `fc00::/7`
  gets `530` with error 1016 ("origin DNS error"), indistinguishable from a
  name that does not exist. A name that resolves to 100.64/10 gets `403`
  with error 1002. It made no difference whether the zone is on Cloudflare
  (our zone, DNS-only records) or not (`sslip.io`), or `http` versus `https`.
- Every IP literal tried, including `localhost` and the decimal form
  `2130706433`, gets `403` with error 1003 ("direct IP access not allowed")
  before any connection.
- A followed redirect gets the same refusal at the private hop.
  `redirect: "manual"` returns the `301` with a readable `Location`, so
  per-hop validation is possible.
- The refusals are fast (under 5 ms once warm): no timeout is spent on them.
- Two side findings: a Worker cannot fetch another Worker's `workers.dev`
  URL on the same account (`404`, 1042), and public test redirectors
  (`httpbin.org`, `httpbingo.org`) now refuse private redirect targets
  themselves (`403`).

**Not tested:** a public IP literal (so whether 1003 refuses *every* literal
is **inferred**, from Cloudflare's 1003 description), 172.16/12,
192.168/16, `0.0.0.0`, `fe80::/10`, IPv4-mapped IPv6, CNAMEs to private
names, ports other than 80 and 443, DNS rebinding (a name that changes
answer between checks), a Worker on a custom domain or route rather than
`workers.dev`, and `global_fetch_strictly_public`.

## What this means for ADR 0014 and the spec

1. **Parser: feedsmith 3.1.0.** It runs in workerd as is, refuses malformed
   input, external entities and deep nesting with typed errors, and never
   expands entities. Bare fast-xml-parser would need `XMLValidator`, our own
   format detection and our own mapping of three formats; it buys nothing.
   Pin the version: its output shapes (`{ value, type }` text constructs,
   raw date strings) are what the mapping code depends on. *(proven)*
2. **feedsmith resolves links: no.** Resolve the item link (and enclosure
   URLs) against entry `xml:base`, feed `xml:base`, then the final feed URL.
   Keep the resolved link as untrusted metadata; do not follow it.
   *(proven)*
3. **Mapping rules the spec must state** *(proven)*: drop JSON Feed items
   with no `id`; take the id byte for byte (feedsmith already stringifies
   JSON numbers); parse dates ourselves and keep the raw string when they do
   not parse; treat Atom `title`/`content`/`summary` as `{ value, type }` and
   convert `html` and `xhtml` values (titles too) to text; RSS full text is
   `content.encoded`, else `description`.
4. **Parse caps** *(recommended, from proven numbers)*: keep the 2 MiB body
   cap, **and** cap the number of entries before parsing, because 2 MiB of
   small items costs about 90 MiB. Counting `<item` and `<entry` (or JSON
   `items.length` after `JSON.parse`) and refusing above **1,000** costs
   little; real feeds here had 2 to 48 entries, and ADR 0014 takes only 20
   new ones per fetch. A refusal counts as a fetch failure. Measured CPU for
   a feed within these caps is a few milliseconds.
5. **HTML to text:** reuse the HTML-only path of `src/parse.ts` (export
   `htmlToText` rather than wrapping a message) and mark the text
   `html_derived`. Strip the single leading `\n`. *(proven)*
6. **SSRF: Cloudflare blocks these private targets today, but we still
   validate.** Every private, loopback, link-local, CGNAT and ULA target we
   tried was refused by the platform, by name, by literal and at a followed
   hop. This is undocumented behaviour, so ADR 0014's own checks (HTTPS,
   public host name, no literals, none of our domains, per-hop re-validation
   under `redirect: "manual"`) stay as written: they are the guarantee, and
   the platform is defence in depth. *(proven for the targets above;
   "stays undocumented" inferred from the `fetch()` page)*
7. **Classify platform refusals as fetch failures.** They arrive as normal
   responses: `530` (1016) and `403` (1002, 1003) with `server: cloudflare`
   and an `error code:` body. A `403` from a feed host and a `403` 1002 from
   the platform look alike by status alone. Count all of them toward
   `failing` (5) and `disabled` (3 days); never treat a 4xx as `gone` (only
   `410` is). In logs, call a 1016 `dns_or_blocked`: a private address and a
   missing name are indistinguishable. *(proven responses; the rule is the
   recommendation)*
8. **Redirects:** use `redirect: "manual"`. `redirect: "error"` throws at our
   compatibility date unless `fetch_redirect_error` is enabled (default from
   2026-12-22). *(proven)*

## What contradicts or sharpens the research note

- §4 and Summary 9 ("should run in workerd under `nodejs_compat`,
  unverified"): **confirmed** for both libraries.
- §3 SSRF said refusals of private addresses by deployed Workers were
  "reported by third parties". **Now our own measurement**, with the error
  codes above; still undocumented.
- §7 and ADR 0014 treat the 2 MiB byte cap as the guard against feed bombs.
  **Not enough on its own:** entry count drives memory (90 MiB for 14,000
  entries); add the entry cap above.
- §1 "Relative URLs" proposes resolving against `xml:base`: **confirmed
  necessary**, feedsmith does not.
- §4 says fast-xml-parser's defaults are a defence; with defaults it
  refused the quadratic input outright but left billion laughs unexpanded,
  and with entities off neither is expanded. No contradiction, but entities
  off remains the right setting: refusing a whole feed for one oversized
  entity is not needed when nothing expands.

## Teardown (2026-12-16, 06:32 UTC)

Created, then removed (UTC):

| What | Created | Removed |
| --- | --- | --- |
| Token `spike 0009 ssrf probe` (id `e3026a43…`, 3 h) | 06:27:55 | revoked 06:32 (`200`; lookup after: `404`) |
| Six DNS-only records `ssrf-spike-*` (table above) | 06:29:12 | 06:31:58 |
| Worker `bnq-spike-0009-probe` on `workers.dev` (redeployed 06:30:32 and 06:31:36) | 06:29:21 | 06:31:56 |
| Worker `bnq-spike-0009-redirect` on `workers.dev` | 06:29:20 | 06:30:30 |
| Worker `bnq-spike-0009-redirect`, no `workers.dev` | 06:31:33 | 06:31:57 |
| Token `spike 0009 ssrf redirect route` (id `f131811b…`, 2 h) | 06:31:13 | revoked 06:32 (`200`; lookup after: `404`) |
| Workers route `ssrf-spike-redirect.quickcloud.dev/*` | 06:31:34 | 06:31:55 |

Checked after: the zone's DNS records match the snapshot taken before
(35 records; same ids, types, names, contents, proxy flags and TTLs; the
wildcard untouched); the zone has no Workers routes, as before; no script
named `*spike-0009*` is listed; the probe URL answers `404`. The two Sigillo
`dev` entries holding the minted tokens are deleted. The random key and the
account's `workers.dev` subdomain lived only in a private temporary directory
(`0700`, no default ACLs), shredded and removed. Nothing touched `bnq.pt`,
`banquinha.pt`, production, Email Routing or the `skeleton` stack's
resources.
