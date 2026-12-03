# 05 — Authentication and authorization

**Status:** decided in [ADR 0006](../adr/0006-agent-identity-and-credentials.md)
(agents) and [ADR 0004](../adr/0004-banquinha-service-binding.md) (Banquinha);
details researched in the
[research note](../research/identity-and-provisioning-contract.md) (step 5, 2026-12-03) and [spike 0005](../spikes/0005-identity-and-inbox-lifecycle.md) (done the same day); decisions go to the
Provisioning and identity grilling.
Grilled 2026-12-03 (Provisioning and identity unit): decisions in ADRs 0004 and 0006; spec [#19](https://github.com/Quick-Release/bnq-agent-inbox/issues/19), tickets #20–#29 (MCP and the message endpoints are in the Agent API unit).

## What it must do

- **Banquinha:** service binding; identity from `ctx.props`; ownership checked
  on every method.
- **Agents:** an agent principal with (inbox, scope) grants; scopes separate
  read from act. Opaque tokens with a key-id prefix, SHA-256 hashed, mandatory
  expiry, rotation with overlap. The principal comes from the token, never
  from the request.

## Findings (step 5 reading)

- **`ctx.props` cannot carry the Banquinha organization.** Props on a binding
  to another Worker are fixed in the binding's configuration; only a Worker's
  own `ctx.exports` and Worker Loader set them per call. Banquinha's dashboard
  serves every organization, so the organization has to come in a validated,
  versioned context argument, which is how Banquinha's tickets Worker already
  works (`CustomerRpcContext`). This contradicts ADR 0004's amendment
  ("the acting client is never a call argument"): decision for the grilling.
- **The entrypoint exposes more than intended:** TypeScript `private` methods
  are callable over RPC (only `#private` is hidden); `ownedInbox()` returns an
  `InboxDO` stub; `whoAmI()` is spike-only (spike 0005, question 1).
- **Token format (proposal):** `bnqai_<12-char key id>_<43-char secret><6-char
  CRC32>`, base62, 68 characters. Plain SHA-256 is enough for a 256-bit
  secret (NIST SP 800-63B-4); compare with `crypto.subtle.timingSafeEqual`.
  Look the credential up in D1 on every request; KV, Cache API and read
  replicas would all delay revocation (latency: spike 0005, question 6).
- **Rate limits:** the binding is approximate, per location, 10 s or 60 s
  windows. Proposal: key on the principal (so a rotation overlap does not
  double the budget), separate read and act namespaces plus a failed-auth
  limit by IP; `429` with `Retry-After`; exact daily act budgets in the inbox
  DO.
- **One `authenticate(token) → Principal`** behind both front doors: Effect
  4.1.7 `HttpApiMiddleware` with `HttpApiSecurity.bearer` provides the
  principal to handlers; `createMcpHandler` checks no token itself and takes
  `authInfo` from `requireBearerAuth({ verifier })`. The MCP specification
  makes authorization optional, so plain bearer tokens are allowed (local
  check: spike 0005, questions 2–3).

## Decisions for the grilling (recommendations in the research note)

- How Banquinha's identity reaches us (recommend: props name the caller
  Worker; a context argument carries organization and acting user; amend
  ADR 0004).
- Whether we also require `owner`/`admin` for writes and refuse impersonated
  writes (recommend: yes).
- Token lifetime: default 90 days, maximum 365, rotation overlap 24 h default
  and 7 days at most, at most 2 live credentials per principal.
- GitHub secret scanning partner programme (recommend: later).
- Rate-limit key (principal or credential, ADR 0006 says credential) and
  budgets.
- OAuth for MCP (recommend: plain bearer in v1; whether claude.ai custom
  connectors need OAuth is unconfirmed).

## Spike 0005 answers

- **The RPC exposure is real:** over the binding, `ownedInbox()` hands the
  caller a usable `InboxDO` stub, and calling `changeAllowlist` on it skipped
  the acting-user check and the quota publish. Fixed separately (`#private`
  helpers, a closed method list).
- **D1 lookup per request:** 42 ms p50, 46 ms p95 from Lisbon/Madrid to the EU
  primary; the SQL is 0.13 ms. Read replicas served nothing from the primary's
  side here. Whether to add an in-isolate cache (its TTL is the revocation
  delay) joins the token decisions.
- **Rate limits:** five bindings on one Worker deploy and count separately;
  each is approximate (7 passed a limit of 5).
- **Shared auth works:** the same `authenticate()` behind Effect's bearer
  middleware and behind `createMcpHandler` + `requireBearerAuth`. Effect's
  `401` has no `WWW-Authenticate`; a wrapper around the web handler adds it.
  MCP's `AuthInfo.expiresAt` is in seconds and required.
- The probe code in `spikes/identity/` (`auth.ts`, `http-api.ts`, `mcp.ts`) is
  the starting shape for the unit.

## Start from

- Service bindings (RPC): https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/
- Context (`ctx.props`): https://developers.cloudflare.com/workers/runtime-apis/context/
- Web Crypto: https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- Rate Limiting binding: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
