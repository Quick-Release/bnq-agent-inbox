# Spike 0005 — Identity and inbox lifecycle

**Status:** planned (2026-12-03); waiting for a go-ahead before anything
touches Cloudflare. Research order step 5 (features 05 and 01).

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
