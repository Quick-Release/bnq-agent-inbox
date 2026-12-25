# 0004 — Banquinha provisions inboxes through a service binding (RPC)

**Status:** accepted (2026-12-01). Revised the same day after review (caller
identity via `ctx.props`, ownership checks, trust boundary). Amended in the
Provisioning and identity grilling (2026-12-03): the organization is a call
argument; closed method list; shared contract file. Confirmed by
[spike 0002](../spikes/0002-walking-skeleton.md): a Wrangler Worker bound to
the Alchemy Worker's entrypoint by script name, and `props` arrived as
configured.

## Context

Banquinha, the portal where inboxes are created, runs entirely on Cloudflare
Workers in the same account as this service. Its Workers already call each
other through service bindings to named RPC entrypoints (for example
`apps/dashboard/wrangler.jsonc` binds `FISCAL_WORKER` to
`FiscalDashboardEntrypoint`). The alternative considered was a public
`/provision/*` route behind Cloudflare Access with a service token.

## Decision

- This Worker exports a named `WorkerEntrypoint` (working name
  `ProvisioningEntrypoint`) with typed RPC methods: create, update, pause,
  resume and delete an inbox; create agent principals; issue, rotate and revoke
  credentials and grants; read inbox status.
- Banquinha calls it through a **service binding**. There is **no public
  provisioning route**, no Access application and no service token.
- **The calling Worker comes from `ctx.props`; the organization and the
  acting user come from a context argument** (decided in the Provisioning and
  identity grilling, 2026-12-03). Props on a binding to another Worker are
  fixed in the caller's configuration, and Banquinha's dashboard serves every
  organization, so props can only name the caller Worker
  (`{ caller: "banquinha-dashboard" }`); a caller missing from our list is
  refused. The first argument of every method is a versioned context
  (`schemaVersion`, `organizationId`, `actorUserId`, `actorRole`,
  `impersonating`, `requestId`, optional trace and correlation ids), validated
  strictly (exact keys, safe-id patterns), as Banquinha's own tickets Worker
  takes `CustomerRpcContext`. This replaces the 2026-12-02 amendment ("the
  acting client is never a call argument").
  Considered: one binding per organization (props are static, so every new
  organization would need a dashboard redeploy); a capability object per
  organization (`forOrganization(ctx)` returning an `RpcTarget`: the same
  trust, plus stub lifetimes, and unlike Banquinha's other Workers); a signed
  assertion per call (the dashboard would hold the key, so it proves nothing).
- **Every method checks ownership**: the inbox (or principal) must belong to
  the organization the call acts for, and "not yours" looks the same as
  "missing". Every input is validated with Effect Schema.
- **The method list is closed.** Helpers on the entrypoint are JavaScript
  `#private` (TypeScript `private` methods are callable over RPC; spike 0005
  reached an `InboxDO` stub that way), and a test pins the public method list.
- **Expected failures are return values** (`{ ok: false, error }`), not thrown
  errors: an error thrown across RPC was logged by the runtime as a hung
  request in spike 0002. Spike 0005 (2026-12-03) confirmed it at
  compatibility date 2026-11-25: the caller receives the error with its class
  and own properties (`code`), but the callee Worker logs each throw as an
  exception saying the code "had hung".
- The public `fetch` handler serves only the agent API and MCP.

## Provisioning and identity grilling (2026-12-03)

- **Roles are enforced, not only recorded.** Reads (inboxes, status, sender
  policy, quarantine metadata, principals, credentials, grants) are open to
  any role in the organization, impersonating or not. Every write, credentials
  and grants included, needs `owner` or `admin` and is refused while
  `impersonating`, as Banquinha's tickets Worker does.
- **Closed error codes:** `not_found`, `invalid_input` (a malformed context
  too), `address_unavailable` (with `invalid`, `reserved` or `taken`),
  `limit_reached`, `invalid_state`, `forbidden` (role or impersonation),
  `unavailable`. A caller Worker missing from our list is a configuration bug,
  so it throws.
- **Retries:** the context's `requestId` makes `createInbox` and
  `createPrincipal` idempotent per organization: a retry gets what the first
  call created. Issuing and rotating credentials are not: the token exists
  only in the first reply and we keep only its hash, so a retry issues another
  credential. Banquinha shows a token once, never stores it, and revokes
  orphans.
- **Per-organization limits** (config): inboxes not deleted, inbox creates per
  day (so tombstones cannot be burned in bulk, ADR 0005) and agent principals;
  over a limit is `limit_reached`.
- **Control-plane audit in D1:** every call writes one row, refusals and
  validation failures included: time, organization, acting user, role,
  impersonation, the caller from props, request and trace ids, method,
  target, outcome code and per-method details (lengths, never the purpose
  text; key ids, never a token or its hash). Sender-policy changes stay in the
  inbox DO (ADR 0007). Retention and export belong to feature 13.
- **What listings show:** deleted inboxes are left out of `listInboxes` unless
  asked for; `getInbox` still returns a deleted inbox with its status and
  deletion time; `getInboxStatus` on it is `invalid_state`. The purpose is
  required, 1 to 500 characters after NFC and control-character clean-up, and
  can be updated.

## Trust boundary

- Not reachable from the internet: only Workers in the same account that
  declare the binding can call the entrypoint.
- **Anyone who can deploy a Worker in the account can declare the binding.**
  Account deploy rights are therefore the real perimeter: keep them limited,
  and treat the entrypoint as trusted only as far as the account is.

- **The trust boundary for the organization:** we believe the caller Worker
  about which organization and which user a call is for. Nothing on our side
  can check it, so a tenant-resolution bug in Banquinha's dashboard would
  cross tenants here too. We enforce the context's shape, that everything a
  call touches belongs to that organization (and that a grant joins a
  principal and an inbox of the same one), and we record every call,
  including refusals, in the control-plane audit; the audit is how such a bug
  would be found.

## Why

- No public attack surface, no token to issue, store, rotate or leak.
- Calls stay inside Cloudflare, and RPC gives typed methods Banquinha can share.
- It matches how Banquinha already talks to its own Workers.

## Consequences

- Both Workers must stay in the same Cloudflare account.
- The entrypoint's method signatures are a contract: change them compatibly.
- Banquinha's Workers use Wrangler and this one uses Alchemy; the binding is
  declared on Banquinha's side by script name and entrypoint.
- **Shared types** (grilling, 2026-12-03): one dependency-free contract file
  in this repo (context, request and result types, the method table; no Effect
  imports). Banquinha copies it into its `@banquinha/contracts` package with a
  script, and both sides check its hash. Our Effect Schemas are tested against
  it. Considered: a published package (a registry token in Banquinha's CI for
  one file), and Banquinha writing the types itself (drifts silently).
- Changes stay compatible: add methods or optional fields, or add a new
  `schemaVersion` and accept both, because the two Workers deploy separately.

## Operations grilling (2026-12-08)

The closed method list grows (ADRs 0010, 0011):

- **Read methods, any role:** `listInboxActivity` (the act audit, newest
  first, paged, optional principal and outcome filters), `getInboxUsage` (read
  counts and applied acts by day and principal, at most 31 days) and
  `listControlAudit` (the organization's own rows; rows without an
  organization stay operator-only).
- **Owner or admin, refused while impersonating, unlike other reads:**
  `findMessages` (metadata only, by sender) and `eraseMessages` (by message ids
  or sender), because they serve data-subject requests and erase mail.
- `createInbox` and `updateInbox` take an optional `retentionDays`;
  `getInbox` returns the retention period and `purgedAt`; `getInboxStatus`
  returns the storage quota next to usage, and the retention period.

## Operations review (2026-12-08)

- **A purged inbox keeps `purpose: string`.** The purge empties the purpose,
  and `getInbox` returns `""` with `purgedAt` set; `purgedAt`, not the
  purpose, is the signal that the purge finished. `string | null` was
  considered and refused: allowing `null` in an existing output field is not
  one of the compatible changes above, and D1 stores `''` anyway (the
  `inboxes` NOT NULL cannot be relaxed without a table rebuild).
- **The method table's access class gains `restricted_read`** (`findMessages`:
  a read, gated like a write). The table is compile-time data in the shared
  file, never sent over the binding, so no deploy order can break it; a
  Banquinha copy with an exhaustive match on `"read" | "write"` will fail to
  compile on the next copy, which is where it should fail. Banquinha does not
  read the table yet.
- The new required output fields (`InboxViewV1.retentionDays`,
  `InboxStatusV1.storageQuotaBytes` and `retentionDays`) are not optional, so
  they are compatible only while this Worker deploys before any Banquinha
  build that reads them. Open: keep that ordering, or mark them optional.

## Agent deletion (2026-12-19)

The closed method list grows with ADR 0018 (agent deletion):

- **`restoreMessages`** (by message ids, 1 to 500) undoes agent deletions
  that are not yet erased. It is a `write`: owner or admin, refused while
  impersonating, like `eraseMessages`, and audited with the acting user.
- `findMessages` gains the kind `pending_deletion` with who deleted the
  message and when; `GRANT_SCOPES` gains `delete`; the act outcomes gain
  `invalid_state` and the inbox activity the operation `delete_message`.
- The scheduled run writes a control-audit row of its own for the erasure
  that follows an agent deletion (`caller` `scheduled`, method
  `eraseAgentDeletions`, no acting user), as it already does for
  `abandonCreate`. `eraseAgentDeletions` is not a method of the entrypoint.
- All are additions, compatible under the rule above; the contract file's
  hash moves, so the change carries the `contract-change` label.

## Attended inboxes (2026-12-25)

The method list grows with ADR 0019: `listAttendedInboxes`,
`listAttendedMessages`, `getAttendedMessage` and `openAttendedFile`
(`restricted_read`), `answerAttendedMessage`, `closeAttendedMessage` and
`recordPrivacyRequest` (`write`). They are the only methods that return mail
content, and only for attended inboxes. `openAttendedFile` returns a stream.
`setGrant` answers `invalid_state` for an attended inbox. All are additions;
the hash moves, so the change carries the `contract-change` label.
