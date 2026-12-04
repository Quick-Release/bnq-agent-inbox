# Spike 0006, local part (questions 1–5): findings

Run on 2026-12-04, locally only: workerd through `@cloudflare/vitest-plugin`
1.10.2, `effect` 4.1.7, `@effect/sql-sqlite-do` 4.1.7. Nothing touched
Cloudflare. No product code changed: the probes copy or wrap product code.

**Rerun** (from the repo root; about 20 s, 67 tests):

```sh
npx vitest run --config spikes/agent-api/local-read-actions/vitest.config.ts --silent=false --reporter=verbose
npx tsc -p spikes/agent-api/local-read-actions   # type-checks the probes
```

**Layout.** `wrangler.jsonc` is `wrangler.test.jsonc` with `main` set to
`worker.ts`. That file re-exports the product Worker unchanged and adds three
probe Durable Objects:

- `FeedInboxDO`: the product `InboxDO` plus a feed read on the same SQL runtime.
- `FtsProbeDO`: bare SQLite, for the two FTS layouts.
- `ActProbeDO`: the §7 action schema of R8 and a `recordDecision`.

The re-exports must be named. `export *` dropped `ProvisioningEntrypoint`, and
workerd would not start.

| # | Question | Answer | Evidence |
| --- | --- | --- | --- |
| 1 | `HttpApi` shapes (R7-L1, R8-L7) | **Confirmed, with three gotchas.** (a) Query decoding from strings: `Schema.Int` (`"25"` → 25), `Schema.Boolean` (`"true"`) and `Schema.Array(String)` from repeated keys all work. One `in=x` becomes `["x"]`; `in=a,b` stays one string. Out-of-range values, `1.5`, `abc`, `0x10`, an empty value and a repeated scalar all give `400`. **`limit=1e2` decodes to 100.** (b) `:inboxId` works and is percent-decoded: `a%2Fb%20c` → `"a/b c"`. A literal `/` gives `404`. (c) `StreamUint8Array` + `WithHeaders` returns 200 with the typed headers and the exact bytes (3 MiB), but **no `Content-Length`**: the body is chunked. (d) `HttpServerResponse.raw(new Response(r2.body, …))` keeps the status (200 or 206) and every header, including an explicit `Content-Length` and `Content-Range`, through the wrapper copied from `handleAgentFetch`. A test checks that the copy matches `src/agent-api.ts`. **Without an explicit `Content-Length` none is visible in-process.** The same is true of a bare `new Response(r2.body)` or a `FixedLengthStream`, so whether workerd adds one on the wire is for question 9. Set it from `object.range` / `size` anyway. (e) OpenAPI: path param `required: true`, query fields `required: false`, the stream as `string`/`binary`, the `WithHeaders` headers, and a declared `206`. **Two streaming successes are refused at construction** ("Multiple streaming success responses are not supported"), and so is a buffered and a streaming success with the same status and type. So the `206` must be declared as a *buffered* `Schema.Uint8Array` + `asUint8Array()` + `status(206)`; the raw handler serves it as a stream anyway. (f) The `Idempotency-Key` header reaches the handler whatever case the client sends, **provided the schema key is lower-case**. A schema key written `"Idempotency-Key"` never matches: always `400`. Missing, empty or 256-character keys → `400`. (g) The wrapper adds `Retry-After: 60` to a handler's `TooManyRequests` `429` | `q1-http-api.test.ts`, `http-api-probe.ts` |
| 2 | FTS (R7-L2, R7-L3) | **Builder: contradicted on one point.** Over 66 hostile inputs (35 of them make raw `MATCH` fail), the note's builder (split on whitespace, quote each term, double `"`, our own `{…} :` filter) gives no syntax error and no column filter we did not write, **except for NUL**: `"\u0000"` and `"a\u0000b"` give `unterminated string`, because FTS5 ends a string at NUL. Fix: turn C0/C1 controls into whitespace before splitting, as `indexMessage` already does when indexing. With that, every input passes, with and without `in=`. Typed column names are text: built `body:secret` is the phrase "body secret", not a filter; unknown `in=` names (`rowid`, `__proto__`) → `bad_column`. A term that tokenizes to nothing (`😀`, `""`) matches nothing alone and is ignored next to a real term (`hello 😀` finds "hello"). **rowid = delivery sequence: confirmed, with a caveat on `rowsRead`.** Full table below. Newest-first page 1 reads 25 rows at 10k and at 100k (0.05–0.1 ms). Today's layout, which joins on `id`, reads 3 × the number of matches: 150,000 rows and 61 ms at 100k for a term in half the mail. Deleting by rowid reads **0** rows; deleting by `id` reads **every** row (10,000 / 100,000). **But `rowsRead` hides FTS work:** a ranked query reports 25 rows read while taking 25 ms at 100k (bm25 over 50,000 matches). A deep newest-first page (`rowid < mid`) reads every match above the cursor (25,026 rows) but stays at about 1 ms. So CPU, not `rowsRead`, is the cost to watch for ranked search (relevant to question 10) | `q2-fts.test.ts`, `fts-query.ts`, `fts-do.ts` |
| 3 | Feed under concurrency (R7-L4) | **Confirmed.** On the product `InboxDO`: 600 parallel `ingest` calls (one third delivered directly, the rest quarantined as `not_allowlisted`), four `changeAllowlist` releases in mid-stream (400 released), and three pollers (page sizes 5, 7 and 13) running all the while. Each poller's union is exactly the delivered set, in delivery order, with no repeats. Sequences are 1…600 with no holes, and the counter is 600. A further 120 whole-feed reads were issued *between* ingests. They returned 120 different lengths, and each was an exact prefix of the final order whose length equalled the counter it saw: no sequence was ever visible before a smaller one, and none was taken but not yet visible. The same result holds for the read in a transaction and as plain statements | `q3-feed.test.ts`, `feed-do.ts` |
| 4 | Response clean-up (R7-L5, R7-L6) | **Confirmed, with three corrections.** The encoder (ASCII `filename` first; `filename*=UTF-8''…` only when the ASCII form loses something; everything outside `attr-char` percent-encoded) passes 36 names: quotes, `;`, `%41`, `100%`, paths, CR/LF, NUL, bidi, tag characters, encoded words, injected `filename*=`, 300 characters and 255 emoji. Every header is accepted by `Headers` and matches the RFC 6266/8187 grammar, `filename*` decodes to the cleaned name, and no input adds a parameter. `encodeURIComponent` alone leaves `'()*` literal (confirmed). Corrections: (a) **`cleanFilename` keeps lone surrogates**, and `TextEncoder` turns them into U+FFFD, so `filename*` would not round-trip. Apply `toWellFormed()` first. (b) **`cleanFilename` keeps TAB**, because the display clean-up exempts it. The header encodes it safely (`%09`, `_`), but the name a client saves contains a tab. Strip it for filenames. (c) `cleanBodyText` as specified (CRLF → LF; controls except tab and LF stripped; bidi and invisible characters stripped; NFC; flags) works, keeps every line break, and is idempotent. But it **must map lone CR, VT and FF to LF**, or `a\rb` becomes `ab` (the probe does, with a `line_breaks_normalised` flag). **Reusing the display set of invisible characters strips ZWJ and ZWNJ:** `👨‍👩‍👧` becomes three emoji, Persian `می‌خواهم` is misspelt, and ordinary text raises `invisible_stripped`. Keep U+200C and U+200D in bodies; ZWSP and tag characters are still stripped | `q4-cleanup.test.ts`, `response-cleanup.ts` |
| 5 | DO SQLite features and act semantics (R8-L4, R8-L5, R8-L6) | **Confirmed, and one assumption was too cautious.** `PRAGMA foreign_keys` is **1** by default. An FK violation fails, and deleting a message cascades to labels, decisions, `message_reads` and attachments, both in the R8 schema and in the product `1_init` (`attachments`). `activity` (no FK) survives. Note that `PRAGMA foreign_keys = OFF` is accepted and takes effect. `WITHOUT ROWID` works (`pragma_table_list.wr = 1`). `json_valid`/`json_type`/size checks in `CHECK` refuse arrays, non-JSON and more than 16 KiB, and the label `GLOB` checks refuse what they should. `RAISE(ABORT)` in a `BEFORE UPDATE` trigger surfaces as `decisions are append-only: SQLITE_CONSTRAINT (SQLITE_CONSTRAINT_TRIGGER)`. Row-value `DELETE … WHERE (a, b) IN (SELECT … LIMIT 50)` works: 50 then 30 rows written. **`DELETE … ORDER BY … LIMIT` also works in workerd's SQLite**, so the row-value form is not required. `sqlite_version()` is not authorised. **Fingerprint:** after Effect decoding, `Struct` puts declared fields in schema order, but a free `data` record keeps the client's key order. So **sorted-key serialisation is required**; with it, key order and whitespace never change the fingerprint, unknown keys are dropped, and the target, operation and values (including `1` vs `"1"`) do change it. Label order changes it unless label lists are decoded as sets; the probe sorts and de-duplicates them, and recommends that. **Concurrency** (40 rounds each): same key, started together → 40/40 one `201` and one replay with the same decision id; different keys on the same `expected_version` → 40/40 one `201` and one `409`. This also holds when the SHA-256 is computed inside the transaction, and when a real `setTimeout` runs inside it twice (between the checks and the writes, and mid-write). A plain synchronous read sent during that paused transaction waited until it committed. That is the input gate, not only Effect's connection semaphore, since the read does not use Effect. Controls without `withTransaction`: same key → 40/40 rounds wrote **two decisions** and the second call failed on the `idempotency_keys` primary key (`500`); same version → 40/40 rounds gave **two `201`s**; a mid-act read saw the decision row but the old message version. So the transaction is what makes the note's semantics hold | `q5-act.test.ts`, `act-do.ts`, `fingerprint.ts` |

## Question 2: rows read and time

The FTS rowid is the delivery sequence (`seq`) or, in today's `1_init`, an
implicit rowid with `id UNINDEXED` (`current`). The synthetic corpus has 80
body words per message: `invoice` in 50 % of messages, `quarterly` in 5 %,
`zebracorn` in 0.1 %. Pages are `LIMIT 26`. Time is per execution: 20
executions in one call, measured from the caller, minus an empty call. It is
local and relative only.

| Form | 10k `invoice` rows read / ms | 100k `invoice` rows read / ms | 100k `quarterly` | 100k `zebracorn` |
| --- | --- | --- | --- | --- |
| seq: newest, page 1 (`ORDER BY rowid DESC`) | 25 / 0 | 25 / 0.05 | 25 / 0.05 | 25 / 0.05 |
| seq: newest, page 1, joined to `messages` on the sequence | 51 / 0 | 51 / 0.1 | 51 / 0.05 | 51 / 0 |
| seq: newest, keyset at the middle (`rowid < mid`) | 2,526 / 0.2 | 25,026 / 1.1 | 2,526 / 0.2 | 76 / 0.05 |
| seq: ranked, page 1 (`ORDER BY rank`) | 25 / 2.4 | 25 / 25.2 | 25 / 2.5 | 25 / 0.05 |
| seq: ranked, window 200, offset 175 | 199 / 2.35 | 199 / 25.25 | 199 / 2.45 | 100 / 0.05 |
| current: newest, joined on `id` | 15,000 / 5.5 | 150,000 / 61.6 | 15,000 / 13.5 | 300 / 0.15 |
| current: ranked, page 1 | 25 / 2.35 | 25 / 25.4 | 25 / 2.45 | 25 / 0.05 |
| seq: `DELETE … WHERE rowid = ?` | 0 read, 1 written | 0 read, 1 written | | |
| current: `DELETE … WHERE id = ?` | 10,000 read, 1 written | 100,000 read, 1 written | | |

Query plan for the keyset form: `SCAN messages_fts VIRTUAL TABLE INDEX 192:M6<`.
FTS5 receives the rowid bound but still walks the doclist from the top.
Seeding took 0.35 s for 10,000 messages and about 4 s for 100,000, per layout.

## Against the notes' claims

| Note item | Claim | Result |
| --- | --- | --- |
| R7-L1 | `Schema.Int` query fields decode from strings; `:inboxId` works | Confirmed (`1e2` is accepted as 100) |
| R7-L1 | A raw `Response` keeps status, headers and `Content-Length` through `handleAgentFetch` | Confirmed for status and headers, including an explicit `Content-Length`. No implicit `Content-Length` is visible in-process (wire: question 9) |
| R7-L1 | A `StreamUint8Array` + `WithHeaders` endpoint and its OpenAPI | Confirmed. It streams chunked, with no `Content-Length` |
| R7-L1 | "Add [the 206] as a second success with `HttpApiSchema.status(206)`" | **Contradicted as worded**: a second *streaming* success is refused. Declare the 206 as a buffered `Uint8Array` |
| R8-L7 | `Idempotency-Key` through `headers` (lower-case name); the wrapper's `Retry-After` | Confirmed. A capitalised schema key never matches |
| R7-L2 | The builder never gives a syntax error or a foreign column filter | **Contradicted for NUL**; holds once controls become whitespace |
| R7-L3 | rowid = sequence makes newest-first a keyset and delete a rowid lookup | Confirmed. `rowsRead` under-reports ranked work, and a deep keyset page reads every match above the cursor |
| R7-L4 | Commit order equals sequence order; no gaps or repeats | Confirmed |
| R7-L5 | RFC 8187 encoder; `encodeURIComponent` is not enough | Confirmed. Add `toWellFormed()`, and strip tab from filenames |
| R7-L6 | `cleanBodyText`: CRLF to LF, controls stripped except tab and LF, flags | Confirmed. Map lone CR, VT and FF to LF, and keep ZWJ and ZWNJ |
| R8-L4 | FKs and cascade, `WITHOUT ROWID`, JSON in `CHECK`, `RAISE(ABORT)`, row-value `IN` | Confirmed. `DELETE … LIMIT` also works; `PRAGMA foreign_keys = OFF` is not blocked |
| R8-L5 | The fingerprint is stable after decoding, with sorted keys | Confirmed, and sorting is needed for `data`. Labels: decode as sets |
| R8-L6 | One decision and one replay; one `201` and one `409`; no `409 in progress` needed | Confirmed. It holds even with real timers inside the transaction, and fails without the transaction |

## Not answerable locally

- **`416` for an unsatisfiable range.** Local R2 never throws `(10039)`. An
  unsatisfiable, multiple, malformed or reversed range returns the whole object
  as `200`, with `range = {offset: 0, length: size}`. This stays with question 9
  on real R2, together with `Content-Length` on the wire.
- **Absolute timings.** The times above are from this machine and are only
  useful for comparing forms; question 10 measures on the platform.
