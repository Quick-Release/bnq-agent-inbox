# 05 — Authentication and authorization

**Status:** decided in [ADR 0006](../adr/0006-agent-identity-and-credentials.md)
(agents) and [ADR 0004](../adr/0004-banquinha-service-binding.md) (Banquinha);
details not researched.

## What it must do

- **Banquinha:** service binding; identity from `ctx.props`; ownership checked
  on every method.
- **Agents:** an agent principal with (inbox, scope) grants; scopes separate
  read from act. Opaque tokens with a key-id prefix, SHA-256 hashed, mandatory
  expiry, rotation with overlap. The principal comes from the token, never
  from the request.

## Open questions

- Token format details (prefix, length, encoding) and maximum lifetime.
- Rate limits per credential: Workers Rate Limiting binding limits and keys.
- Auth middleware in Effect `HttpApi` (security definitions) shared with MCP.
- How Banquinha configures `ctx.props` on its binding.

## Start from

- Service bindings (RPC): https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/
- Context (`ctx.props`): https://developers.cloudflare.com/workers/runtime-apis/context/
- Web Crypto: https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- Rate Limiting binding: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
