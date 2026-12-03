# 0004 — Banquinha provisions inboxes through a service binding (RPC)

**Status:** accepted (2026-12-01). Revised the same day after review (caller
identity via `ctx.props`, ownership checks, trust boundary). Confirmed by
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
- **Caller identity comes from `ctx.props`**, which the platform sets from the
  binding configuration and the caller cannot forge
  ([context](https://developers.cloudflare.com/workers/runtime-apis/context/)).
  Per-call arguments name the acting Banquinha user for the audit log, but
  are not trusted for authorization. (Amended 2026-12-02, #8: the acting
  client is never a call argument; it is the client in `ctx.props`.)
  **Open (step 5, 2026-12-03):** props are fixed per binding, and Banquinha's
  dashboard serves every organization, so props cannot name the organization
  in production. The
  [research note](../research/identity-and-provisioning-contract.md) proposes
  a validated context argument, as Banquinha's own RPC does; decided in the
  Provisioning and identity grilling.
- **Every method checks ownership**: the inbox (or principal) must belong to
  the Banquinha client the call acts for, and "not yours" looks the same as
  "missing". Every input is validated with Effect Schema.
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

## Why

- No public attack surface, no token to issue, store, rotate or leak.
- Calls stay inside Cloudflare, and RPC gives typed methods Banquinha can share.
- It matches how Banquinha already talks to its own Workers.

## Consequences

- Both Workers must stay in the same Cloudflare account.
- The entrypoint's method signatures are a contract: change them compatibly.
- Banquinha's Workers use Wrangler and this one uses Alchemy; the binding is
  declared on Banquinha's side by script name and entrypoint.
- Shared types for the RPC contract: decided when 01 is designed.
