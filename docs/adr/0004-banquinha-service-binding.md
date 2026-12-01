# 0004 — Banquinha provisions inboxes through a service binding (RPC)

**Status:** accepted (2026-12-01)

## Context

Banquinha, the portal where inboxes are created, runs entirely on Cloudflare
Workers in the same account as this service. Banquinha's Workers already call
each other through service bindings to named RPC entrypoints (for example
`apps/dashboard/wrangler.jsonc` binds `FISCAL_WORKER` to
`FiscalDashboardEntrypoint`). The alternative considered was a public
`/provision/*` HTTP route behind Cloudflare Access with a service token.

## Decision

- This Worker exports a named `WorkerEntrypoint` (working name
  `ProvisioningEntrypoint`) with typed RPC methods: create, update, pause,
  resume and delete an inbox; issue, rotate and revoke agent credentials; read
  inbox status.
- Banquinha calls it through a **service binding**. There is **no public
  provisioning route** and no Access application or service token for it.
- Each call passes the acting Banquinha client and user for the audit log.
  Holding the binding is the authorization; the entrypoint still validates
  every input.
- The public `fetch` handler serves only the agent API and MCP.

## Why

- Service bindings are not reachable from the internet, so the provisioning
  surface has no attack path from outside the account.
- No token to issue, store, rotate or leak, and no Access policy to keep in
  sync.
- Calls stay inside Cloudflare (no extra network hop), and RPC gives typed
  methods that Banquinha can share types for.
- It matches how Banquinha already talks to its own Workers.

## Consequences

- Both Workers must stay in the same Cloudflare account.
- Banquinha must deploy after this Worker's entrypoint exists, and the
  entrypoint's method signatures are a contract: change them compatibly.
- Banquinha's Workers use Wrangler and this one uses Alchemy; the binding is
  declared on Banquinha's side by script name and entrypoint.
- Shared types for the RPC contract: package them, or generate them; to be
  decided when 01 is designed.
