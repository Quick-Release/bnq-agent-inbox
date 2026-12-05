# Research: agent read API (step 7, feature 06)

> **Spike 0006 answered the open items (2026-12-04, [findings](../spikes/0006-agent-api-on-the-platform.md#findings)).** Corrections to this note: the FTS query builder must turn control characters (NUL) into whitespace first; a second *streaming* `206` success is refused by `HttpApi`, so declare it buffered and serve it raw; `cleanFilename` needs `toWellFormed()` and tab stripping; body clean-up maps lone CR, VT and FF to LF and keeps ZWJ/ZWNJ; R2 returns the whole object for a multi-range request, so refuse multi-range; `rowsRead` does not count FTS5's own reads, and `count(*)` costs one row per match (no totals). Measured from Iberia: a message read is ~200 ms server-side (D1 ~60, DO 40–65, R2 80–90, in sequence); `locationHint` and Smart Placement do not help. Outside Europe still open.

- **Question:** the reading-only part of research step 7. It covers the v1 read endpoints under Effect `HttpApi`, pagination and cursors in the inbox Durable Object, the "since cursor" feed that is v1's notification mechanism (feature 08), the fields each message exposes and how they are marked, search over the existing FTS5 table, the latency and cost of a DO call per request, attachment download, and what to take from Cloudflare's `agentic-inbox`. What is already decided (principal from the credential, same `404` for missing and no grant, quarantine invisible, release is new mail, the response-shape rules of ADR 0007, attachments streamed through the Worker) is built on here, not reopened.
- **Date researched:** 2026-12-04
- **Method:** I read primary sources only. Nothing was run on Cloudflare.
  - This repo at [`48f60bb`](https://github.com/Quick-Release/bnq-agent-inbox/tree/48f60bb7f9667ecd850067b7a08c99b002342ff9): `src/agent-api.ts`, `src/authenticate.ts`, `src/inbox-do.ts`, `src/ingest.ts`, `src/display.ts`, `src/attachments.ts`, `src/parse.ts`.
  - Installed packages, read in `node_modules` at the versions `package.json` pins: `effect` **4.1.7** (`src/http-api/*`, `src/http/HttpServerResponse.ts`, `src/Schema.ts`), `@effect/sql-sqlite-do` **4.1.7**, `@cloudflare/workers-types` **5.20261201.1**, `postal-mime` **4.2.1**.
  - Cloudflare docs as served on 2026-12-04 (the `index.md` form of each page). They are unversioned, so they can change.
  - SQLite's [FTS5 page](https://www.sqlite.org/fts5.html) as served on 2026-12-04.
  - RFCs from rfc-editor.org: 8620 and 8621 (JMAP), 9051 (IMAP4rev2), 7162 (CONDSTORE/QRESYNC), 9110, 6266, 8187.
  - The Gmail API, Stripe and GitHub reference pages as fetched on 2026-12-04. These are unversioned too.
- **Builds on:** [threat-model-mail-security.md](threat-model-mail-security.md) §4 (response shape), §6 (agent API limits) and §7 (attachments); [identity-and-provisioning-contract.md](identity-and-provisioning-contract.md) §3–4; [cloudflare-agentic-inbox.md](cloudflare-agentic-inbox.md); [spike 0005](../spikes/0005-identity-and-inbox-lifecycle.md) (D1 auth costs **42 ms p50** from Iberia); ADRs [0002](../adr/0002-storage-split-d1-do-r2.md), [0003](../adr/0003-alchemy-and-effect.md), [0005](../adr/0005-ingestion-idempotency-and-limits.md), [0006](../adr/0006-agent-identity-and-credentials.md) and [0007](../adr/0007-sender-policy-and-untrusted-content.md).

## Summary: what this implies

1. **Six read endpoints, all under the inbox:** list messages, the feed (new mail since a cursor), read one message, search, download one attachment, plus `GET /v1/inboxes/{inboxId}` for the inbox and its current feed position (§1). There is no global `/v1/messages/{id}`. The inbox in the path is what the grant check uses before any DO call, and it keeps one inbox per DO call (ADR 0002).
2. **`HttpApi` expresses all of it.**
   - Path params use `:name` and `params`. Query params use `query`, and each leaf gets a string-tree codec, so `Schema.Int` can be declared directly.
   - A binary body is `HttpApiSchema.StreamUint8Array()`, documented in OpenAPI as `type: string, format: binary`. Response headers come from `HttpApiSchema.WithHeaders`.
   - A handler may also return a raw `HttpServerResponse`, and a wrapped Web `Response` (R2's body) passes through `toWeb` untouched (§1).
3. **The feed cursor is the delivery sequence, and it is safe by construction.**
   - The sequence is assigned in the same DO transaction that stores the message or releases it. A storage transaction closes the DO's input gate, so sequences become visible in commit order. `seq > cursor` can therefore never skip a message that commits later with a smaller number.
   - The counter keeps its high-water mark after deletions, so a cursor never expires and no IMAP-style `UIDVALIDITY` is needed: inbox ids are never reused (§2, §3).
4. **Cursors are opaque base64url JSON, not signed.** Every request is grant-checked on the inbox in the path. A cursor carries only a position (and the filters of a list), never an authorization. Forging one gives nothing the query parameters do not already give. Bind it to the inbox id and validate it with a schema. A bad cursor gets `400` (§2).
5. **v1 feed = deliveries only.** State changes (labels, decisions; step 8) need their own modification sequence and a separate `changes` feed, like JMAP `/changes` or IMAP `CHANGEDSINCE`. No long-poll in v1: a DO holding a request open is billed duration for as long as it waits (§3).
6. **Field exposure is a closed list (§4).**
   - **Never exposed:** `r2_key`, `dup_key`, `quarantine_reason`, `body_dropped`, release metadata (the Banquinha user, organization and request id behind a release), `auth_record.remoteIp` and the undocumented spam score.
   - **Marked `untrusted`:** every header-derived value and the body, cleaned on read.
   - **Gaps found:** `display.ts` has no body clean-up that keeps line breaks, and the `hidden_nested_message` flag ADR 0007 requires is not stored. `storeAttachments` drops postal-mime's `rfc822DepthExceeded`.
7. **Search never passes agent text to `MATCH` as is.** Build the FTS5 expression ourselves:
   - every term is a double-quoted string with `"` doubled;
   - terms are joined by implicit AND;
   - column choice comes from our own `in=` parameter;
   - no prefix `*`, `NEAR`, `^` or column filter is taken from input.

   Sort by `rank` (bm25) or newest. bm25 depends on whole-table statistics, so ranked pages are offset-based within a capped window. "Newest" uses keyset paging on FTS rowid (§5).
8. **Make the FTS rowid the delivery sequence**, while `1_init` can still be edited before the first deploy. Today the table joins on an `UNINDEXED` text `id`, so deleting one message from the index (needed for soft delete and retention) scans the whole table (§5).
9. **Latency:** each read is D1 auth (42 ms p50 measured, Iberia → EU) then one EU-jurisdiction DO RPC (not measured). From outside Europe that is two sequential long-haul round trips. Smart Placement applies to `fetch` handlers and could move the API Worker next to D1 and the DO. **A spike should measure both, from inside and outside the EU** (§6).
10. **Attachments:** a DO call returns the R2 key and metadata. The Worker then calls `R2.get(key, { range: request.headers })` and returns the body.
    - Headers: `application/octet-stream`, `Content-Disposition: attachment; filename="<ASCII fallback>"; filename*=UTF-8''<RFC 8187>`, `nosniff`, `Cache-Control: no-store`.
    - Ranges: answer a single byte range with `206`. R2 parses it.
    - **Raw MIME download: not in v1.** It returns everything we cleaned, flagged or hid (§7).
11. **From `agentic-inbox`,** take the tool list and one composite DO call per request. Do not take page/offset pagination, `LIKE` search or unmarked snippets (§8).

---

## 1. Endpoint surface for v1

### Proposed endpoints

All are `GET`, read scope, and charged to `AGENT_READ_LIMIT` (`src/agent-api.ts` L94–L99). Each runs the same steps:

1. Find the inbox in `principal.grants` with `read`. Missing → `NotFound`.
2. Make one DO RPC.
3. Shape the result in the Worker, running clean-up on read (ADR 0007).

| Endpoint | Query | Success |
| --- | --- | --- |
| `/v1/inboxes` (exists) | — | `{ inboxes }` |
| `/v1/inboxes/:inboxId` | — | `{ inbox, feed: { cursor } }`, where the cursor is at the current head, so an agent can start "from now" |
| `/v1/inboxes/:inboxId/messages` | `cursor?`, `limit?` (1–100, default 25), `from?` (address or `@domain`, matched on the authenticated author), `delivered_after?`, `delivered_before?`, `has_attachments?`, `message_id?` (exact `Message-ID`, for following `In-Reply-To`), later `state`/`label` (step 8) | `{ messages: Summary[], next_cursor: string \| null }`, newest first |
| `/v1/inboxes/:inboxId/feed` | `cursor?` (absent = from the start), `limit?` | `{ messages: Summary[], cursor: string, has_more: boolean }`, oldest first; `cursor` is always present |
| `/v1/inboxes/:inboxId/messages/:messageId` | `text_offset?`, `text_limit?` (bytes, default 64 KiB, max 1 MiB) | `Message` (§4) |
| `/v1/inboxes/:inboxId/messages/:messageId/attachments/:index` | — (`Range` header) | bytes, `200` or `206` |
| `/v1/inboxes/:inboxId/search` | `q`, `in?` (`subject,body,from,attachments`), `sort?` (`relevance`\|`newest`), `cursor?`, `limit?` (1–50) | `{ messages: Summary[], next_cursor }` |

- An unknown message, or one that is not delivered, is `NotFound`, the same as an unknown inbox (ADR 0006).
- A refusal from the DO (`inbox_deleting`, `inbox_not_provisioned`, `src/inbox-do.ts` L507–L510) is also `NotFound`, since D1 may lag a deletion by a moment.
- Page limits follow Stripe (`limit` "between 1 and 100", default 10, [pagination](https://docs.stripe.com/api/pagination)) and GitHub (`per_page` maximum 100, silently reduced, [using pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api#changing-the-number-of-items-per-page)). Reject out-of-range values with `400` rather than clamping them silently. An agent should learn its request was not honoured.

### How `HttpApi` 4.1.7 expresses it

- **Constructor:** `HttpApiEndpoint.get(identifier, path, { params, query, headers, success, error })` (`effect/src/http-api/HttpApiEndpoint.ts` L1196–L1220). Path parameters use the router's `:name` syntax, as in the module's own example `"/users/:id"` (`HttpApiClient.ts` L916).
- **Query codecs:** with codecs on (the default), `params` and `query` get `Schema.toCodecStringTree`, "where every leaf value becomes a string" (`HttpApiEndpoint.ts` L191–L194; `Schema.ts` L18389–L18411). So `limit: Schema.optional(Schema.Int.check(...))` decodes from `"25"`. **Gotcha:** query parameters are flat, and "a field that encodes to a nested object … is dropped" (`HttpApiEndpoint.ts` L1184–L1192). So `in=subject,body` is a string we split ourselves, or a repeated key.
- **Handlers:** a handler returns the success value "or a custom `HttpServerResponse`" (`HttpApiEndpoint.ts` L752–L765). The builder returns such a response unchanged (`HttpApiBuilder.ts` L1024–L1027).
- **Binary responses:**
  - `HttpApiSchema.StreamUint8Array({ contentType })` declares a streaming byte body, with `application/octet-stream` as the default type (`HttpApiSchema.ts` L454–L471, L640–L664). The builder passes the stream through without re-encoding (`HttpApiBuilder.ts` L1254–L1259).
  - `HttpApiSchema.WithHeaders(schema, { "content-disposition": Schema.String, … })` adds typed response headers. With a stream, the headers "are decided before the body starts streaming" (`HttpApiSchema.ts` L955–L1013, L1060).
  - The handler returns `HttpApiSchema.withHeaders({ body, headers })`, and the builder sets the encoded headers on the response (`HttpApiBuilder.ts` L1035–L1049).
- **A raw `Response` instead:** `HttpServerResponse.raw(new Response(r2Object.body, { status, headers }))` makes a Raw body. `toWeb` returns a Raw `Response` "as-is" unless headers must be merged (`HttpServerResponse.ts` L451–L466, L1460–L1494). R2's `ReadableStream` therefore reaches the client without being converted to an Effect `Stream` and back (`toWeb`'s `Stream` case, L1548–L1560).
- **Choose the raw form for attachments,** because `206` with `Content-Range` is a second success status. Declare `StreamUint8Array` as the success schema anyway, so OpenAPI documents the body. **Unconfirmed:** that `handleAgentFetch` (`src/agent-api.ts` L207–L225) leaves such a response alone (it rewraps only `401` and `429`) and that `Content-Length` survives. This is local test 1.
- **Generated OpenAPI** (`OpenApi.ts`):
  - path params become `in: path, required: true`;
  - each query field becomes `in: query`, required unless the property is optional (L516–L531, L622–L628);
  - a `StreamUint8Array` success becomes `content: { "application/octet-stream": { schema: { type: "string", format: "binary" }, "x-effect-stream": { encoding: "uint8array" } } }` (L485–L514);
  - `WithHeaders` adds `responses[status].headers` (L444–L460).

  A `206` returned as a raw response is not described unless it is also declared. Add it as a second success with `HttpApiSchema.status(206)`.
- **Errors:**
  - `HttpApiError.NotFound` and `BadRequest` exist (`HttpApiError.ts` L49, L146), and `TooManyRequests` is ours (`src/agent-api.ts` L39–L41).
  - Add `BadCursor` and `BadQuery` (`400`) as `Schema.Error` classes carrying a machine-readable `code` and no free text. Error bodies are read by the model as well (ADR 0007: no imperative text in results).

---

## 2. Pagination and cursors across the inbox DO

### How others do "changes since"

| System | Position | Expiry | Order and gaps |
| --- | --- | --- | --- |
| **IMAP** (RFC 9051) | UID: "assigned in a strictly ascending fashion"; "not necessarily contiguous"; paired with `UIDVALIDITY` so a reused UID is detectable ([§2.3.1.1](https://www.rfc-editor.org/rfc/rfc9051.html#section-2.3.1.1)) | Never, while `UIDVALIDITY` holds | New mail only |
| **IMAP CONDSTORE/QRESYNC** (RFC 7162) | A per-message mod-sequence; a second change "MUST be greater than" the first, so no wall clock ([§3.1](https://www.rfc-editor.org/rfc/rfc7162.html#section-3.1)) | — | Flag changes and expunges (`VANISHED`), separate from UIDs |
| **JMAP** (RFC 8620) | Opaque `state`; `/changes` takes `sinceState`, has `maxChanges` and `hasMoreChanges`, and returns intermediate states ([§5.2](https://www.rfc-editor.org/rfc/rfc8620.html#section-5.2)) | Error `cannotCalculateChanges` when too old; servers "SHOULD" serve states up to 30 days old | `queryState` for a sorted query; a changed state means re-query or `/queryChanges` ([§5.5](https://www.rfc-editor.org/rfc/rfc8620.html#section-5.5), [§5.6](https://www.rfc-editor.org/rfc/rfc8620.html#section-5.6)) |
| **Gmail** `history.list` | `startHistoryId`; IDs "increase chronologically but are not contiguous"; results "in chronological order" ([history.list](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list)) | "typically valid for at least a week"; out of date gives `404`, then the client does a full sync ([sync guide, Limitations](https://developers.google.com/workspace/gmail/api/guides/sync#limitations)) | Messages added and deleted, labels added and removed |
| **Stripe** | `starting_after` / `ending_before` an object id; "reverse chronological order" ([pagination](https://docs.stripe.com/api/pagination)) | Events can be read "for 30 days" ([events](https://docs.stripe.com/api/events)) | Keyset on ids |
| **GitHub REST** | `link` header with `rel="next"` URLs ([pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api#using-link-headers)) | — | Page numbers on many endpoints |

### What fits here

**The delivery sequence is already an IMAP UID with a guaranteed-free `UIDVALIDITY`.**

- It is a per-inbox counter incremented inside the transaction that inserts a delivered message (`src/inbox-do.ts` L367–L372, L697–L721) or releases one (L480–L505).
- The counter table "keeps the high-water mark even if delivered messages are later deleted" (L118–L123), so a number is never reused.
- An inbox id is never reused, and a deleted inbox's address is a tombstone (ADR 0005), so the inbox id plays the part of `UIDVALIDITY`.

**Commit order equals sequence order.**

- `@effect/sql-sqlite-do` runs `withTransaction` through `storage.transaction()`, and "the storage transaction closes the input gate, blocking dispatcher tasks until it completes" (`@effect/sql-sqlite-do/src/SqliteClient.ts` L8–L10, L145, L199).
- So no read can run between a sequence being taken and its row being committed. A feed query `WHERE delivery_sequence > :cursor ORDER BY delivery_sequence LIMIT :n` can never return 7 now and then find 6 later. That gap-filling problem is the classic failure of cursors over database sequences elsewhere.
- Multi-statement reads (a page plus its attachment counts) should still run inside `withTransaction`, as `listQuarantine` does (L879–L901), so they see one snapshot.

**List (newest first):** keyset `WHERE delivery_sequence < :last ORDER BY delivery_sequence DESC LIMIT :n+1`, the same `limit + 1` probe `listQuarantine` uses. New mail appears at the top. It never shifts later pages, and nothing repeats or is skipped. Filters add conditions to the same keyset.

**Indexes.**

| Index | Status | Serves |
| --- | --- | --- |
| `delivery_sequence UNIQUE` (L94) | exists | Feed and the unfiltered list |
| Partial `(author_domain, delivery_sequence) WHERE state = 'delivered'`, on a new stored `author_domain` column | new | `from=@domain` |
| Partial `(author_mailbox, delivery_sequence)` | new | `from=address` |
| Partial `(message_id)` | new | `message_id=` |
| `(label, delivery_sequence)` | step 8 | Labels, on a labels table |

Add the new indexes to `1_init`, which can still be edited because "no inbox Durable Object has been deployed yet" (L31–L37). Date filters (`delivered_after`, `delivered_before`) are extra conditions inside the sequence keyset. They need no index at v1 inbox sizes, because `delivered_at` rises with the sequence except for clock skew. **Unconfirmed:** whether `Date.now()` in a DO is strictly monotonic across requests. It does not matter for correctness, since the cursor is the sequence.

**Cursor encoding:** base64url of a small JSON object.

- List: `{"v":1,"i":"<inboxId>","k":"list","s":1234,"f":{…filters}}`.
- Feed: `{"v":1,"i":"<inboxId>","k":"feed","s":1234}`.

Rules:

- **Opaque to agents, but not secret.** The version field lets the format change, for example to add a modification sequence in step 8.
- **No HMAC.**
  - Every request is authorized by the inbox in the path against the principal's grants (`src/authenticate.ts` L279–L292). The DO then answers only for that inbox's delivered mail.
  - A forged cursor can name a position or filters, and an agent can already pass any position or filters as parameters. It cannot widen access, so long as authorization never comes from the cursor (no "include quarantined", no inbox switch).
  - Signing would add a secret to manage (ADR 0008) for nothing. If a cursor's inbox id differs from the path, answer `400 BadCursor`.
- **A cursor carries its filters.** A request with `cursor` plus different filter parameters is `400`. That keeps "page 2 of a different query" from looking valid.

**Page sizes and response limits.**

- RPC results are limited to 32 MiB serialized ([RPC, Limitations](https://developers.cloudflare.com/workers/runtime-apis/rpc/#limitations)). A 100-item page of summaries is far below that.
- A full message is at most 1 MiB of stored text (`src/ingest.ts` L22) plus headers. Each stored header is cut at 512 KiB (L27); in practice the parser caps the whole block at 512 KiB.
- **Summaries never carry body text.**

---

## 3. The "since cursor" feed (feature 08)

- **Semantics: deliveries only, in delivery order.**
  - A released message gets a fresh sequence at release (`src/inbox-do.ts` L493–L495), so it appears in the feed as new mail, as ADR 0007 requires.
  - Quarantined mail has no sequence (L93–L94), so the feed cannot reveal it, not even as a gap.
- **Soft-deleted or archived messages (step 8):** the feed should still return them, with their current state, if they were delivered after the cursor. "Another agent already archived this" is information an agent needs, and hiding them would make the feed depend on others' actions. Mail removed by retention is simply absent. Recorded as a decision for the user, since step 8 owns state.
- **State changes are a separate feed, later.** Mixing them into the delivery feed would mean either re-sequencing messages, which breaks the "UID" property, or a second counter in the same cursor.
  - **Proposal for step 8:** a `change_sequence` column bumped from a second counter on every agent write (label, state, decision), indexed, and a `GET …/changes?cursor=` endpoint.
  - This mirrors IMAP's separation of UIDs from mod-sequences ([RFC 7162 §3.1](https://www.rfc-editor.org/rfc/rfc7162.html#section-3.1)) and JMAP's `/changes` ([RFC 8620 §5.2](https://www.rfc-editor.org/rfc/rfc8620.html#section-5.2)).
  - The v1 cursor's `"k":"feed"` and `"v":1` leave room for it.
- **A cursor older than retained data.** Unlike Gmail (`404`, full sync) or JMAP (`cannotCalculateChanges`), our cursor never becomes uncomputable. The sequence is permanent, so the feed just continues from the next retained message.
  - Messages deleted by retention between the cursor and now are lost to that agent. Report it as data: `expired_since_cursor: true`, when the cursor is below a `retention_floor` (the highest sequence ever purged by retention, kept in the DO by feature 12).
  - Soft deletes by agents must not raise that floor.
- **Long-poll: not in v1.** Plain polling fits the read budget (600 per 60 s per principal, ADR 0006). The facts if it is wanted later:
  - A Worker's HTTP request has no wall-time limit "while the client remains connected", and on Standard there is "no charge or limit for duration" ([Workers limits, Duration](https://developers.cloudflare.com/workers/platform/limits/#duration); [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/#workers)).
  - A DO RPC likewise has no wall limit while the caller stays connected ([DO limits, Wall time](https://developers.cloudflare.com/durable-objects/platform/limits/#wall-time-limits-by-invocation-type)).
  - **The DO is the cost.** Duration is billed in wall-clock time "while the Durable Object is actively running or is idle in memory but unable to hibernate", at 128 MB. It is "shared across all requests active on an Object at once" ([DO pricing, Compute billing](https://developers.cloudflare.com/durable-objects/platform/pricing/#compute-billing)).
  - An in-flight request blocks hibernation ([lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/#durable-object-lifecycle-state-transitions)). So a 25 s wait costs about 25 s × 0.128 GB = 3.2 GB-s per waiting inbox, against 400,000 GB-s included per month and $12.50 per million GB-s after that.
  - Runtime updates give requests at most 20 minutes before cutting them ([Workers limits, Runtime updates](https://developers.cloudflare.com/workers/platform/limits/#runtime-updates)).
  - A later design would be an RPC `waitForDelivery(after, ms)` that resolves from `ingest` and `releaseMessages`. It is cheap to add and changes nothing in v1's shape.
  - Webhooks stay deferred (#2).

---

## 4. Fields exposed per message

### The shape

This follows threat-model §4: JSON only; attacker strings only as string values; computed fields outside `untrusted`; no prose. `Summary` is a subset of `Message`.

```json
{
  "id": "0197…", "delivery_sequence": 1234, "delivered_at": "2026-12-04T10:00:00.000Z",
  "source": "inbound_email", "trust": "untrusted_sender_content",
  "auth": { "verdict": "dmarc_pass", "author_domain": "corp.example", "author_address": "alice@corp.example",
            "dmarc": { "result": "pass", "policy": "reject" },
            "dkim": [{ "result": "pass", "domain": "corp.example" }], "spf": [{ "result": "pass", "mailfrom_domain": "corp.example" }] },
  "duplicate_of": null, "size": 48213, "unparsed": null, "headers_truncated": [],
  "untrusted": {
    "subject": { "value": "…", "flags": [] },
    "from": { "name": "…", "address": "…", "flags": ["at_sign"] },
    "to": [...], "cc": [...], "reply_to": [...], "date": { "value": "…", "parsed": "…" },
    "message_id": "…", "in_reply_to": "…", "references": ["…"],
    "envelope_from": "…", "envelope_to": "…", "list_id": "…", "auto_submitted": "…",
    "text": { "value": "…", "source": "text/plain", "offset": 0, "returned_bytes": 65536,
              "total_bytes": 210000, "truncated": true, "stored_truncated": false, "flags": [] }
  },
  "hidden_nested_message": false,
  "attachments": [{ "index": 0, "size": 1024, "sha256": "…", "risky": false, "scan_state": "not_scanned",
                    "untrusted": { "filename": { "value": "…", "flags": [] }, "declared_type": "application/pdf" } }]
}
```

### Column by column

`messages` (`src/inbox-do.ts` L60–L97):

| Column | Exposed as | Class | Note |
| --- | --- | --- | --- |
| `id` | `id` | computed | UUIDv7 from `email()` |
| `r2_key` | — | internal | Never; the Worker maps it server-side |
| `envelope_from` | `untrusted.envelope_from` | untrusted | SMTP `MAIL FROM`; trusted only as far as `spf` says |
| `envelope_to` | `untrusted.envelope_to` | untrusted | Carries the sender-chosen `+tag` (ADR 0007) |
| `from_header` | `untrusted.from` (parsed, `cleanDisplayName`) | untrusted | `auth.author_address` is the authenticated part |
| `to_header`, `cc_header`, `reply_to` | `untrusted.to/cc/reply_to` | untrusted | Parsed lists, display names cleaned; full view only |
| `subject` | `untrusted.subject` | untrusted | `cleanDisplayText` after `decodeWords` |
| `date_header` | `untrusted.date` | untrusted | Sender's clock; never used for ordering |
| `message_id`, `in_reply_to`, `references_header` | `untrusted.*` | untrusted | For threading by the agent (below); full view only |
| `auto_submitted`, `list_id` | `untrusted.*` | untrusted | Useful to spot auto-replies and lists |
| `content_type` | — | internal | Not useful to agents; the raw MIME has it |
| `raw_size` | `size` | computed | |
| `received_at` | decision for the user | computed | For released mail it predates `delivered_at`, which reveals the hold |
| `dup_key` | — | internal | |
| `duplicate_of` | `duplicate_of` | computed | Points only at delivered mail (ADR 0005); may later 404 if deleted |
| `state` | — (step 8 state instead) | internal | Always `delivered` for agents |
| `quarantine_reason`, `body_dropped` | — | never | Always null/0 on delivered rows (L87) |
| `author_mailbox` | `auth.author_address` (+ `author_domain`) | computed | The domain is authenticated, the local part only as strongly as the domain (ADR 0007) |
| `authentication_verdict` | `auth.verdict` | computed | `dmarc_pass` or `aligned_no_dmarc` |
| `auth_record` | `auth.dmarc/dkim/spf` | computed from Cloudflare's field | Omit `remoteIp` (the sending server's IP; an agent does not need it) and `spamScore` (undocumented, ADR 0007) |
| `body_text` | `untrusted.text.value` | untrusted | Windowed by `text_offset`/`text_limit`; full view only |
| `text_source` | `untrusted.text.source` | computed | `html_derived` is the flag ADR 0007 requires |
| `text_truncated` | `untrusted.text.stored_truncated` | computed | Stored text was cut at 1 MiB (`src/ingest.ts` L160, L196) |
| `unparsed_code` | `unparsed: { code }` | computed | Our fixed set (`src/parse.ts` L19) |
| `headers_truncated` | `headers_truncated` | computed | Names from our fixed list |
| `delivery_sequence`, `delivered_at` | same | computed | |
| `release_policy_change_id` | — | never | See below |

`attachments` (L106–L117):

| Column | Exposed as | Class |
| --- | --- | --- |
| `attachment_index` | `index` (path segment) | computed |
| `r2_key` | — | internal |
| `filename` | `untrusted.filename` via `cleanFilename` (`src/display.ts` L78–L93) | untrusted |
| `declared_type` | `untrusted.declared_type` | untrusted; never used as the download `Content-Type` |
| `size`, `sha256`, `risky`, `scan_state` | same | computed (`risky` from sender-supplied signals, a label only, `src/attachments.ts` L54–L59) |

### Points from the questions

- **List view vs full view.**
  - The summary carries `id`, sequence, `delivered_at`, `source`, `trust`, `auth`, `duplicate_of`, `size`, `unparsed`, subject, `from`, `attachment_count` and `has_risky_attachment`.
  - The full view adds recipients, threading headers, text and attachments.
  - That keeps a feed page small and puts body text in a tool result only when the agent asks for it.
- **Body size.**
  - Default window 64 KiB, cut at a UTF-8 boundary as `utf8Prefix` already does (`src/text.ts`).
  - Truncation is reported in fields (`truncated`, `total_bytes`, `offset`), never as text in the body (threat-model §4 point 6). `text_offset` lets an agent read the rest of the stored 1 MiB.
- **Body clean-up is missing.**
  - `cleanDisplayText` strips CR and LF ("a display field is one line", `src/display.ts` L25–L26), so it cannot be used for bodies.
  - Threat-model §5 asks to keep tab and newline in bodies. Add a `cleanBodyText`: normalise CRLF to LF, strip other C0/C1 controls, bidi controls and invisible characters, apply NFC, and return the same flags.
  - `indexMessage` already does this ad hoc for FTS (`src/inbox-do.ts` L465–L467).
- **Release metadata: hide it.**
  - `getMessage` returns `release.policy_change` with `organization_id`, `actor_user_id` and `request_id` (L857–L866). Those are Banquinha's identities and must never reach agents.
  - Beyond that, ADR 0007 says a released message "is new mail" to agents. An agent has no action to take on "this was held", and showing it would describe quarantine.
  - What remains is whether `received_at` is shown at all, since `delivered_at − received_at` reveals a hold. Decision for the user.
- **`hidden_nested_message` is not implemented.**
  - postal-mime flags `rfc822DepthExceeded` on the attachment (`postal-mime/src/types.ts` L85, `src/postal-mime.ts` L342–L350), and a test proves it (`test/parse.test.ts` L108–L114).
  - But `storeAttachments` copies only filename, type, size and hash (`src/attachments.ts` L61–L86), so the flag is lost.
  - Add an `rfc822_depth_exceeded` column to `attachments` in `1_init`, and derive the message-level `hidden_nested_message` from it.
- **Threads: defer `thread_id`.** ADR 0007 says "thread membership confers no trust", and agentic-inbox's subject-match fallback is the kind of heuristic forged `References` exploit (cloudflare-agentic-inbox.md §1, "Inbound path", item 7). For v1, expose `message_id`, `in_reply_to` and `references` as untrusted strings, and the `message_id=` list filter, so an agent can fetch a parent it chooses to trust. Build threads with agent state in step 8 if agents need them.

---

## 5. Search on the existing FTS5 table

### What the table is

`messages_fts(id UNINDEXED, subject, body, author_address, author_name, attachment_filenames)` with `unicode61 remove_diacritics 2` (`src/inbox-do.ts` L176–L179).

- Only delivered mail is indexed, with cleaned text and the first 256 KiB of the body (L21, L458–L478).
- FTS5 is supported in DO SQLite ([SQLite storage API, SQL API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#sql-api)).
- The current `search(query)` passes the agent's string straight to `MATCH` and maps any `SqlError` to `null` (L934–L942). It is used only by tests.

### Why raw `MATCH` is a footgun

FTS5 queries are a language ([§3](https://www.sqlite.org/fts5.html#full_text_query_syntax)):

- column filters `colname :` and `{a b} :` ([§3.6](https://www.sqlite.org/fts5.html#fts5_column_filters)), where "column names are not passed to the tokenizer";
- `NEAR(…)`, `^`, `+`, `AND`/`OR`/`NOT`, and prefix `*` ([§3.3](https://www.sqlite.org/fts5.html#fts5_prefix_queries));
- barewords limited to letters, digits, `_` and non-ASCII. Any other character "must be quoted", and such characters "may at some point in the future be … used to implement new query functionality" ([§3.1](https://www.sqlite.org/fts5.html#fts5_strings)).

So an agent's raw string can:

- fail with a syntax error (`foo:bar`, `"`, `(`, `-`);
- change meaning across SQLite versions;
- target any column, including ones we may add later;
- run unbounded prefix scans. The table has no `prefix=` index ([§4.2](https://www.sqlite.org/fts5.html#prefix_indexes)).

None of it widens access, since the table holds only this inbox's delivered mail. It is a robustness and cost problem, not a confidentiality one.

### Recommended query builder

1. Split `q` on whitespace. Keep at most 16 terms, each 1–128 bytes, and the whole input at most 512 bytes. Otherwise `400 BadQuery`.
2. Make each term an FTS5 string. Wrap it in `"`, doubling any embedded `"` ([§3.1](https://www.sqlite.org/fts5.html#fts5_strings)). Join the terms with spaces (implicit AND). A term that tokenizes to nothing matches nothing, which is an empty result, not an error.
3. `in=` maps to a column filter **we** write, `{subject body} : (…)`, from a fixed allowlist of column names.
4. No `*`, `NEAR`, `OR`, `NOT` or `^` from input in v1. A quoted phrase can be added later as `phrase=`.
5. Keep the `SqlError` catch, but log it. With this builder an FTS syntax error is a bug.

### Ranking and pagination

- `rank` defaults to `bm25()`, and sorting by `rank` is faster than by `bm25()` ([§5.2](https://www.sqlite.org/fts5.html#sorting_by_auxiliary_function_results)).
- bm25 uses `|D|`, `avgdl` and the IDF over "the total number of rows" ([§5.1.1](https://www.sqlite.org/fts5.html#the_bm25_function)). So scores move whenever mail is delivered, and a keyset on `(rank, id)` is not stable.
- **Relevance:** offset paging inside a capped window (for example the top 200). The cursor carries the offset and a `max_sequence` snapshot taken on the first page, so later mail cannot shift pages. It can still re-rank slightly; document that.
- **Newest:** keyset on rowid. "Within a doclist, documents are always stored in order sorted by rowid" ([§9.2.4.1](https://www.sqlite.org/fts5.html#the_key_doclist_format)).

**Make the FTS rowid the delivery sequence** (`INSERT INTO messages_fts(rowid, …) VALUES (:delivery_sequence, …)`), and drop or keep `id UNINDEXED` as a convenience. Then:

- `newest` is `MATCH :q AND rowid < :after ORDER BY rowid DESC LIMIT :n`;
- deleting one message from the index (soft delete, retention) is a rowid lookup. Today `DELETE FROM messages_fts WHERE id = ?` reads every row, since an `UNINDEXED` column is not indexed;
- the join back to `messages` uses the unique `delivery_sequence`.

**Unconfirmed:** the rows read for each form. Measure `cursor.rowsRead` ([SQLite storage API, `exec`](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#exec)) locally (local test 3).

### Snippets and highlights

- `snippet()` returns a fragment of at most 64 tokens, with caller-chosen text inserted before and after each match and at cut ends ([§5.1.3](https://www.sqlite.org/fts5.html#the_snippet_function)).
- **Against:**
  - The fragment is attacker text, so it goes in `untrusted.snippet`.
  - Any marker we insert (`[`, `]`, `…`) is our text inside theirs, and an attacker can type the same markers. That breaks the "attacker strings only as values" rule.
  - agentic-inbox returns a 300-character snippet unmarked (cloudflare-agentic-inbox.md, feature 06 row).
- **For:** the agent can choose what to open without a second call.
- **Recommend:** no snippet in v1, since the summary already carries subject and author. If it is added later, use empty markers and report `snippet_cut_start` and `snippet_cut_end` as booleans.

### Cost

- Each search is one DO request plus rows read ($0.001 per million after 25 billion a month on Paid, [DO pricing, SQLite storage](https://developers.cloudflare.com/durable-objects/platform/pricing/#sqlite-storage-backend)). The money is negligible.
- The risk is DO CPU on a large inbox. An object is single-threaded, with a soft limit of 1,000 requests per second ([DO limits, FAQ](https://developers.cloudflare.com/durable-objects/platform/limits/#how-much-work-can-a-single-durable-object-do)). A slow search delays ingestion into the same inbox.
- Charge search with `delta` greater than 1 on the read limiter (threat-model §6) and cap the window.
- `LIKE` is never an option: its pattern is limited to 50 bytes ([DO limits, SQL storage](https://developers.cloudflare.com/durable-objects/platform/limits/#sql-storage-limits)), which broke agentic-inbox's search.

---

## 6. Latency and cost of a DO call per request

- **Path today:**
  1. The Worker runs in the colo nearest the agent.
  2. D1 auth: one query to an EU primary, 42 ms p50 and 46 ms p95 from Lisbon/Madrid (spike 0005). The SQL itself took 0.13 ms.
  3. One RPC to the inbox DO, an EU-jurisdiction object.
  4. For attachments, one R2 read from the EU bucket.

  Steps 2 and 3 are sequential, since the DO must not be touched before the grant check.
- **Where the DO runs:** a jurisdiction "only controls where the Durable Object itself runs and persists data", and Workers "may still access" it "from anywhere in the world" ([data location, jurisdictions](https://developers.cloudflare.com/durable-objects/reference/data-location/#restrict-durable-objects-to-a-jurisdiction)). Without a hint, an object is created near the first `get()`, and objects "do not currently change locations after they are created" ([location hints](https://developers.cloudflare.com/durable-objects/reference/data-location/#provide-a-location-hint)). Our first `get()` comes from `createInbox`, through Banquinha's binding. **Unconfirmed:** where inside the EU our objects land, and whether a `locationHint` (`weur`, `eeur`) combines with `.jurisdiction("eu")`. The page documents each separately.
- **Placement:**
  - Smart Placement can run the Worker's `fetch` near the back ends when it makes "multiple round trips". It "only affects the execution of fetch event handlers", not RPC ([placement, limitations](https://developers.cloudflare.com/workers/configuration/placement/#review-limitations)). So it would cover the agent API without moving `email()`, `queue()` or the provisioning RPC.
  - It "requires consistent traffic … from multiple locations" before it decides.
  - Cloudflare's own advice is to "do as much work as possible within the Durable Object and return a composite result" ([placement, Durable Objects](https://developers.cloudflare.com/workers/configuration/placement/#durable-objects)). Hence one RPC per request: `readMessage` returns message, attachments and flags together.
- **DO limits that matter:**
  - 8 MB per row or string, 100 bound parameters, 100 KB statements ([SQL storage limits](https://developers.cloudflare.com/durable-objects/platform/limits/#sql-storage-limits));
  - 30 s CPU per request by default;
  - 32 MiB per serialized RPC result ([RPC limitations](https://developers.cloudflare.com/workers/runtime-apis/rpc/#limitations)). That is why attachment bytes go R2 → Worker, never through the DO.
  - `sql.in` over grants in D1 is unaffected.
- **Billing per read:** one DO request (each RPC method call on a stub is one request, $0.15 per million after 1 million a month) plus duration while active at 128 MB ([DO pricing, Compute billing](https://developers.cloudflare.com/durable-objects/platform/pricing/#compute-billing)). An idle object can hibernate after 10 s or be evicted after 70–140 s ([lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/#durable-object-lifecycle-state-transitions)). A poll after that pays the constructor, which builds a `ManagedRuntime` (`src/inbox-do.ts` L519–L522), plus `#assertProvisioned`'s two `sqlite_master` reads (L533–L557).
- **A spike is needed** (spike item 1). A Worker in a non-EU colo pays two long-haul round trips per read (D1, then the DO) before any work. No document gives these numbers.

---

## 7. Attachment download and raw MIME

### Download flow

1. Grant check.
2. DO `getAttachment(messageId, index)` returns `{ r2_key, filename, size, sha256 }` only when the message is delivered and the attachment exists. Otherwise `NotFound`.
3. `const object = await env.MAIL.get(r2_key, { range: request.headers })`. R2 accepts `Headers` for `range` and parses `Range` itself. "If the header is missing, malformed, or specifies multiple ranges, R2 reads the full object." An unsatisfiable range throws an error ending in `(10039)` ([R2 Workers API, Ranged reads](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#ranged-reads)). `R2ObjectBody.body` is a `ReadableStream`, and `range` reports the offset and length served (`@cloudflare/workers-types` 5.20261201.1 `index.d.ts` L2471, L2519, L2524–L2545, L2552–L2556).
4. Return `HttpServerResponse.raw(new Response(object.body, { status, headers }))`:
   - `200`, or `206` with `Content-Range: bytes a-b/size` ([RFC 9110 §14.4](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.4), [§15.3.7.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.7.1)); `416` on `(10039)`;
   - `Accept-Ranges: bytes`;
   - `Content-Type: application/octet-stream`;
   - `X-Content-Type-Options: nosniff`;
   - `Cache-Control: no-store`, since it is authenticated content;
   - `ETag: "<sha256>"`;
   - `Content-Disposition` as below.

   **Never** use the sender's `declared_type` (ADR 0007).
5. **Rate-limit weight:** charge `delta = 1 + ceil(size / 1 MiB)` on the read limiter, so bulk downloads cost more than reads (threat-model §6).

Response bodies have "no enforced limit" ([Workers limits, Request and response](https://developers.cloudflare.com/workers/platform/limits/#request-and-response-limits)). The isolate's 128 MB is not touched, because the body streams.

### `Content-Disposition`

- RFC 6266 App. D: include an ASCII `filename` when it suffices; avoid `%XX`, `\` and non-ASCII in it; add `filename*` when the name cannot be expressed in ASCII; put `filename` first ([RFC 6266 App. D](https://www.rfc-editor.org/rfc/rfc6266.html#appendix-D)). Recipients "SHOULD pick `filename*`" ([§4.3](https://www.rfc-editor.org/rfc/rfc6266.html#section-4.3)).
- `filename*` is `UTF-8''` plus percent-encoded bytes. Only `attr-char` may stay literal: letters, digits and ``!#$&+-.^_`|~`` ([RFC 8187 §3.2.1](https://www.rfc-editor.org/rfc/rfc8187.html#section-3.2.1)). **`encodeURIComponent` is not enough:** it leaves `'`, `(`, `)` and `*` literal, and they are not `attr-char`. Escape those four too.
- Build the value from `cleanFilename(raw).value`, which is already reduced to the last segment, cleaned and capped at 255 code points. Build the ASCII fallback by replacing every non-`attr-char`, `"`, `\` and `%` with `_`.

### Raw MIME download

- **Value:** S/MIME or PGP, calendar parts, the original HTML, forensics, and re-parsing with another library.
- **Risk:** it is everything our clean-up exists to hide. Specifically:
  - CSS-hidden HTML text (spike 0004);
  - nested messages beyond depth 3;
  - sender-forged `Authentication-Results` and `X-CF-SpamH-Score` fields below Cloudflare's own (ADR 0007);
  - raw bidi, control and encoded-word tricks;
  - `Received` headers with IPs;
  - every attachment, unlabelled.

  None of the provenance fields can travel with it, so it cannot follow the response-shape rule.
- **Recommend:** not in v1. If agents need it later, give it its own scope (for example `raw`) and serve it with the same download headers, never as `message/rfc822`.

---

## 8. From Cloudflare's agentic-inbox

From [cloudflare-agentic-inbox.md](cloudflare-agentic-inbox.md), commit `48039bb`:

- **Take:**
  - Its MCP tool set as a checklist: `list_emails`, `get_email`, `get_thread`, `search_emails`. Ours drops `mailboxId`, because the grant decides.
  - Streaming attachments through the Worker with `Content-Disposition: attachment`.
  - Indexes on its most common read paths.
- **Skip:**
  - Page/offset pagination with a 100 cap. Offsets skip or repeat items under concurrent delivery; we use a keyset.
  - `LIKE` search, which broke on the 50-byte limit.
  - The unmarked 300-character `snippet`.
  - Returning `body_html`.
  - The subject-match thread fallback.
  - The single shared access policy.
- **Note:** its new-mail notification was a fire-and-forget DO call that "fails for mailboxes never opened in the UI". A durable cursor in the DO, as here, avoids that class of bug.

---

## Open for a spike (needs Cloudflare)

1. **Read latency breakdown.** Measure server-side timing for auth (D1), DO RPC and R2 time-to-first-byte, p50 and p95 over 200 requests each:
   - from the EU, and from at least one non-EU location;
   - for a warm DO, a DO idle past 10 s (hibernation eligible) and one idle past 140 s (evicted);
   - with default placement and with Smart Placement.

   Record the `cf-placement` header and where the DO runs. One way is to fetch `/cdn-cgi/trace` from inside the DO. **Unconfirmed** that this reports the DO's own colo.
2. **Location hint with jurisdiction:** does `INBOX.jurisdiction("eu").get(id, { locationHint: "weur" })` work, and does it change where a new object lands?
3. **Attachment streaming on real R2:** a 15 MiB attachment through the raw `Response` path. Check that `Content-Length` is present, that memory stays flat, that `206` with `Content-Range` works for single ranges and that `(10039)` becomes `416`.
4. **FTS rows read on the platform:** `rowsRead` for a ranked and a `newest` search on a seeded inbox of about 10,000 messages, compared with the local numbers from local test 3.
5. *(Only if the user wants long-poll.)* A DO RPC held for 25 s: billed duration in the dashboard, behaviour on disconnect.

## Open for a local test (no Cloudflare)

1. **`HttpApi` shapes:**
   - `Schema.Int` query fields decode from strings;
   - `:inboxId` params work;
   - a `StreamUint8Array` + `WithHeaders` endpoint and its generated OpenAPI;
   - a handler returning `HttpServerResponse.raw(new Response(stream, …))` keeps its status, headers and `Content-Length` through `handleAgentFetch`;
   - a declared `206` success appears in OpenAPI.
2. **FTS query builder corpus:** `"`, `""`, `*`, `:`, `{}`, `NEAR(`, `^`, `-`, `AND`/`OR`/`NOT` as words, unbalanced quotes, emoji, 512-byte input. Never a syntax error, and never a column filter that we did not write.
3. **FTS rowid = delivery sequence:** `newest` keyset and ranked queries on 10,000 and 100,000 synthetic documents. Compare `rowsRead` and time. Delete by rowid vs by `id`.
4. **Feed under concurrency:** parallel `ingest`, `releaseMessages` and feed reads in vitest. The union of the pages equals the set of delivered messages, with no gaps and no repeats.
5. **`Content-Disposition` encoder** against a filename corpus (RFC 8187 `attr-char`, `'()*`, `%41`, `\`, bidi, 255-code-point names).
6. **`cleanBodyText`:** CRLF to LF, controls stripped except tab and LF, flags raised.

## Decisions for the user

1. **Raw MIME download:** not in v1 (recommended), behind its own scope later, or under `read` now.
2. **Released mail:** hide all release metadata (recommended). Separately, choose whether `received_at` is exposed, since together with `delivered_at` it reveals that a message was held. Recommended: expose only `delivered_at`.
3. **Feed and agent state (with step 8):** does the delivery feed keep returning messages another agent has since archived or soft-deleted, with their state (recommended), or drop them? Is a separate `changes` feed for agent writes wanted in the Agent API unit or later?
4. **Search snippets:** none in v1 (recommended), or a marker-free snippet as an untrusted field.
5. **Long-poll:** none in v1 (recommended); polling with the read budget.
6. **Raw (uncleaned) header values in responses:** not exposed (recommended). Flags say when clean-up changed something.
7. **Non-EU measurement for spike item 1:** a VPS or a public check service. Spike 0005 left this open.
8. **Read auditing** (ADR 0002 puts "inbox activity audit (reads, decisions)" in the DO): writing an audit row per read makes every read a DO write ($1 per million rows written after the included amount). Should reads be audited per request, aggregated, or not at all (step 10)?

## Proposed ADR and feature changes (not edited here)

- **Feature 06:**
  - Replace "Open questions" with the endpoint table in §1.
  - Attachments are streamed (already ADR 0007). The cursor is the delivery sequence, opaque and unsigned.
  - Page limits are 1–100 (search 1–50).
  - No raw MIME in v1.
- **Feature 08:**
  - The v1 feed is `GET /v1/inboxes/{id}/feed`: deliveries only, oldest first, a permanent cursor, and `expired_since_cursor` when retention removed mail.
  - The starting cursor comes from `GET /v1/inboxes/{id}`.
  - No long-poll.
  - Note the proposed `changes` feed for step 8.
- **Feature 04 / `1_init` (before the first deploy):**
  - FTS rowid = `delivery_sequence`;
  - an `author_domain` column;
  - partial indexes for author, domain and `message_id` on delivered rows;
  - `attachments.rfc822_depth_exceeded`;
  - a `retention_floor` (with feature 12).
- **ADR 0007:**
  - Release metadata is never shown to agents.
  - Bodies get their own clean-up, which keeps line breaks.
  - Raw header values and raw MIME are not exposed in v1.
  - `hidden_nested_message` comes from `rfc822DepthExceeded`.
  - The FTS query is built by us from quoted terms, and agent input never reaches `MATCH` as is.
  - Snippets are absent or marker-free.
- **ADR 0006:** search and attachment downloads are weighted on the read limiter (`delta`), as threat-model §6 proposed.
- **ADR 0002:** each read is one composite DO RPC. Attachment bytes go from R2 to the Worker, never through the DO (32 MiB RPC limit). The R2 key never comes from the client.
- **Housekeeping:** remove `InboxDO.list()` and `search()` (test-only, raw subjects, raw `MATCH`) when the real read methods land. Stop `getMessage` returning `release.policy_change` to any agent-facing caller.
