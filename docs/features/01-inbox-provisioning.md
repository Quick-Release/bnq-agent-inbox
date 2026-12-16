# 01 — Inbox provisioning and lifecycle

**Status:** researched in the [research note](../research/identity-and-provisioning-contract.md)
(step 5, 2026-12-03) and [spike 0005](../spikes/0005-identity-and-inbox-lifecycle.md) (done the same day). Transport decided in [ADR 0004](../adr/0004-banquinha-service-binding.md).
Grilled 2026-12-03 (Provisioning and identity unit): decisions in ADRs 0001, 0004, 0005 and 0007; spec [#19](https://github.com/Quick-Release/bnq-agent-inbox/issues/19), tickets #20–#29.

## What it must do

Banquinha (the only caller, through a service binding) creates, updates,
pauses, resumes and deletes inboxes, and manages agent principals and grants
(ADR 0006). Each inbox has:

- an address `<name>@bnq.pt` (ADR 0001)
- a **purpose** (returned to agents as data, never as instructions; ADR 0007)
- an owner (the Banquinha client it belongs to; checked on every call)
- a sender policy (allowlist on by default; ADR 0007)
- a state: active, paused (reject new mail), or deleted

Creating an inbox is a registry write only: the apex catch-all already routes
its mail to the Worker. **Deleting** an inbox runs a Workflow that purges R2,
the inbox's DO and its D1 rows, and leaves an **address tombstone** so the
address is never reissued (ADR 0005).

## Findings (step 5 reading)

- **Every method takes a versioned context** (organization, acting user, role,
  `requestId`) if the grilling accepts it (feature 05); props name only the
  calling Worker. Draft method list in the research note, section 7: inbox
  create, get, list, update, pause, resume, delete; principals; credentials
  issue, rotate, revoke (token returned once); grants; the existing policy
  methods; `getInboxStatus`.
- **`getInboxStatus` replaces the skeleton `listMessages` and
  `searchMessages`:** counts, usage, quota state, last delivery; no
  attacker-written text, consistent with ADR 0007.
- **Pause and resume:** a paused inbox rejects new mail, and mail in flight
  waits in R2 for the sweep. The sweep covers only active inboxes and looks
  back 7 days, so after a pause longer than a week that mail is never stored.
  Resume needs a catch-up sweep of the whole prefix (spike 0005, question 5).
- **Delete:** a Workflow, which can now run in the EU jurisdiction (Alchemy
  supports it). Order: mark deleted and tombstone in one D1 batch, remove
  grants, tell the DO to refuse writes, wait for in-flight consumers, sweep
  the R2 prefix, `deleteAll()` the DO, sweep R2 again later. After
  `deleteAll()` a stray call silently recreates an empty, working inbox,
  because the constructor runs migrations; proposal: a "provisioned" marker
  written only by an explicit `initialise()` (spike 0005, questions 9–10).
- **Addresses:** Email Routing has no internationalized local parts, so ASCII
  only is forced. `isValidLocalPart` is close to right; proposal: maximum 40
  characters, reserved names compared on a skeleton (dots and hyphens removed,
  look-alikes folded). Reserve RFC 2142 roles, `postmaster`, and `admin`,
  `administrator`, `webmaster`, `hostmaster`, which certificate authorities
  accept as proof of domain control (to confirm against the CA/Browser Forum
  Baseline Requirements).
- **Shared types:** Banquinha keeps versioned DTOs (`schemaVersion`) in its
  `@banquinha/contracts` package and copies binding method types by hand.

## Decisions for the grilling (recommendations in the research note)

- How the RPC types reach Banquinha (recommend: one dependency-free contract
  file here, copied into Banquinha by a script, hash-checked on both sides).
- What pausing means for agents (recommend: intake only; agents keep reading).
- How the reserved list stays in sync (recommend: a static list, a D1 table
  fed by Banquinha for client-site names, and a DNS check).
- One address per inbox, no rename, no aliases (recommend: yes); whether an
  organization may reclaim its own tombstoned address (ADR 0005: never).
- Whether Banquinha sees any delivered mail (recommend: no; counts only).
- From Ingestion: the acting-user argument on policy RPCs becomes part of the
  context; what Banquinha shows from `listQuarantine` stays as ADR 0007 says.

## Spike 0005 answers

- **Deletion Workflow confirmed:** an EU-jurisdiction Workflow deleted 20,000
  R2 objects in 38 s (about 1.5 s and 2 subrequests per step, no retries).
  R2 `list` returned 862 keys per page at `limit: 1000`, so the loop follows
  `truncated`. A second `create` with the same instance id is refused, so the
  inbox id can be the instance id.
- **The DO needs the provisioned marker:** after `deleteAll()`, a stray call
  re-ran the constructor's migration and accepted writes. With migrations in
  an explicit `initialise()` and a marker it writes, stray calls were refused
  and the object stayed empty.
- **Resume needs a catch-up:** mail in flight at pause time is never stored
  after a pause longer than the sweep's 7 days; a sweep of the whole prefix on
  resume stored it once (decision: catch-up on resume, or drain on pause).
- **Errors across RPC:** a throw arrives with its class and own properties
  (`code`), but across Workers the callee logs it as "code had hung". Keep
  expected failures as return values (ADR 0004).

## Custom mail domains (2026-12-15, #191)

An organization with a custom mail domain (ADR 0013) reads it through
`listMailDomains`: the domain, whether intake is enabled, and each approved
recipient's state (`available`, `in_use`, `tombstoned`) and inbox. `listInboxes`
filters by `domain`. Both are reads; registration stays with operators.
Research: [mail-domain-listing.md](../research/mail-domain-listing.md).

## Start from

- Service bindings (RPC): https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/
- Workflows: https://developers.cloudflare.com/workflows/
- Banquinha repo (`Quick-Release/banquinha`): `apps/dashboard/wrangler.jsonc`
  service bindings to named entrypoints
