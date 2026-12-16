# Research: RSS and Atom feed subscriptions as inbox messages

- **Question:** can an inbox subscribe to RSS, Atom or JSON feeds and present each new feed item as a message, beside regular received mail, so that an agent reading the inbox picks it up and decides what to do? The use case: a company has no newsletter but has an active blog with a feed, and its posts should reach an agent inbox. This note covers the feed formats and polling etiquette, the Cloudflare mechanics for fetching on a schedule, parsing in a Worker, how feed items would fit the ingestion path, sender policy and the agent's view, the zero-code alternative of an external RSS-to-email service, and abuse limits.
- **Date researched:** 2026-12-16
- **Method:** I read primary sources only. Nothing ran against Cloudflare, Sigillo or production, and no code changed.
  - This repo at `6df695f` (`main`, after PR #193): `src/index.ts`, `src/ingest.ts`, `src/inbox-do.ts`, `src/sender-policy.ts`, `src/message-view.ts`, `src/parse.ts`, `src/scheduled.ts`, `src/agent-api.ts`, `src/agent-operations.ts`, `src/contract/provisioning.ts`, `alchemy.run.ts`, `ingestion-limits.ts`, `wrangler.test.jsonc`, ADRs 0002, 0004, 0005, 0007 and 0010, `GLOSSARY.md`, `docs/features/README.md`. In this note, `file:line` refers to that commit.
  - Specs: [RSS 2.0.11](https://www.rssboard.org/rss-specification) (RSS Advisory Board), [RFC 4287](https://www.rfc-editor.org/rfc/rfc4287.html) (Atom), [JSON Feed 1.1](https://www.jsonfeed.org/version/1.1/), [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html) (HTTP semantics, read from the `.txt`), [RFC 6585](https://www.rfc-editor.org/rfc/rfc6585.html) (429), [WebSub](https://www.w3.org/TR/websub/) (W3C Recommendation).
  - Cloudflare docs on developers.cloudflare.com: Workers [limits](https://developers.cloudflare.com/workers/platform/limits/), [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), [`fetch()`](https://developers.cloudflare.com/workers/runtime-apis/fetch/), [compatibility flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/), [TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/), [HTMLRewriter](https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/), Durable Objects [alarms](https://developers.cloudflare.com/durable-objects/api/alarms/) and [limits](https://developers.cloudflare.com/durable-objects/platform/limits/).
  - Libraries, as published on npm on 2026-12-16 (`npm pack`, read unbuilt): `fast-xml-parser` 5.12.1 and its [entities doc](https://github.com/NaturalIntelligence/fast-xml-parser/blob/master/docs/v4%2C%20v5/5.Entities.md), `feedsmith` 3.1.0 ([repo](https://github.com/macieklamberski/feedsmith)), `@rowanmanning/feed-parser` 2.1.5 ([repo](https://github.com/rowanmanning/feed-parser)), `rss-parser` 3.13.0 (npm metadata only).
  - Services' own pages: [Blogtrottr](https://blogtrottr.com/) and its [pricing](https://blogtrottr.com/pricing), [FeedRabbit](https://feedrabbit.com/), Mailchimp's [RSS campaigns help page](https://mailchimp.com/help/share-your-blog-posts-with-mailchimp/).
- **Builds on:** [ingestion-idempotency-and-memory.md](ingestion-idempotency-and-memory.md), [threat-model-mail-security.md](threat-model-mail-security.md), [agent-read-api.md](agent-read-api.md), [data-protection.md](data-protection.md); ADRs [0005](../adr/0005-ingestion-idempotency-and-limits.md), [0007](../adr/0007-sender-policy-and-untrusted-content.md), [0010](../adr/0010-data-protection-retention-and-erasure.md).

## Summary: what this implies

1. **Yes, it is feasible on the current stack, and it needs no new Cloudflare product.** The existing `*/15` cron (`alchemy.run.ts:158`), a queue for fan-out, the inbox Durable Object and R2 cover it. A blog does not need to be polled more often than every 15 minutes or so. One cron run may last 15 minutes of wall time, and Workers Paid allows 10,000 subrequests per invocation by default ([limits, Subrequests](https://developers.cloudflare.com/workers/platform/limits/#subrequests); [Duration](https://developers.cloudflare.com/workers/platform/limits/#duration)).
2. **Do not synthesize an RFC 5322 message and push it through `email()` or the ingestion consumer.** The sender policy delivers only mail whose *first* `Authentication-Results` field is Cloudflare's with `dmarc=pass` (`src/sender-policy.ts:102-122`, ADR 0007 rule 1). A synthesized message has no such field, so every feed item would be quarantined as `auth_unavailable` (`src/sender-policy.ts:108`). The only way through would be to forge Cloudflare's verdict in our own code, which is exactly the forgery ADR 0007 exists to resist. It would also make a feed item look like authenticated mail to agents.
3. **Recommended: a second message *source*, stored in the same `messages` table and served through the same read API.** The agent view already carries `source: "inbound_email"` and `trust: "untrusted_sender_content"` as single-value literals (`src/message-view.ts:184-185`, `:228-229`). It was designed for exactly this widening (ADR 0007 "every message carries provenance fields"). A feed item becomes `source: "feed_item"` with its own provenance block in place of `auth`, gets a delivery sequence, and shows up in `messages_since`, list and search, with message state, labels and decisions as for mail. The agent needs no new tool to *read* feed items, only to tell them apart. The catch: inbox DO migrations run only at inbox creation (`src/inbox-do.ts:62-67`, `:328-331`), so existing inboxes cannot gain the new columns without a new migration path (§5).
4. **Trust model: a subscription is the allowlist.** An owner or admin chose the feed URL through Banquinha (a `write` method, ADR 0004). Fetched over HTTPS, the host is authenticated by TLS, much as DMARC authenticates the author domain. Feed items are therefore delivered without quarantine, but their content stays untrusted for prompt injection, exactly as allowlisted mail (ADR 0007: labelling is "defence in depth, not the boundary"). A feed item never satisfies, and is never affected by, the inbox's email sender policy.
5. **Identity and deduplication:** use the feed's own item id (RSS `guid`, Atom `atom:id`, JSON Feed `id`), scoped to the subscription, as the idempotency key. Fall back to the item link, then to a hash of title and date. All three formats promise a stable id ([RSS guid](https://www.rssboard.org/rss-specification#ltguidgtSubelementOfLtitemgt); [RFC 4287 §4.2.6](https://www.rfc-editor.org/rfc/rfc4287.html#section-4.2.6); [JSON Feed `id`](https://www.jsonfeed.org/version/1.1/)), but RSS makes `guid` optional and real feeds rewrite ids. So keep the "seen" set in the inbox DO, written in the same transaction as the message, and flag probable re-publications through a second key (normalised link) as `duplicate_of`, like mail (ADR 0005).
6. **First subscribe delivers nothing old by default.** Mark every item in the first fetch as seen and deliver only items that appear later. This matches Mailchimp's RSS campaigns, whose first send covers only the last 24 hours, 7 days or 30 days ([Mailchimp help](https://mailchimp.com/help/share-your-blog-posts-with-mailchimp/)). Whether to backfill the latest *n* is an owner question.
7. **Poll politely and cheaply:** conditional GET with `If-None-Match` and `If-Modified-Since` ([RFC 9110 §13.1.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.3)); honour `Retry-After` on 429 and 503 ([RFC 6585 §4](https://www.rfc-editor.org/rfc/rfc6585.html#section-4); [RFC 9110 §10.2.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3)) and the feed's `ttl` as a floor; stop on `410 Gone` ([§15.5.11](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.11)); back off on errors and disable after a run of failures.
8. **SSRF is ours to handle.** Cloudflare documents an address block for TCP `connect()` ("Cloudflare IPs, `localhost`, and private network IPs", [TCP sockets, troubleshooting](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/)) but documents no equivalent for `fetch()`. Require `https:`, a public DNS name (no IP literals, no single-label hosts, none of our own domains), port 443, `redirect: "manual"` with each hop re-validated, a byte cap enforced while streaming, and a timeout.
9. **Parsing: `fast-xml-parser` with entity processing off, or `feedsmith` on top of it.** Both are pure JS with no Node built-ins, so they should run in workerd under `nodejs_compat` (unverified; a spike should check). `feedsmith` 3.1.0 sets `processEntities: false` (`dist/common/config.mjs:39`), and covers RSS, Atom, RDF and JSON Feed. `@rowanmanning/feed-parser` 2.1.5 sets `processEntities: { maxTotalExpansions: Infinity }` (`lib/xml/document.js:14`), which removes one of fast-xml-parser's [entity-expansion defences](https://github.com/NaturalIntelligence/fast-xml-parser/blob/master/docs/v4%2C%20v5/5.Entities.md). Do not use it on untrusted feeds as is. `HTMLRewriter` is an HTML rewriter for responses and does not document XML support ([HTMLRewriter](https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/)). Item HTML can become agent text through the converter we already use for HTML-only mail (`src/parse.ts:72-97`), flagged `html_derived`.
10. **Zero-code option today:** point an external RSS-to-email service (Blogtrottr, FeedRabbit) at the inbox address and allowlist the service's sending domain. It works now, with trade-offs: a third party sees which feeds the organization follows, the free Blogtrottr plan is "ad-supported" ([pricing](https://blogtrottr.com/pricing)), DMARC proves only the *service's* domain, and it is not in our sub-processor list. This is the organization's own choice, not something we operate.

## 1. Feed formats

### Item identity

- **RSS 2.0:** `guid` "is a string that uniquely identifies the item". It is optional ("All elements of an item are optional, however at least one of title or description must be present"). "There are no rules for the syntax of a guid. Aggregators must view them as a string." `isPermaLink` defaults to true; when false, the guid "may not be assumed to be a url" ([RSS spec, guid](https://www.rssboard.org/rss-specification#ltguidgtSubelementOfLtitemgt); [elements of item](https://www.rssboard.org/rss-specification#hrelementsOfLtitemgt)).
- **Atom:** `atom:id` is required, exactly once per entry ([RFC 4287 §4.1.2](https://www.rfc-editor.org/rfc/rfc4287.html#section-4.1.2)), an absolute IRI, "permanent, universally unique", and "MUST NOT change" when the entry is relocated or edited ([§4.2.6](https://www.rfc-editor.org/rfc/rfc4287.html#section-4.2.6)). Compare character by character, case-sensitively ([§4.2.6.1](https://www.rfc-editor.org/rfc/rfc4287.html#section-4.2.6.1)). §8.4 warns of spoofing by reusing "the atom:id value of an entry from another feed" ([§8](https://www.rfc-editor.org/rfc/rfc4287.html#section-8)), which is one reason to scope ids to the subscription.
- **JSON Feed 1.1:** `id` is required, "unique for that item for that feed over time"; a numeric id should be coerced to a string; "any item without an id must be discarded" ([JSON Feed 1.1](https://www.jsonfeed.org/version/1.1/)).

**Proposed item key:** `sha256(subscription_id ‖ kind ‖ value)`, where `kind` is `id` (guid, atom:id, JSON id, kept byte for byte), else `link` (the item URL after resolution against the feed URL), else `hash` (title and date). JSON Feed's rule says to drop an item without an id; RSS gives no such rule, so the fallback is needed there.

### Dates

- RSS uses RFC 822 dates, with two- or four-digit years ([RSS spec, optional channel elements](https://www.rssboard.org/rss-specification#optionalChannelElements)). An item `pubDate` in the future may be held back ([pubDate](https://www.rssboard.org/rss-specification#ltpubdategtSubelementOfLtitemgt)).
- Atom and JSON Feed use RFC 3339 ([RFC 4287 §3.3](https://www.rfc-editor.org/rfc/rfc4287.html#section-3.3); JSON Feed `date_published`). Atom `updated` is required and may change "over time" ([§4.2.15](https://www.rfc-editor.org/rfc/rfc4287.html#section-4.2.15)); `published` is optional ([§4.2.9](https://www.rfc-editor.org/rfc/rfc4287.html#section-4.2.9)).

Dates are publisher claims. Show them as untrusted fields (as `untrusted.date` for mail, `src/message-view.ts:200`), and never order by them: ordering stays by delivery sequence (feature 08).

### Content and summary

- RSS `description` is "the item synopsis", and may hold the full text with "entity-encoded HTML" ([elements of item](https://www.rssboard.org/rss-specification#hrelementsOfLtitemgt)). Full text often sits in `content:encoded` (the Content namespace, which `feedsmith` supports).
- Atom text constructs are `text` (the default), `html` (escaped markup) or `xhtml` (one `div`) ([§3.1.1](https://www.rfc-editor.org/rfc/rfc4287.html#section-3.1.1)). `content` may be out of line (`src`), and then `summary` is required; an entry with no `content` must have an `alternate` link ([§4.1.2](https://www.rfc-editor.org/rfc/rfc4287.html#section-4.1.2)).
- JSON Feed has `content_html` and/or `content_text`, "one or both must be present" ([JSON Feed 1.1](https://www.jsonfeed.org/version/1.1/)).

**Proposed body:** prefer full content (`content:encoded`, Atom `content`, `content_html`/`content_text`) over the summary. Plain text is `text/plain`; HTML goes through `htmlToText` (`src/parse.ts:79-97`) and is marked `html_derived`, as ADR 0007 asks for HTML-derived mail text. Atom's `src` content is **not** fetched (one more outbound request, to a URL the publisher picks); use the summary and give the link.

### Relative URLs

Atom allows `xml:base` on any element, which sets the base "for resolving any relative references" ([§2](https://www.rfc-editor.org/rfc/rfc4287.html#section-2)). Resolve item links against `xml:base` if present, else the final feed URL. Links in the body are left as text: the agent sees the converted text, not live HTML.

### Enclosures and attachments

RSS `enclosure` has `url`, `length` and `type`, and "the url must be an http url" ([enclosure](https://www.rssboard.org/rss-specification#ltenclosuregtSubelementOfLtitemgt)); Atom `rel="enclosure"` marks something "potentially large" ([§4.2.7.2](https://www.rfc-editor.org/rfc/rfc4287.html#section-4.2.7.2)); JSON Feed `attachments` have `url` and `mime_type`. **Do not download enclosures.** They are podcasts and media, sized by the publisher, and fetching them multiplies cost and SSRF surface. List them as untrusted metadata (URL, declared type, declared size) so the agent can decide.

## 2. Polling etiquette and push

### Conditional GET

Store `ETag` and `Last-Modified` per subscription and send `If-None-Match` and `If-Modified-Since`. RFC 9110 says a recipient "MUST ignore If-Modified-Since if the request contains an If-None-Match header field", and the two are only combined for older intermediaries ([§13.1.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.3)). A `304 Not Modified` ([§15.4.5](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.5)) costs one subrequest and no parse.

### How often

- RSS `ttl` is "a number of minutes that indicates how long a channel can be cached before refreshing from the source" ([ttl](https://www.rssboard.org/rss-specification#ltttlgtSubelementOfLtchannelgt)). Use it as a floor on the interval, capped (say at 24 hours) so a large `ttl` cannot silence a feed forever.
- `skipHours` and `skipDays` are "a hint for aggregators" ([optional channel elements](https://www.rssboard.org/rss-specification#optionalChannelElements)). Honouring them is optional; they are cheap to honour.
- A default of 60 minutes, floor 15 (the cron period), is enough for blogs.

### Status codes

| Response | Action | Source |
| --- | --- | --- |
| `200` | Parse; store new validators | — |
| `304` | Nothing new | [RFC 9110 §15.4.5](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.5) |
| `301`, `308` | Follow (re-validated); record the new URL. Update the stored URL only if it stays on the same registrable host, else surface it to Banquinha | [§15.4.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.2), [§15.4.9](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.9) |
| `302`, `303`, `307` | Follow for this fetch only | RFC 9110 §15.4 |
| `410` | Stop polling; status `gone`. The server owner wants "remote links to that resource be removed" | [§15.5.11](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.11) |
| `429`, `503` | Next fetch no earlier than `Retry-After` (HTTP-date or seconds) | [RFC 6585 §4](https://www.rfc-editor.org/rfc/rfc6585.html#section-4), [RFC 9110 §10.2.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3) |
| Other 4xx/5xx, network error, parse error | Exponential backoff; status `failing` after *n* consecutive failures; disabled after a longer run | — |

RFC 9110 calls the 301 link-update suggestion "usually ignored unless ... the connection is secured, and the origin server is a trusted authority" ([§15.4.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.4.2)). That is why a cross-host permanent redirect is shown to a person rather than silently adopted: it would move the subscription's trust to a new host.

### Push: WebSub

WebSub is a W3C Recommendation (dated 02 June 2026 on the [current version](https://www.w3.org/TR/websub/)). A subscriber posts `hub.callback`, `hub.mode`, `hub.topic`, and optionally `hub.lease_seconds` and `hub.secret` to the hub (§5.1); the hub verifies intent with a `GET` carrying `hub.challenge`, which the subscriber "MUST" echo with a 2xx (§5.3.1); leases expire and the subscriber "MUST re-request the subscription ... before hub.lease_seconds seconds has elapsed" (§5.3.1); content arrives as a `POST` of the topic's contents (§7), signed in `X-Hub-Signature` when a secret was given; a subscriber "MUST locally ignore the message" if the signature does not match (§7.1.2), and "a minimum of SHA-256 should be used" (§8.3). The subscriber "must be directly network-accessible" (§1).

A Worker can be a WebSub subscriber: the agent API already has a public HTTPS host (`AGENT_HOSTNAME`, `src/index.ts:12-15`). But it adds an unauthenticated public POST endpoint, lease renewal (the cron could do it), per-subscription secrets, and polling as a fallback anyway (few blogs advertise a hub). **Recommend: polling only in v1; WebSub deferred.** JSON Feed's `hubs` and RSS's older `cloud` element ([cloud](https://www.rssboard.org/rss-specification#ltcloudgtSubelementOfLtchannelgt)) are the discovery hooks if it is ever added.

## 3. Cloudflare mechanics

### Scheduling

- **Cron Triggers:** five-field expressions, the finest is every minute, UTC; changes take "up to 15 minutes to propagate" ([Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)). Scheduled Workers have "a maximum wall time of 15 minutes per invocation"; CPU is 30 s by default, up to 5 min ([limits](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)). The account allows 1,000 Cron Triggers ([account plan limits](https://developers.cloudflare.com/workers/platform/limits/#account-plan-limits)); we use one (`alchemy.run.ts:158`).
- **Durable Object alarms:** "Each Durable Object is able to schedule a single alarm at a time"; a later `setAlarm` overrides; execution is at least once, with retries starting at 2 s, up to 6 ([alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)). Alarm handlers have a 15-minute wall time and 30 s of CPU by default ([DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/#wall-time-limits-by-invocation-type)). The inbox DO's one alarm already drives quarantine cleanup (`src/inbox-do.ts:1319-1360`). Sharing it means multiplexing two schedules in one handler, which the docs show how to do but which couples feed fetching to the mail object's cleanup path.
- **Recommended:** keep subscriptions and their schedule (`next_fetch_at`, validators, failure count, status) in **D1** (the control plane, like addresses), because the scheduler must find due subscriptions across all inboxes. The existing cron run gains one job: select due subscriptions (bounded per run) and send one queue message each to a new `feed-fetch` queue. The consumer fetches, parses and calls the inbox DO. This copies the shape ingestion already has (cron sweep and queue consumer, ADR 0005) and isolates fetching from `email()` and from the ingest consumer.
- **Workflows** are not needed: a fetch is one short step, and retries come from the queue.

### Outbound `fetch()` limits

- Subrequests: 10,000 per invocation on Paid by default, configurable ([Subrequests](https://developers.cloudflare.com/workers/platform/limits/#subrequests)). One feed per queue message keeps each invocation at a handful.
- Six connections may wait for response headers at once ([simultaneous open connections](https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections)).
- "Cloudflare does not enforce response body size limits", but memory is 128 MB per isolate ([request and response limits](https://developers.cloudflare.com/workers/platform/limits/#request-and-response-limits); [Memory](https://developers.cloudflare.com/workers/platform/limits/#memory)). We must cap the body ourselves by reading the stream and aborting past the cap, never `response.text()` on an unknown size.

### Redirects

`fetch()` takes `redirect: 'follow' | 'manual' | 'error'`; the default for a URL is `follow` ([fetch](https://developers.cloudflare.com/workers/runtime-apis/fetch/)). The `fetch_redirect_error` flag, default from compatibility date 2026-12-22, makes `redirect: "error"` reject on 301–308 instead of throwing before the request ([compatibility flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#reject-redirects-in-fetch)). We are on `2026-11-25` (`alchemy.run.ts:153`). Use `manual` either way and validate each `Location` ourselves (at most, say, 5 hops).

### SSRF

- Cloudflare documents that TCP `connect()` refuses "Cloudflare IPs, `localhost`, and private network IPs" ([TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/)). The `fetch()` page states no such rule for HTTP. Observed refusals of private addresses by deployed Workers are reported by third parties, but they are not a documented guarantee, and a Worker cannot see or pin the resolved address.
- Without `global_fetch_strictly_public`, a fetch to the Worker's own zone goes "straight to the zone's origin", bypassing Workers and security settings; with it, it loops back through the front door, possibly to the same Worker ([compatibility flags, global_fetch_strictly_public](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#global-fetch-strictly-public)).
- **Validation we own** (on the subscription URL at creation, and on every redirect hop): scheme `https:` only; default port; no userinfo; host is a DNS name with at least one dot, not an IP literal in any notation, not `localhost`; not our stage domains, custom mail domains or `AGENT_HOSTNAME`; length caps. The existing domain normaliser rejects IPv4 literals and odd characters already (`src/sender-policy.ts:43-53`). No credentials or cookies are ever sent; the `User-Agent` names the service generically (RFC 9110 §10.1.5), with no organization in it.
- Requiring `https:` also avoids RSS's own "must be an http url" enclosures being fetched at all (we fetch none).

## 4. Parsing in a Worker

| Library | Version | Formats | Entity handling | Runtime notes |
| --- | --- | --- | --- | --- |
| `fast-xml-parser` | 5.12.1 (2026-11) | XML only | `processEntities: false` recommended "for untrusted XML"; with `true`, defaults cap entity size 10 KB, 1,000 expansions, 100 KB expanded, 100 entities ([entities doc](https://github.com/NaturalIntelligence/fast-xml-parser/blob/master/docs/v4%2C%20v5/5.Entities.md)) | "Common JS, ESM, and browser compatible"; tested "up to 100mb" ([README](https://github.com/NaturalIntelligence/fast-xml-parser)) |
| `feedsmith` | 3.1.0 (2026-11) | RSS 0.9x/2.0, Atom 0.3/1.0, RDF, JSON Feed 1.0/1.1, many namespaces | Uses fast-xml-parser with `processEntities: false`, `htmlEntities: false` (`dist/common/config.mjs:37-51`); decodes with `entities` | "Works in Node.js and modern browsers" ([README](https://github.com/macieklamberski/feedsmith)); no Node built-ins in `dist` |
| `@rowanmanning/feed-parser` | 2.1.5 (2026-09) | RSS, Atom (and 0.3) | `processEntities: { maxTotalExpansions: Infinity }` (`lib/xml/document.js:14`) | Lenient with invalid feeds; resolves relative URLs ([README](https://github.com/rowanmanning/feed-parser)); `engines` Node 20–26 |
| `rss-parser` | 3.13.0 | RSS, Atom | Uses `xml2js` | Last published 2023-04 |

Neither feedsmith nor feed-parser claims Workers support; neither imports a Node built-in in its published code, and our Worker runs with `nodejs_compat` (`alchemy.run.ts:153`). A spike should parse a corpus in workerd (`npm test` runs there) and measure CPU on a large feed. Whatever the library, cap the input bytes first (a 2 MiB cap is generous for a blog feed) and the item count per fetch.

**HTML in items** never reaches an agent as HTML. The read API returns text only (`AgentMessage.untrusted.text`, `src/message-view.ts:208`), so the job is conversion, not sanitisation: the converter already used for HTML-only mail (`src/parse.ts:72-97`) gives postal-mime's text rendering. CSS-hidden text survives conversion (spike 0004, cited in ADR 0007), which is why the `html_derived` flag is kept. A sanitiser such as `sanitize-html` is only needed if raw HTML is ever served, which this note does not propose.

## 5. How it fits this codebase

### The mail path, as it is

1. `email()` checks the hold switch, the size cap, the address, the per-inbox rate limit and quota; streams the raw MIME to R2 and enqueues a pointer (`src/ingest.ts:49-129`).
2. The consumer re-reads R2, computes the duplicate key, collects a fixed header set, reads Cloudflare's `Authentication-Results`, parses with postal-mime, stores attachments and calls `InboxDO.ingest` (`src/ingest.ts:131-224`).
3. `ingest` runs the sender policy, keeps or stubs the body against the quarantine budget, finds a probable duplicate, assigns a delivery sequence when delivered, inserts the row and indexes FTS, all in one transaction (`src/inbox-do.ts:1229-1300`). The row has mail-only columns (`envelope_from`, `envelope_to`, `auth_record` `NOT NULL`, `dup_key`; `src/inbox-do.ts:91-133`).
4. Agents read through `AgentMessage`, a closed allowlist with `source`, `trust`, `auth` and `untrusted` (`src/message-view.ts:174-211`).

### Option A: synthesize RFC 5322 and reuse the mail path

Build `From: "Blog name" <noreply@feeds.invalid>`, `Subject`, `Date`, `Message-ID: <hash@feed>`, a `text/html` body, write to R2, enqueue.

- Every item is quarantined `auth_unavailable` (`src/sender-policy.ts:108`) unless we write an `Authentication-Results: mx.cloudflare.net; dmarc=pass` field, which forges the one signal the policy trusts (ADR 0007 rule 1).
- Agents would see `source: "inbound_email"` and an `auth` block for mail that was never mailed. Organizations' allowlists and `any_authenticated` mode would decide feed delivery, which is the wrong control.
- Gains: zero read-API change; raw R2 object; reuse of FTS and duplicates.
- **Rejected.**

### Option B (recommended): a feed-item source beside mail

- **Storage:** the same `messages` table, so delivery sequence, `messages_since`, FTS, state, labels, decisions, retention and erasure work unchanged. Add `source TEXT NOT NULL DEFAULT 'inbound_email' CHECK (source IN ('inbound_email','feed_item'))` and `feed_subscription_id`, `feed_item_key`, `feed_item_url`, plus a `feed_items_seen` table. The mail-only `NOT NULL` columns need values (an empty envelope, an `auth_record` of `{}`). The alternative is a separate `feed_items` table joined into every query, which multiplies the work in list, search, feed and retention. Store the parsed item (title, link, dates, author, text, enclosures) as one JSON object in R2 under the message prefix, so the prefix deletes that erasure, retention and inbox deletion already do cover it (the consumer's in-flight delete is one example, `src/ingest.ts:139`).
- **The schema change is the hardest part.** Inbox DO migrations "run only in `initialise()`", at inbox creation, and "a new numbered migration would never reach an inbox that already exists" (`src/inbox-do.ts:62-67`, `:328-331`; ADR 0005). Production already has provisioned inboxes. Option B therefore needs either a migration path for existing inbox objects (run the migrator on first use after a deploy, or in the cron's per-inbox maintenance call), which would change an ADR 0005 rule, or feeds only in inboxes created after the change. This decision belongs in the grilling.
- **Ingest:** a new `InboxDO.ingestFeedItems(subscriptionId, items)` that, in one transaction per item: skips keys already in `feed_items_seen (subscription_id, item_key)`; inserts the message as `delivered` (no sender policy); assigns the delivery sequence; indexes FTS; records the key. The quota check applies (a full inbox defers the fetch, like mail's 4xx).
- **What the agent sees** (a proposed shape, not built):

  ```json
  {
    "source": "feed_item",
    "trust": "untrusted_feed_content",
    "auth": null,
    "feed": {
      "subscription_id": "…",
      "feed_url": "https://blog.example/feed.xml",
      "fetched_over": "https",
      "item_url": "https://blog.example/posts/1"
    },
    "untrusted": {
      "subject": { "value": "Post title", "flags": [] },
      "from": { "name": "Author or feed title", "address": "", "flags": [] },
      "date": { "value": "…", "parsed": "…", "flags": [] },
      "text": { "value": "…", "source": "html_derived", … },
      "enclosures": [{ "url": "…", "declared_type": "audio/mpeg", "declared_size": 123 }]
    }
  }
  ```

  `feed_url` and `subscription_id` are provenance (set by an owner), so they sit outside `untrusted`; the item URL is publisher-chosen, so it is cleaned like a header. Widening the `source` and `trust` literals is a breaking change for strict clients; agents tolerate it, but the MCP tool descriptions and `docs/handover/banquinha-integration.md` must say so. A `source` filter on `list_messages`/`messages_since` lets an agent take only one kind.
- **Threading:** none. Blog posts do not reply to each other; threading is still open for mail too (feature 04).
- **Duplicates:** `duplicate_of` set when the normalised item link matches an earlier delivered feed item in the same inbox (a re-published post or a rewritten guid).

### Managing subscriptions

- **Provisioning contract (Banquinha):** `listFeedSubscriptions` (`read`), `addFeedSubscription` and `removeFeedSubscription` (`write`), each with `schemaVersion: 1`. Adding a method is an allowed contract change (`src/contract/provisioning.ts:5-7`) but changes the file, so the PR needs the `contract-change` label (AGENTS.md). Expected failures are values (ADR 0004): `invalid_input` (URL refused), `limit_reached` (per-inbox cap), `not_found`, `invalid_state` (inbox paused or deleting). Whether `addFeedSubscription` fetches once to validate (and returns `unavailable` when the feed cannot be read) is an owner question; it would make the RPC slow and outbound.
- **Agents:** read-only visibility of an inbox's subscriptions (a `list_feed_subscriptions` tool) is harmless. Letting an agent *add* a subscription would let a prompt-injected agent make the service fetch attacker URLs and fill the inbox with attacker text: ADR 0007's reasoning for outbound mail applies. **Recommend: agents cannot subscribe.**
- **Pause and delete:** a paused inbox stops intake (ADR 0005), so its subscriptions are not fetched; deleting an inbox deletes its subscriptions.

### Data protection

- Blog posts are public, but they are still personal data when they name people (GDPR Art. 4(1)), and the organization instructs the processing (it chose the feed), so the processor role in [data-protection.md](data-protection.md) and ADR 0010 is unchanged. The inventory, processing facts sheet and Art. 30 records gain "feed items" and "feed URLs" as categories; retention follows the inbox's retention period like mail.
- Erasure by sender (`eraseMessages`) matches mail addresses; a feed item has none. Erasure by message id works. Whether an erasure request should also match feed author names is an owner question.
- Outbound requests disclose our egress to the feed's host. The request carries no personal data and no organization identifier.
- Cloudflare remains the only sub-processor. An external RSS-to-email service, if an organization chose one, would be the organization's own processor, not ours.

## 6. The zero-code alternative

- **Blogtrottr:** "Free RSS and Atom feed to email service", delivery "As soon as possible" or 2- to 12-hourly and daily digests ([home](https://blogtrottr.com/)); the free plan is "ad-supported", paid plans from €1.33/month ([pricing](https://blogtrottr.com/pricing)).
- **FeedRabbit:** "Enter the URL of a feed or web site, and we'll deliver new posts by email"; busy feeds turn into digests automatically ([home](https://feedrabbit.com/)).
- **Mailchimp RSS campaigns** run on the *publisher's* side: they send new posts to the publisher's audience daily, weekly or monthly ([help](https://mailchimp.com/help/share-your-blog-posts-with-mailchimp/)). Useful only if the company itself agreed to send them.

Trade-offs of pointing such a service at `<name>@bnq.pt`: works today with the allowlist set to the service's sending domain (DMARC proves the service, not the blog); a digest groups many posts into one message, which is worse for an agent that handles one post per message; ads may appear in the body (another injection surface); the service learns the organization's interests and its inbox address; availability is outside our control. This needs no work from us and may be a fine first step for one pilot inbox.

## 7. Abuse and limits

- **Cost per fetch:** one subrequest (plus redirects), a conditional GET usually answered `304`. With a 60-minute default, 1,000 subscriptions are about 24,000 fetches a day.
- **Feed bombs:** cap the body (2 MiB) while streaming; parse with entity expansion off; cap items per fetch (e.g. 50) and text per item (the existing 1 MiB, `src/ingest.ts:22`); cap the R2 JSON per item.
- **Floods:** a feed can rewrite every guid on each fetch. Cap new items per subscription per fetch and per day (e.g. 20 and 100); past the cap, record the overflow and stop. The per-inbox storage quota still applies.
- **Backfill:** nothing on first subscribe (§Summary 6).
- **Caps:** subscriptions per inbox (e.g. 10) and per organization; all as config values in a limits file, like `ingestion-limits.ts`.
- **Observability:** closed log events (ADR 0011) such as `feed.fetched` (status, bytes, items new), `feed.failing`, `feed.gone`, `feed.redirected`; no URLs with query strings in logs (redaction, as for the agent API).

## Open questions for the owner

1. **Is this wanted in v1, or deferred** (a `deferred` reminder issue, as for webhooks #2)? The zero-code path works today for a pilot.
2. **Backfill:** deliver nothing on subscribe (recommended), or the latest *n* items?
3. **Who manages subscriptions:** Banquinha only (recommended), or also agents with an `act` grant?
4. **Validate on subscribe:** should `addFeedSubscription` fetch the feed once and refuse it if unreadable, or accept any well-formed URL and report status later?
5. **Separate trust literal:** is `trust: "untrusted_feed_content"` worth the client break, or should `trust` stay `untrusted_sender_content` with only `source` changing?
6. **Cross-host permanent redirects:** follow silently, or pause the subscription until a person confirms?
7. **Caps:** subscriptions per inbox, items per fetch and per day, poll interval floor and default.
8. **Erasure:** should erasure by sender also match feed author names or feed hosts?
9. **Existing inboxes:** add a migration path for existing inbox Durable Objects (changes ADR 0005's "migrations only in `initialise()`"), or offer feeds only on inboxes created after the change?

## Out of scope

- WebSub push (deferred; polling covers blogs).
- Downloading enclosures, fetching Atom `src` content, or following item links to scrape full pages.
- Feed discovery from a web page (`<link rel="alternate">`); the owner gives the feed URL.
- Authenticated or paywalled feeds (no credentials are stored).
- Serving item HTML; agents get text only.
- ADRs, specs, code and issues: this note is input for a grilling.

## Open for a spike (no production)

- Run `feedsmith` (or bare `fast-xml-parser`) in workerd through `npm test`: a corpus of real blog feeds (RSS 2.0, Atom, JSON Feed, one with `xml:base`, one invalid), CPU and memory on a 2 MiB feed, entity-expansion inputs.
- On `skeleton` only: what a deployed Worker's `fetch()` does with hostnames that resolve to private, loopback and link-local addresses, so the validation's assumptions are written down from our own measurement.
