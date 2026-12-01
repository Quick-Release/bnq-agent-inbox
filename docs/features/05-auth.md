# 05 — Authentication and authorization

**Status:** not researched

## What it must do

Two kinds of caller, no humans:

- **Banquinha** calls the provisioning RPC entrypoint (01) through a service
  binding; holding the binding is the authorization (ADR 0004).
- **Agents** call the read/action API (06, 07) with a credential scoped to one
  or more inboxes, and maybe to permissions (read only; read and act; send).

Credentials are shown once, stored hashed, can be rotated and revoked, and can
expire.

## Open questions

- Agent tokens: random bearer tokens hashed in D1, or signed JWTs?
- Hashing on Workers: SHA-256 of a high-entropy token vs a slow KDF. What
  does Web Crypto offer?
- One token per inbox, or per agent with many inboxes?
- Rate limits per token (Workers Rate Limiting binding?).
- Hono middleware for auth: `bearerAuth` or custom.

## Start from

- Service bindings (RPC): https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/
- Web Crypto on Workers: https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- Rate Limiting binding: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
- Hono bearer auth: https://hono.dev/docs/middleware/builtin/bearer-auth
