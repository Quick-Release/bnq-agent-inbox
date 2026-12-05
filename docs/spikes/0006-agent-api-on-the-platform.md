# Spike 0006 — Agent API on the platform

**Status:** done (2026-12-04); changes undone (see Teardown). Research order
steps 7, 8 and 9 (features 06, 07, 08 and 10). claude.ai and outside-Europe
latency were skipped by the user's choice and stay open.

Built on three reading-only notes:
[agent-read-api.md](../research/agent-read-api.md) (R7),
[agent-actions-and-decisions.md](../research/agent-actions-and-decisions.md)
(R8) and [mcp-interface.md](../research/mcp-interface.md) (R9). Their "Open
for a spike" and "Open for a local test" lists are the source of the
questions below; the references in brackets point at those lists (for
example R7-S1 is R7's spike item 1, R9-L2 is R9's local test 2).

## Goal

Settle what reading could not, before the Agent API unit is grilled: how long
one agent read takes end to end (D1 auth, then a call to an EU inbox DO, then
R2), whether attachment streaming and FTS behave on the platform as they do
locally, what one act costs in DO rows and CPU, and how real MCP clients
(claude.ai above all) behave against a stateless `createMcpHandler` behind a
plain bearer token. Locally: the `HttpApi` shapes the endpoints need, the
FTS query builder, the feed under concurrency, the shared auth gate for
`/v1` and `/mcp`, idempotency, and the DO SQLite features the action schema
assumes.

**No product code changes on `main`.** Probes live in `spikes/agent-api/`
and are thrown away; the decisions they inform go to the grilling.

## Questions to answer

**Local first (no Cloudflare; `@cloudflare/vitest-plugin`)**

1. **`HttpApi` shapes** (R7-L1, R8-L7). `Schema.Int` query fields decode
   from strings; `:inboxId` path params; a streamed binary response with
   custom headers (both `StreamUint8Array` and `HttpServerResponse.raw(new
   Response(...))`) keeps status, headers and `Content-Length` through
   `handleAgentFetch`; a declared `206` appears in the OpenAPI; an
   `Idempotency-Key` header reaches the handler; the wrapper adds
   `Retry-After` to a budget `429`.
2. **FTS** (R7-L2, R7-L3). The query builder never produces a syntax error
   or a column filter we did not write, over a hostile corpus (`"`, `*`,
   `:`, `{}`, `NEAR(`, `^`, `-`, `AND`/`OR`/`NOT` as words, unbalanced
   quotes, emoji, 512 bytes). With the FTS rowid equal to the delivery
   sequence: `rowsRead` and time for newest-first and ranked queries on
   10,000 and 100,000 synthetic messages; delete by rowid vs by `id`.
3. **Feed under concurrency** (R7-L4). Parallel `ingest`, release and feed
   reads: the union of the pages equals the delivered set, no gaps, no
   repeats.
4. **Response clean-up** (R7-L5, R7-L6). The `Content-Disposition` encoder
   (RFC 6266 / RFC 8187) over a filename corpus; a body clean-up that keeps
   line breaks and raises its flags.
5. **DO SQLite features and act semantics** (R8-L4, R8-L5, R8-L6). Foreign
   keys and `ON DELETE CASCADE`, `WITHOUT ROWID`, JSON checks in `CHECK`,
   `RAISE(ABORT)` in a trigger, row-value `IN` deletes; request fingerprints
   stable across key order; two same-key acts started together give one
   result and one replay; two acts on the same `expected_version` give one
   success and one `409`.
6. **MCP** (R9-L1 to R9-L6, and the scratch checks R9 already ran, moved
   into `spikes/agent-api/`). One auth gate for `/v1` and `/mcp`: the same
   `401` with the challenge for missing, bad, expired and revoked tokens, the
   IP block list on both, `400` for an array body, the read budget charged
   once per POST. Not-found and no-grant tool results byte-identical, with no
   attacker text in them. Idempotency through a tool argument. Whether
   `listChanged: false` stops the SDK advertising it. A factory that throws
   gives `-32603` without leaking the error. Effect Schema adapters
   (`toStandardJSONSchemaV1(toStandardSchemaV1(s))`, `optionalKey`) and an
   output schema with a transform such as `Schema.Date`.

**Deployed (staging stage, `workers.dev` only)**

7. **Read latency breakdown** (R7-S1). Server-side timing of the D1 auth
   lookup, the inbox DO call and R2 time to first byte, p50 and p95 over 200
   requests each: from this machine (Iberia) and from at least one place
   outside Europe; for a warm DO, one idle past 10 s and one idle past
   140 s; with default placement and with Smart Placement. Record
   `cf-placement` and, if it can be found, where the DO runs.
8. **Location hint with jurisdiction** (R7-S2). Whether
   `INBOX.jurisdiction("eu").get(id, { locationHint })` is accepted and
   changes where a new object lands.
9. **Attachment streaming on real R2** (R7-S3). A 15 MiB attachment through
   the raw `Response` path: `Content-Length` present, memory flat, a single
   range gives `206` with `Content-Range`, an unsatisfiable one `416`.
10. **Search on the platform** (R7-S4). `rowsRead` for a ranked and a
    newest-first search on a seeded inbox of about 10,000 messages,
    compared with question 2.
11. **Cost of an act and of read accounting** (R8-S1, R8-S2). CPU time and
    rows written for one decision with a state change, two labels, the
    idempotency row, the budget upsert, the activity row and a 50-key
    expiry sweep; rows written per read with and without a per-message
    read record.
12. **Rate Limiting `delta`** (R8-S3). A call with `delta > 1` is refused
    at the limit and not counted when refused.
13. **MCP clients** (R9-S1 to R9-S4). `/mcp` on the probe Worker, a test
    principal with `read` on one inbox and `act` on another:
    - which protocol lane claude.ai, Claude Code and Codex use (log
      `MCP-Protocol-Version`, `initialize` vs `server/discover`, any GET or
      `subscriptions/listen`), and the Messages API MCP connector if a key
      is available;
    - claude.ai with a wrong token, a token that expires mid-conversation, a
      `429` with `Retry-After`, and a `401` carrying `resource_metadata` on
      a "No sign in" connector;
    - the source IPs of claude.ai calls (the per-IP failed-auth limit);
    - whether claude.ai sees a new act tool after a grant is added, without
      reconnecting;
    - `AsyncLocalStorage`, SSE responses and CPU per `tools/call` on
      workerd.

Long-poll (R7-S5) is **not** in this spike: the R7 recommendation is no
long-poll in v1. It is added only if the grilling wants long-poll.

## What it changes

| Where | Change | Undo |
| --- | --- | --- |
| Workers | Probe Worker `bnq-agent-inbox-spike-agent-api` on `workers.dev` (Alchemy, stage `spike-agent-api`): the agent `fetch` with `/v1` and `/mcp`, the inbox DO (EU), two Rate Limiting bindings on namespace ids not used elsewhere, every probe route behind a throwaway probe key whose SHA-256 is the only value in the config | `alchemy destroy`, checked through the API |
| D1 | `bnq-agent-inbox-spike-agent-api`, EU: one organization, two inboxes, one test principal with one credential | Deleted by `alchemy destroy`; checked through the API |
| R2 | `bnq-agent-inbox-spike-agent-api`, EU: about 10,000 small synthetic messages and one 15 MiB attachment | Emptied and deleted at teardown |
| claude.ai | One custom connector in your account, pointing at the probe's `workers.dev` URL, with the test credential as a request header | You remove it at teardown |

Nothing on `bnq.pt`, `banquinha.pt` or `quickcloud.dev`: no DNS, no Email
Routing, no mail is sent. Messages are seeded through a probe route, not by
mail. The test credential is minted by the probe, kept in Sigillo `dev` while
the spike runs, never written to the repo or a command line, and revoked
with the D1 database. Cost: within Workers Paid allowances.

## Credentials

A token minted with `scripts/mint-token.mjs`, 24 h expiry, stored in Sigillo
`dev` and revoked at the end, following
[cloudflare-credentials.md](../agents/cloudflare-credentials.md). Account
permissions only: Workers Scripts Write, D1 Write, Workers R2 Storage Write;
plus Workers Observability Read for CPU and logs, if needed. No zone
permissions. Alchemy state stays local and is deleted at teardown.

## Done when

- Every question has an answer with evidence in a **Findings** section here.
- The three notes' "Unconfirmed" items are marked answered or still open.
- Features 06, 07, 08 and 10 and the decision lists for the grilling reflect
  the answers. ADRs change only where a finding contradicts them.
- Local probes pass; `npm run typecheck` is clean.
- Everything in the table above is deleted, the minted token is revoked, and
  the claude.ai connector is removed.

The decisions in the three notes (endpoints, action set, soft-delete,
`needs_human`, budgets, read auditing, release metadata, connector token
lifetime, ChatGPT, hostname) are **not** part of this spike. They go to the
grilling.

## Needs from you

- **Go-ahead** for the deployed part (questions 7–13). The local part
  (questions 1–6) needs no Cloudflare and can start right away.
- **Outside-Europe measurement** for question 7: a VPS you name, a public
  check service (it would see the probe URL; the probe returns only
  timings), or this machine only.
- **claude.ai** for question 13: adding and later removing one custom
  connector in your account (it needs your login). Say whether an Anthropic
  API key in Sigillo may be used for the Messages API connector check, or
  skip that client.

## Findings

Run on 2026-12-04 (deployed 15:24–16:20 UTC) in three threads, each with its own findings file and rerun command:
[local-read-actions/FINDINGS.md](../../spikes/agent-api/local-read-actions/FINDINGS.md)
(questions 1–5, 67 tests),
[local-mcp/FINDINGS.md](../../spikes/agent-api/local-mcp/FINDINGS.md)
(question 6, 14 tests) and
[deployed/FINDINGS.md](../../spikes/agent-api/deployed/FINDINGS.md)
(questions 7–13). The evidence (test names, `OBSERVED` lines, measured
numbers) is in those files; this table is the summary. Latency was measured
from Aveiro (Portugal) only, Worker in `MAD`.

| # | Question | Answer |
| --- | --- | --- |
| 1 | `HttpApi` shapes | **Works, with gotchas.** Query strings decode to `Schema.Int` (`1e2` is accepted as 100); `:inboxId` is percent-decoded. `StreamUint8Array` streams chunked with **no `Content-Length`**; `HttpServerResponse.raw(new Response(...))` keeps status and every header, so attachments use the raw path and set `Content-Length` themselves. **A second streaming success is refused at construction**, so the `206` is declared as a buffered `Uint8Array` and served raw. The `Idempotency-Key` schema key must be lower-case or it never matches. The wrapper adds `Retry-After` to a handler `429` |
| 2 | FTS | **Builder holds after one fix:** NUL ends an FTS5 string, so controls become whitespace before splitting (as indexing already does); then 66 hostile inputs give no syntax error and no foreign column filter. **FTS rowid = delivery sequence confirmed:** newest-first page reads 25 rows at 100,000 messages (today's join on `id` reads 150,000 and takes 61 ms); delete by rowid reads 0 rows, by `id` every row. `rowsRead` under-reports ranked work (25 rows, 25 ms at 100,000 matches) |
| 3 | Feed under concurrency | **Confirmed** on the product `InboxDO`: 600 parallel ingests, releases mid-stream, three pollers. Every poller saw exactly the delivered set in order, no gaps, no repeats; no sequence was ever visible before a smaller one |
| 4 | Response clean-up | **Confirmed, three corrections:** `cleanFilename` keeps lone surrogates (apply `toWellFormed()`) and tab (strip it in filenames); body clean-up must map lone CR, VT and FF to LF, and keep ZWJ and ZWNJ (stripping them breaks emoji sequences and Persian text) |
| 5 | DO SQLite and act semantics | **Confirmed:** foreign keys are on by default and cascades work (also for `attachments` in `1_init`); `WITHOUT ROWID`, JSON in `CHECK`, `RAISE(ABORT)`, `DELETE … LIMIT` all work. Fingerprints need sorted-key serialisation for free `data`, and labels decoded as sets. With `withTransaction`: same key twice → one decision and one replay; same `expected_version` → one `201` and one `409` (40/40 rounds). **Without the transaction both fail every round** |
| 6 | MCP, local | **Confirmed:** one gate gives byte-identical `401`/`429` on `/v1` and `/mcp` (it must copy Effect's JSON body and `Content-Length`), one IP block list, `400` for array bodies before any charge, one read charge per POST (a 2025-lane client spends two extra units per conversation, not one). Not-found and no-grant are byte-identical with no attacker text. Idempotency works as a tool argument. **`listChanged: false` is honoured** and makes `subscriptions/listen` close at once. A throwing factory gives `-32603`/`500` with nothing leaked. Schema adapters confirmed; the helper's type parameter is `Schema.Decoder<unknown>`; output schemas must avoid transforms whose encoded and type JSON Schemas differ (`NumberFromString`). Host, origin and CORS options confirmed |
| 7 | Read latency | **From Iberia only:** D1 auth ~60 ms, then the EU DO 40–65 ms warm, then R2 80–90 ms, in sequence: **~200 ms server-side per message read (p50 217, p95 238), ~350 ms when the DO has been idle past ~140 s.** Smart Placement never moved the Worker (`local-MAD`). EU DOs land in FRA, MXP, VIE, WAW, PRG, ARN or OTP, never in Iberia; `cdn-cgi/trace` from inside the DO is a usable proxy for its colo. **Outside Europe: open** |
| 8 | Location hint with jurisdiction | **Accepted, no visible effect:** non-EU hints still land in the EU, and `weur`/`eeur` did not steer placement within it |
| 9 | Attachment streaming | **Works:** `Content-Length` on the 15 MiB download, `206` with `Content-Range` for single, open and suffix ranges, R2 error 10039 mapped to `416`. **Gap:** a multi-range header makes R2 return the whole object, so the API must refuse multi-range itself (or answer `200`). Memory not measured (no analytics permission); 14 ms CPU for the full download suggests streaming |
| 10 | Search on the platform | **`rowsRead` does not count FTS5's own reads** (39 for any `LIMIT 20` query with 20+ matches); `count(*)` costs one row per match, so **never return totals**. Search RPC 34–49 ms including the round trip; DO CPU p95 13 ms. Ingest writes 5 rows per message with FTS |
| 11 | Cost of an act and of read accounting | A full decision writes **16 rows** (+1 per expired key swept), ≤ 1 ms DO CPU; a replay writes 2. Read accounting: 1 row per read with the upsert, **0** for repeats inside a 5-minute throttle |
| 12 | Rate Limiting `delta` | **Contradicts the docs' reading:** a call is allowed whenever the counter is still at or below the limit, whatever its `delta`, so a bulk act of N can overshoot by up to N. Refused calls are not counted. Windows behave as fixed 60 s windows |
| 13 | MCP clients | **Claude Code 2.1.336 uses the modern lane** (2026-07-28, `server/discover`, holds `subscriptions/listen` open); **Codex 0.172.0 uses the 2025 lane** (`initialize`), so `legacy: "stateless"` must stay. Claude Code gives up on a `429` without using `Retry-After`, and with a static `Authorization` header ignores `resource_metadata`. `AsyncLocalStorage` works on workerd; a `tools/call` costs 4–7 ms CPU. **Open:** everything claude.ai (skipped by the user), the Messages API connector (no key), Codex tool calls (expired login) |

**Outside the plan:** a pre-existing bug in the root `vitest.config.ts`:
`onUnhandledError` calls `isInboxRefusal`, which is defined nowhere, so an
unhandled error during tests would throw `ReferenceError` instead of being
filtered. `npm test` passes because the hook rarely runs; `tsc` misses it
because `vitest.config.ts` is not in any tsconfig. The MCP probes added
`agents` 0.34.1, `@modelcontextprotocol/server` 2.4.0 and `zod` 4.6.7 to the
root `devDependencies` (pinned exactly).

## What this changes

- **For the grilling (latency):** a read is three EU round trips in
  sequence, about 200 ms from Iberia. The levers: run auth and the DO call in
  parallel (the DO can check the grant), skip R2 when the DO holds the text,
  or the in-isolate auth cache ADR 0006 keeps as a fallback. `locationHint`
  and Smart Placement do not help.
- **For the unit's code:** attachments on the raw path with an explicit
  `Content-Length`, the `206` declared buffered, multi-range refused; the FTS
  builder turns controls into whitespace; FTS rowid = delivery sequence in
  `1_init`; no total counts on search; filename and body clean-up corrections
  (question 4); act writes in one `withTransaction`; sorted-key
  fingerprints; the MCP gate copies Effect's error bodies; `listChanged:
  false`; keep the 2025 lane.
- **Rate limits:** act charges stay at `delta` 1; a bulk endpoint, if ever
  added, cannot rely on the binding to stop at the limit (ADR 0006).
- **Still open:** claude.ai custom connector behaviour, the Messages API
  connector, latency outside Europe. None blocks the grilling; claude.ai
  can be checked when the first real connector is set up.

## Teardown (2026-12-04, 16:20 UTC)

Test credential revoked, then deleted with D1; R2 bucket emptied; `alchemy
destroy --stage spike-agent-api` removed the Worker, its DO namespace, both
Rate Limiting bindings, D1 and R2. Checked through the API: nothing named
`spike-agent-api` is left, and the `workers.dev` URL answers `404`. The
minted token is revoked (`tokens/verify` → `401`); the Sigillo `dev` entries
are deleted; local Alchemy state is deleted. No claude.ai connector was
added. Nothing touched `bnq.pt`, `banquinha.pt` or `quickcloud.dev`.
