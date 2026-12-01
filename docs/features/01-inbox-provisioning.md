# 01 — Inbox provisioning and lifecycle

**Status:** not researched. Transport decided in
[ADR 0004](../adr/0004-banquinha-service-binding.md).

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

## Open questions

- Full reserved address list: mail-standard roles, Banquinha brand and role
  names, client-site subdomain names (ADR 0001). How it stays in sync as new
  client sites are added.
- Address syntax rules (allowed characters, length, normalisation).
- One address per inbox, or aliases?
- Rename an address, or only create new and delete old?
- How are the RPC method types shared with Banquinha?

## Start from

- Service bindings (RPC): https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/
- Workflows: https://developers.cloudflare.com/workflows/
- Banquinha repo (`Quick-Release/banquinha`): `apps/dashboard/wrangler.jsonc`
  service bindings to named entrypoints
