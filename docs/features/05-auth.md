# 05 — Authentication and authorization

**Status:** not researched

## What it must do

Two kinds of caller, no humans:

- **Banquinha** calls the provisioning API (01) with a service credential.
- **Agents** call the read/action API (06, 07) with a credential scoped to one
  or more inboxes, and maybe to permissions (read only; read and act; send).

Credentials are shown once, stored hashed, can be rotated and revoked, and can
expire.

## Open questions

- Bearer tokens (random, hashed in D1) vs signed JWTs vs Cloudflare Access
  service tokens. Which does Banquinha already use?
- Hashing on Workers: SHA-256 of a high-entropy token vs a slow KDF. What
  does Web Crypto offer?
- One token per inbox, or per agent with many inboxes?
- Rate limits per token (Workers Rate Limiting binding?).
- Hono middleware for auth: `bearerAuth` or custom.

## Start from

- Cloudflare Access service tokens: https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/
- Web Crypto on Workers: https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- Rate Limiting binding: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
- Hono bearer auth: https://hono.dev/docs/middleware/builtin/bearer-auth
