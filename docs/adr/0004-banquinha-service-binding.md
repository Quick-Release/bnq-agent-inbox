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
