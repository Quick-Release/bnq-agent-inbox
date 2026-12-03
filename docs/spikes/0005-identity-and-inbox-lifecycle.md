# Spike 0005 — Identity and inbox lifecycle

**Status:** done (2026-12-03); changes undone (see Teardown). Research order
step 5 (features 05 and 01).

Built on the reading-only research in
[identity-and-provisioning-contract.md](../research/identity-and-provisioning-contract.md).
Its "Open for a spike" and "Open for a local test" lists are the source of the
questions below; the numbers in brackets are the items on those lists.

## Goal

Settle what reading could not, before the Provisioning and identity unit is
grilled: whether a token lookup in D1 on every request is fast enough, how
many Rate Limiting bindings one Worker can have, what a thrown error looks like
across RPC today, whether a Workflow can delete a large inbox, and what a
Durable Object does after `deleteAll()`. Locally: what the entrypoint exposes
over RPC, and whether one `authenticate()` works behind both Effect `HttpApi`
and `createMcpHandler`.

**No product code changes on `main`.** Probes live in `spikes/identity/` and
are thrown away; the decisions they inform go to the grilling. The one
exception: if local test 1 confirms that `ownedInbox()` hands out a usable
`InboxDO` stub, that fix (`#private` helpers, `whoAmI` removed) is small enough
to keep, on its own branch, with a test.

## Questions to answer

**Local first (no Cloudflare)**

1. **What the entrypoint exposes** (local 1). In the vitest pool, call
   `ownedInbox`, `clientId` and `changeAllowlist` on `ProvisioningEntrypoint`
   through a service binding. Is each callable? Is the `InboxDO` stub that
   `ownedInbox` returns usable by the caller (call `list()` on it)? Then make
   them `#private` and confirm they are gone.
2. **Effect `HttpApi` errors** (local 2). A security middleware with
   `HttpApiSecurity.bearer` that fails with `Unauthorized` and `Forbidden`.
   Record the status codes and bodies, and find how to add
   `WWW-Authenticate: Bearer` (an error schema with headers, or an outer
   router middleware).
3. **MCP behind our verifier** (local 3). `createMcpHandler` from `agents`
   0.34.1 behind `requireBearerAuth` with a verifier that calls the same
   `authenticate()` as question 2. A tool reads the principal from
   `authInfo`; an expired token gets `401` with the challenge; a token for
   principal A cannot reach principal B's inbox.
4. **Token generation and parsing** (local 4). Rejection-sampled base62, the
   CRC32 checksum round trip, and the scanning regex: no false match inside
   JSON, URLs and log lines, no miss when the token is quoted.
5. **Resume after a long pause** (spike 6, moved to local). Pause an inbox
   with one raw object in R2 and no index row, move the sweep's clock past
   seven days, resume. Confirm today's sweep misses it, and that a catch-up
   sweep of the whole prefix on resume stores it once.

**Deployed (staging stage, workers.dev only)**

6. **D1 latency for auth** (spike 1). A probe Worker looks up one credential
   row by key id in an EU D1 database (about 10,000 rows) and returns only
   the server-side timing. Measure p50 and p95 over 200 requests from this
   machine: primary reads, then the Sessions API with
   `first-unconstrained` on a replicated database. Other continents only if
   you agree to a public check service (it would see the probe URL; the
   probe returns nothing secret). Decide whether an in-isolate cache is
   needed.
7. **Rate Limiting bindings per Worker** (spike 2). Deploy the probe with
   five Rate Limiting bindings (read, act, failed-auth, ingestion, one
   spare), on namespace ids not used elsewhere in the account. Record that
   the deploy succeeds and that each counts on its own.
8. **Thrown errors across RPC** (spike 3). At compatibility date 2026-11-25,
   a callee method throws an `Error` with a `code` property. Record what the
   caller receives (message, `code`, stack), and whether the runtime still
   logs the call as hung, as spike 0002 saw.
9. **Deletion Workflow** (spike 4). A Workflow with `jurisdiction: "eu"`,
   declared through Alchemy, deletes one inbox prefix of about 20,000 small
   objects in R2: list and delete in batches of 1,000, one step per batch.
   Record steps, duration, subrequests per step, retries, that a second
   `create` with the same instance id is refused, and the instance's
   jurisdiction through the API.
10. **`deleteAll()` and a stray call** (spike 5). After `deleteAll()` (with
    the alarm deleted), call the same DO id again. Record that it starts
    empty and runs its migrations. Then add a "provisioned" marker that only
    an explicit `initialise()` writes, and confirm a stray call is refused
    without writing anything. Check the storage metrics drop to zero.

## What it changes

| Where | Change | Undo |
| --- | --- | --- |
| Workers | Probe Worker `bnq-agent-inbox-spike-identity` on `workers.dev` (Alchemy, stage `spike-identity`): five Rate Limiting bindings, one RPC callee entrypoint, one test DO, one Workflow, all EU | `alchemy destroy`, checked through the API |
| D1 | `bnq-agent-inbox-spike-identity`, EU, about 10,000 fake credential rows (random hashes, no real tokens); read replication switched on for question 6 | Deleted by `alchemy destroy`; checked through the API |
| R2 | `bnq-agent-inbox-spike-identity`, EU, about 20,000 objects of 1 KiB under one prefix | Emptied by the Workflow itself, then deleted |

Nothing on `bnq.pt`, `banquinha.pt` or `quickcloud.dev`: no DNS, no Email
Routing, no mail is sent. No secrets are bound. Rate Limiting namespace ids
are chosen above the ones in use (spike 0004 used 4006). Cost: within Workers
Paid allowances (about 25,000 R2 class A operations, a few thousand requests).

## Credentials

A token minted with `scripts/mint-token.mjs`, 24 h expiry, stored in Sigillo
`dev` and revoked at the end, following
[cloudflare-credentials.md](../agents/cloudflare-credentials.md). Account
permissions only: Workers Scripts Write, D1 Write, Workers R2 Storage Write.
No zone permissions. Alchemy state stays local and is deleted at teardown.
Account ids come from the environment; none is written into the repo.

## Done when

- Every question has an answer with evidence in a **Findings** section here.
- The research note's "Unconfirmed" items are marked answered or still open.
- Features 01 and 05 and the decision list for the grilling reflect the
  answers. ADRs change only where a finding contradicts them (for example
  ADR 0004 on thrown errors).
- Local tests pass with `npm test`; `npm run typecheck` is clean.
- Everything in the table above is deleted, and the minted token is revoked.

The decisions in the research note (organization as a context argument,
token lifetime, rate-limit keys and budgets, OAuth for MCP, how types reach
Banquinha, pause semantics, reserved names, addresses, Banquinha's view of
mail) are **not** part of this spike. They go to the grilling.

## Needs from you

- **Go-ahead** for the deployed part (questions 6–10). The local part
  (questions 1–5) needs no Cloudflare and can start right away.
- Whether to measure D1 latency from other continents with a public check
  service (question 6), or from this machine only.

## Findings (2026-12-03, deployed 07:54–08:13 UTC)

Local probes in `spikes/identity/` (`rpc-exposure.test.ts`,
`shared-auth.test.ts`, `resume.test.ts`; run with
`npx vitest run --config spikes/identity/vitest.config.ts`). The deployed
probe is `spikes/identity/probe/` (Alchemy stage `spike-identity`, two
Workers on `workers.dev`, every route behind a throwaway probe key whose
SHA-256 was the only value in the config). D1 latency was measured from this
machine only (Lisbon/Madrid colos); no public check service was used.

| # | Question | Answer | Evidence |
| --- | --- | --- | --- |
| 1 | What the entrypoint exposes | **Worse than the note said.** Over the binding, `clientId()`, `whoAmI()`, `ownedInbox()` and `changeAllowlist()` are all callable. `ownedInbox()` returns a **usable `InboxDO` stub**: calling `changeAllowlist` on it directly added an allowlist entry with an empty acting user (skipping `isActingUserId`) and skipped the D1 quota publish. Ownership still held: client B got nothing for client A's inbox. Fix: `#private` helpers (or module functions), remove `whoAmI`, and a test that the RPC surface is a closed list | `rpc-exposure.test.ts` output |
| 2 | Effect `HttpApi` errors | `HttpApiMiddleware.Service` with `security: { bearer: HttpApiSecurity.bearer }` receives the token as `Redacted` (an empty string when the header is missing or another scheme is used; the scheme match is case-insensitive) and provides `CurrentPrincipal` to handlers. Missing, wrong-scheme and expired tokens → `401 {"_tag":"Unauthorized"}`; another principal's inbox and a missing inbox → the same `404 {"_tag":"NotFound"}`. **Effect's 401 has no `WWW-Authenticate`**, and a declared error is encoded through its schema, so a custom `HttpServerRespondable` on it is ignored. The challenge is added in a small wrapper around the web handler (a 401 without the header gets `Bearer realm="bnq-agent-inbox", error="invalid_token"`) | `shared-auth.test.ts`, `http-api.ts` |
| 3 | MCP behind our verifier | `createMcpHandler` (`agents` 0.34.1, stateless) behind `requireBearerAuth({ verifier })` from `@modelcontextprotocol/server` 2.4.0. The verifier calls the same `authenticate()` and returns `AuthInfo` with the principal in `extra` and `expiresAt` in **seconds** (the SDK refuses tokens without it). The server factory gets `authInfo` per request, so tools see the principal. Missing and expired tokens → `401` with `WWW-Authenticate: Bearer error="invalid_token"`; principal A reading B's inbox gets the same tool error as a missing inbox; B reads its own. The handler needs a `Host` header (it refused a request without one with `403 Missing Host header`) | `shared-auth.test.ts`, `mcp.ts` |
| 4 | Token format | `bnqai_<12>_<43><6>`, 68 characters, base62 by rejection sampling (bytes ≥ 248 dropped; all 62 symbols within 15 % of uniform over 86,000 samples). CRC32 matches the standard check value; every one-character change is rejected before any lookup. The scanning regex `(?<![A-Za-z0-9_])bnqai_[0-9A-Za-z]{12}_[0-9A-Za-z]{49}(?![A-Za-z0-9_])` finds the token in JSON, a URL query, a log line and quotes, and not inside a longer word. `authenticate()` compares SHA-256 hashes with `crypto.subtle.timingSafeEqual` (lengths checked first, since it throws on unequal lengths) and reports `missing`, `malformed`, `unknown`, `expired` or `revoked` internally; clients see one answer | `shared-auth.test.ts`, `auth.ts` |
| 5 | Resume after a long pause | **Confirmed gap.** Mail accepted just before a pause is acked without storing; the sweep skips the inbox while paused; after resuming 8 days later the sweep's 7-day window no longer reaches it, so it is never stored. A resume-time catch-up (list the whole prefix, `missingMessages`, enqueue) stored it once, and a second catch-up found nothing | `resume.test.ts` |
| 6 | D1 latency for auth | From Lisbon/Madrid to an EU primary in `EEUR`, a primary-key lookup costs **42 ms p50, 46 ms p95** (200 requests) of wall time; the SQL itself takes 0.13 ms. With read replication on (`mode: auto`), `first-primary` was 46/54 ms and `first-unconstrained` 46/52 ms, and **every** request was still served by the primary, so replicas bought nothing here. Other continents were not measured | `/d1/lookup` results |
| 7 | Rate Limiting bindings per Worker | Five bindings (namespaces 5001–5005) deployed on one Worker. **Each counts on its own:** after `RL_READ` blocked a key, the other four still allowed it. Each is approximate: with a limit of 5 per 10 s, 7 calls passed before the eighth was refused (spike 0004: 9 of 10) | `/ratelimit` results |
| 8 | Thrown errors across RPC | At compatibility date 2026-11-25 the caller receives the error with its class (`Error`, `TypeError`, `RangeError`), message and **own properties** (`code`, `detail`), marked `remote: true`, and no callee stack frames, both from the same Worker and from another Worker. **Across Workers the callee still logs each throw as an `exception` with "code had hung and would never generate a response"**, as spike 0002 saw; calls within one Worker log `ok`. So ADR 0004's rule (expected failures are return values) stands, for clean logs and alerts; a thrown error with a `code` is fine for unexpected failures | caller output, Workers Logs |
| 9 | Deletion Workflow | A Workflow declared through Alchemy with `jurisdiction: "eu"`; the API reports `jurisdiction: "eu"` on it. It deleted **20,000 objects of 1 KiB under one prefix in 38 s** (queued to done 40 s): 24 list-and-delete steps plus a verify step, each about 1.5 s and 2 subrequests, every step on its first attempt. **R2 `list` with `limit: 1000` returned 862 objects per page**, so the loop must follow `truncated`, never assume full pages. A second `create` with the same instance id failed with `instance.already_exists`, so the inbox id can be the instance id and a repeated delete call cannot start a second run. Seeding the same 20,000 objects from one Worker took 873 s (500 parallel puts per request), so writes, not deletes, were the slow side | Workflow status and instance API |
| 10 | `deleteAll()` and a stray call | After `deleteAlarm()` + `deleteAll()` the object reports no tables, no alarm and a database size of 4,096 bytes (the floor; the 200-row table had been about 300 KB). **After `ctx.abort()`, a stray call to the same name ran the constructor's migration and accepted 200 new rows**: a deleted inbox comes back empty and working, exactly as the note warned. With a "provisioned" marker that only an explicit `initialise()` writes (migrations run there, not in the constructor), stray writes were refused before initialisation and after deletion, and the object stayed at 4,096 bytes. Storage metrics in the dashboard were not checked (no analytics permission) | `/do` results |

**Outside the plan:** to read Workers Logs for question 8, a second token
(`Workers Observability Read` only, 4 h) was minted and revoked with the first.
A second Worker (`…-caller`) was added to test RPC across Workers.

## What this changes

- **Fix now (bug, not a decision):** the entrypoint's helpers become
  `#private` (or module functions), `whoAmI` goes, and a test pins the RPC
  method list. Today Banquinha's binding can reach an `InboxDO` stub and
  change the allowlist without the acting-user check.
- **For the grilling:** a D1 lookup costs about 42 ms per authenticated request
  from Iberia, and read replicas did not help; whether an in-isolate cache
  (with its revocation delay) is worth it is part of the token decisions.
  Resume needs a catch-up sweep (or pause must drain). Deletion as a Workflow
  is confirmed; the inbox DO needs the provisioned marker. RPC errors: keep
  return values for expected failures (ADR 0004 unchanged).
- **Code for the unit:** `spikes/identity/auth.ts`, `http-api.ts` and `mcp.ts`
  are the starting shape for the shared `authenticate()`; the
  `WWW-Authenticate` wrapper is needed on the Effect side only.

## Teardown (2026-12-03, 08:13 UTC)

- `alchemy destroy` deleted the Workflow, both Workers, both D1 databases and
  the R2 bucket (emptied by the Workflow first). The API then listed no
  Worker, D1 database, EU bucket or Workflow with `spike-identity` in its name.
- Durable Objects went with the Worker. Rate Limiting namespaces 5001–5005 hold
  no resource.
- Both minted tokens revoked (the deploy token then failed `tokens/verify`);
  their Sigillo entries deleted. Local Alchemy state, the probe key and
  scratch files deleted.
- Nothing touched a zone, DNS or Email Routing.
