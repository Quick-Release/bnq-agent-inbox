# Spike 0006 — Agent API on the platform

**Status:** planned (2026-12-04); not started. Research order steps 7, 8 and 9
(features 06, 07, 08 and 10).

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
