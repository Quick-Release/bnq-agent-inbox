# bnq-agent-inbox

Email inboxes for AI agents at `<name>@bnq.pt`, running on Cloudflare Workers,
D1, Durable Objects, R2 and Queues.

An inbox receives email. Agents read it and act on it. There is no human inbox UI here; attended inboxes are read in Banquinha.
Each agent principal has credentials granted on
specific inboxes. Inboxes are to be created and managed from the Banquinha
portal (`Quick-Release/banquinha`) through a service binding; Banquinha's
integration is still pending ([handover](docs/handover/banquinha-integration.md)).

## Connect ChatGPT and Dot

Start with [Add custom MCP server](docs/clients/chatgpt.md) on ChatGPT web.
The guide covers setup, a read-only access check and a sample Dot alert
for product announcements. No ZIP or GitHub account is required.

**Single-owner pilot.** A second approval disconnects the first owner.
See the [operator checklist](docs/runbooks/private-dot.md) and
[requirements for more clients](docs/adr/0015-chatgpt-custom-mcp.md).

## Shape

Decisions are in [`docs/adr/`](docs/adr/). All are accepted; the positions
ADR 0010 marks still need a lawyer's or DPO's confirmation.

- **Ingress** ([ADR 0001](docs/adr/0001-catch-all-on-bnq-pt-apex.md)): one
  Email Routing catch-all on the `bnq.pt` apex sends all mail to the Worker,
  which routes by envelope recipient to the inbox and rejects unknown, paused
  or deleted addresses with one generic reason. `postmaster@` and `abuse@` are
  reserved, along with brand and role names. DMARC is rolled out from
  `p=none` to `p=reject`. `bnq.pt` is a helper domain for `banquinha.pt` and
  never has human mailboxes.
- **Ingestion** ([ADR 0005](docs/adr/0005-ingestion-idempotency-and-limits.md)):
  the `email()` handler gates (address status, size, rate, quota), writes
  raw MIME to R2, enqueues and returns. A one-at-a-time Queue consumer
  parses, applies the sender policy (quarantine, never a bounce) and stores.
  Duplicates are flagged, never dropped. A reconciliation sweep and DLQ alerts
  catch lost mail. Deleted addresses are tombstoned.
- **Storage** ([ADR 0002](docs/adr/0002-storage-split-d1-do-r2.md)): D1 for
  the control plane, one SQLite Durable Object per inbox for messages, search
  (FTS5), decisions and activity audit, R2 for bytes. Stored in the EU;
  processing is not region-restricted.
- **Agents** ([ADR 0006](docs/adr/0006-agent-identity-and-credentials.md),
  [ADR 0007](docs/adr/0007-sender-policy-and-untrusted-content.md)): agent
  principals with (inbox, scope) grants and expiring opaque tokens. Sender
  allowlist starts empty. Delivery requires a DMARC pass or exact DKIM/SPF
  alignment when the author domain has no DMARC record; `bnq.pt` and its
  subdomains are always quarantined. In `any_authenticated` mode the
  allowlist check is skipped. Attacker-controlled fields are marked untrusted.
  Access through an Effect `HttpApi` (with OpenAPI) and an MCP server
  (`createMcpHandler`): inbox discovery, message reads and search,
  attachments, a new-mail feed, actions and decisions. `GET /v1/inboxes`, with
  `Authorization: Bearer <token>`, lists the inboxes the principal's grants
  reach (address, purpose, status, scopes), deleted ones left out. A missing,
  malformed, unknown, expired or revoked token gets the same `401` with a
  `WWW-Authenticate: Bearer` challenge; nothing is cached, so a revocation
  applies on the next request. Too many failed authentications from one IP,
  or a principal over its read budget, get `429` with `Retry-After`.
- **Provisioning** ([ADR 0004](docs/adr/0004-banquinha-service-binding.md)):
  an RPC entrypoint reached only through Banquinha's service binding. Props
  name only the calling Worker (`{ caller: "banquinha-dashboard" }`; any
  other caller throws). Every method takes a versioned context first
  (organization, acting user and role, impersonation, request id), then one
  versioned input object; the types live in the dependency-free contract
  [`src/contract/provisioning.ts`](src/contract/provisioning.ts). Every
  inbox is checked against the context's organization, and another
  organization's inbox answers `not_found`. Reads are open to every role
  except `findMessages`; writes and `findMessages` need `owner` or `admin` and
  are refused while impersonating.
  Failures are values with a closed set of codes. `createInbox` (a purpose
  of 1–500 characters after clean-up and an optional policy mode; idempotent
  per `requestId`, so a retry also finishes an inbox whose Durable Object
  could not be set up; at most 50 inboxes not deleted and 20 creates in 24
  hours per organization), `getInbox` (deleted inboxes too), `listInboxes`
  (oldest first, paged, deleted ones only with `includeDeleted`, and only one
  domain's inboxes with `domain`: the shared domain or the custom one),
  `listMailDomains` (read-only: the organization's custom mail domain, whether
  it is enabled, and each approved recipient as `available`, `in_use` or
  `tombstoned`, with its inbox id; never the zone id; [ADR 0013](docs/adr/0013-operator-verified-custom-mail-domains.md)),
  `updateInbox` (the purpose and an optional `retentionDays`; the audit keeps the purpose's lengths, never the text),
  `isAddressAvailable` (invalid, reserved or taken; the same checks as
  `createInbox`: 3–40 characters, reserved names compared on a skeleton, and
  a host check against the zone's DNS records that fails closed), `getSenderPolicy`, `setPolicyMode`, `addAllowlistEntries`,
  `removeAllowlistEntries` and `listQuarantine` (quarantine metadata newest
  first, `limit` 1–100, default 50, with a `nextCursor`). Adding allowlist
  entries or switching to `any_authenticated` releases matching mail
  quarantined for `not_allowlisted`. `pauseInbox` stops intake only (new
  mail is refused; agents keep reading and acting) and `resumeInbox` lets
  mail in again; the next scheduled sweep then stores any mail held while
  paused, however long the pause ([ADR 0005](docs/adr/0005-ingestion-idempotency-and-limits.md)).
  Quarantine expiry and the quota refresh run for paused inboxes too.
  `deleteInbox` refuses new mail, removes the inbox's grants and tombstones
  its address for good in one D1 batch, then starts the deletion Workflow
  (one instance per inbox), which deletes the R2 mail, asks the inbox's
  Durable Object to delete its storage (proven on `skeleton` by the live
  deletion check, #70) and deletes the reconciliation records, then, in the one D1 batch that sets
  `purged_at`, deletes the inbox's dead letters, clears its purpose and writes
  an `inbox` erasure-ledger entry; it sweeps R2 once more a day later.
  `getInbox` returns `purgedAt` once the purge finished (and `purpose: ""`).
  The scheduled run logs `inbox.deletion-overdue` at error level, on every
  run, for a deleted inbox still unpurged 6 hours after its delete (config,
  [ADR 0010](docs/adr/0010-data-protection-retention-and-erasure.md)).
  Principals and credentials are kept. Repeating the call writes
  nothing, returns the first `deletedAt` and starts no second run; if the
  Workflow cannot be started, the call is still `ok` and the scheduled run
  starts it. A deleted inbox stays visible to `getInbox` and `listInboxes`
  (with `includeDeleted`); status, policy, quarantine, pause, resume, update
  and `setGrant` calls on it answer `invalid_state`.
  Agent principals ([ADR 0006](docs/adr/0006-agent-identity-and-credentials.md)):
  `createPrincipal` (idempotent per `requestId`, at most 50 not deleted and 20
  creates in 24 hours per organization, deleted ones included), `listPrincipals`
  (deleted ones only with `includeDeleted`), `deletePrincipal` (marks it deleted,
  revokes its credentials and removes its grants in one batch). Credentials are `bnqai_` tokens
  stored only as SHA-256: `issueCredential` (90 days by default, 365 at most)
  and `rotateCredential` (the old one keeps working for the overlap, 24 hours
  by default, 7 days at most) are the only replies with a token;
  `revokeCredential`, and `listCredentials` with key ids, never a hash, revoked
  and expired ones included. A
  principal has at most two live credentials. Grants join a principal and an
  active or paused inbox of the same organization: `setGrant` (`read`, or
  `read` and `act`, or both with `delete`, ADR 0018; it replaces any earlier
  scopes), `removeGrant` and
  `listGrants` by principal or by inbox. The three listings page like
  `listInboxes` (oldest first, `limit` 1–100, default 50, with a `nextCursor`;
  a grant's cursor is its creation time and its principal and inbox ids). The numbers are config in
  [`identity-limits.ts`](identity-limits.ts). Every call, refusals included, writes
  one `control_audit` row in D1, with key ids and expiries, never a token or hash,
  and a grant's old and new scopes.
- **Attended inboxes** ([ADR 0019](docs/adr/0019-attended-inboxes.md)): an
  inbox an operator opens to people. Owners and admins of its organization read
  and answer it in Banquinha; nothing waiting for a person is deleted, no agent
  has access, and proof of privacy requests is kept in a locked bucket. On the
  Provider's own addresses an operator can switch on an **assistant** that sorts
  mail and drafts answers with Workers AI; a person sends every one
  ([ADR 0020](docs/adr/0020-assistant-for-attended-inboxes.md)).
- **Secrets** ([ADR 0008](docs/adr/0008-runtime-secrets-in-secrets-store.md)):
  runtime secrets live in Cloudflare Secrets Store (copied from Sigillo) and
  are bound by reference; secret values never enter Alchemy.
- **Deferred** (documented, with reminder issues labelled `deferred`):
  outbound mail, webhooks, claims and leases, operator path. See
  [`docs/features/`](docs/features/README.md#deferred-not-in-v1).

## Language evaluation

| Option | Email Workers support | D1 / R2 / Queues bindings | MIME parsing | Fit |
| --- | --- | --- | --- | --- |
| **TypeScript** | First-class `email()` handler, `ForwardableEmailMessage`, reply/forward | First-class, typed | `postal-mime` (made for Workers) | **Recommended** |
| Rust (`workers-rs`) | Supported, but less mature and lags the JS runtime | Supported, fewer examples | `mail-parser` crate (excellent) | Only if parsing CPU becomes a bottleneck |
| Python Workers | Pyodide runtime; email handler and package support lag behind | Through the JS FFI | stdlib `email` | Slower cold starts; not worth it |
| Go (TinyGo/WASM) | Not native; needs JS shims | Through shims | Limited under TinyGo | Not viable |

**Decision: TypeScript, with Alchemy for infrastructure and Effect for HTTP
(`HttpApi`), services, SQL and schemas**
([ADR 0003](docs/adr/0003-alchemy-and-effect.md)). Reasons for TypeScript:

1. Email Workers, D1, R2, Queues and the `agents` / MCP SDK are all designed
   JS-first, and new features ship there first.
2. `postal-mime` parses MIME inside the Worker CPU budget, and if it doesn't,
   the parsing step can move behind a Queue.
3. Banquinha and the other services are TypeScript, so the provisioning
   contract types can be shared.
4. Agents get the most dependable tooling and examples for TypeScript Workers.

## Platform

- Cloudflare **Workers Paid** plan; the `bnq.pt` zone is on the **Pro** plan.

## Features

The main features, each with its open research questions, and the deferred
list are in [`docs/features/`](docs/features/README.md). Research status, the
research order and what is next are in the
[research index](docs/research/README.md).

## Agent skills

Agent skills are installed globally in `~/.agents/skills/`. Edit and update
skills there; user-level harness links share the files across projects.

Repository-specific settings remain in `docs/agents/`.

## License

[MIT](LICENSE), copyright 2026 never gonna Tipme up, doing business as GETQUICK.
