# Research: identity and the provisioning contract (step 5, features 05 and 01)

- **Question:** the reading-only part of research step 5. It covers how Banquinha's identity reaches this Worker over the service binding, the agent token format and lifetime, rate limits per credential, one auth function shared by the Effect `HttpApi` and MCP, the inbox lifecycle (create, update, pause, resume, delete), address syntax and reserved names, the full provisioning RPC surface, and what the control-plane audit log must record. The model is already decided in [ADR 0004](../adr/0004-banquinha-service-binding.md) and [ADR 0006](../adr/0006-agent-identity-and-credentials.md); this note researches the details and the gaps.
- **Date researched:** 2026-12-03
- **Method:** I read primary sources only. Nothing was run on Cloudflare and no code was changed.
  - Cloudflare docs: the pages on developers.cloudflare.com. I read their source in `cloudflare/cloudflare-docs` at [`b4af50e`](https://github.com/cloudflare/cloudflare-docs/tree/b4af50e3c66fc92168b69725f4439b4278ed1e8b) (2026-12-02).
  - workerd at [`d37a9a3`](https://github.com/cloudflare/workerd/tree/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a) (2026-12-01).
  - `@cloudflare/workers-types` 5.20261201.1, `effect` 4.1.7 and `@alchemy.run/cloudflare` 2.0.0-beta.87, all from this repo's `node_modules`.
  - `agents` **0.34.1** (npm `latest` on 2026-12-03) and `@modelcontextprotocol/server` **2.4.0** (the version `agents` 0.34.1 pins), read from their npm tarballs. `@cloudflare/workers-oauth-provider` is at 1.4.0 on npm; I read only its changelog entry.
  - MCP specification **2026-07-28**, source in `modelcontextprotocol/modelcontextprotocol` at [`a9a4523`](https://github.com/modelcontextprotocol/modelcontextprotocol/tree/a9a45238191648195b4ebff61afe88d9dfdc0a8b/docs/specification/2026-07-28/basic/authorization).
  - Banquinha (`Quick-Release/banquinha`) at HEAD `8bc6480` (2026-10-31), read only. Its working tree had local edits; every line cited here is from the commit, not the working tree. Client-site names, account ids and hostnames are kept out of this note.
  - RFCs from rfc-editor.org; NIST SP 800-63B-4; GitHub docs at [`3307f9d`](https://github.com/github/docs/tree/3307f9dad9f9392d39c84fdb612f0c4046bbcc41); GitLab docs at [`0d0943e`](https://gitlab.com/gitlab-org/gitlab/-/tree/0d0943ec567bc668f6e2cb3a61e93fdbf456655e/doc); Stripe's [API keys](https://docs.stripe.com/keys) page and GitHub's [token-format post](https://github.blog/engineering/platform-security/behind-githubs-new-authentication-token-formats/), both unversioned (fetched 2026-12-03); Anthropic's [MCP connector](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector) page (fetched 2026-12-03).
- **Builds on:** [spike 0002](../spikes/0002-walking-skeleton.md) (question 12: `ctx.props` is fixed per binding), [threat-model-mail-security.md](threat-model-mail-security.md) (scopes, A4–A6, rate limiting), [ADR 0005](../adr/0005-ingestion-idempotency-and-limits.md) (deletion sweep, paused inboxes).

> **Spike 0005 (2026-12-03) answered the open items.** Local: item 3 is
> confirmed (the returned `InboxDO` stub works for the caller); the shared
> `authenticate()` works behind both front doors; Effect's `401` needs a
> wrapper for `WWW-Authenticate`. Deployed: D1 lookup 42 ms p50 from Iberia,
> replicas unused (item 5); five Rate Limiting bindings count separately
> (item 6); RPC throws keep `code` but are still logged as hung across Workers;
> the EU deletion Workflow works (item 8); a stray call after `deleteAll()`
> revives the DO unless guarded (item 8); resume loses mail without a
> catch-up (item 9). Still open: latency from other continents; whether
> claude.ai custom connectors need OAuth; the CA/B Forum reserved names
> (item 10). See [spike 0005](../spikes/0005-identity-and-inbox-lifecycle.md).

## Summary: what this implies

1. **`ctx.props` can name the calling Worker, never the Banquinha organization.** Props on a service binding to another Worker are static JSON in the binding's configuration ([workerd.capnp L707-L715](https://github.com/cloudflare/workerd/blob/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a/src/workerd/server/workerd.capnp#L707-L715)). The only per-call props are on **loopback** bindings in `ctx.exports`, which a Worker gets for its *own* exports, "because the caller is the same Worker" ([context, `exports`](https://developers.cloudflare.com/workers/runtime-apis/context/#specifying-ctxprops-when-using-ctxexports)). Worker Loader props apply only to dynamic Workers the caller loads itself. Banquinha's dashboard serves every organization, so the organization must come from a call argument. That is how Banquinha already does it: its tickets Worker takes a `CustomerRpcContext` argument, validates it strictly, and does not read `ctx.props` at all ([rpc.ts L194-L298](#banquinhas-pattern)). **Recommend:** option (a). `ctx.props` names the caller Worker (for example `{ caller: "banquinha-dashboard" }`). A validated, versioned context argument carries the organization and the acting user. **This contradicts ADR 0004's 2026-12-02 amendment** ("the acting client is never a call argument; it is the client in `ctx.props`"), so ADR 0004 must change (decision 1).
2. **The trust boundary is "Banquinha's dashboard tells the truth about the organization".** A bug in the dashboard's tenant resolution would cross tenants here too. Nothing on our side can verify the organization, because nothing else knows it. A signed per-call assertion adds nothing: the key would live in the same dashboard Worker. **Recommend:** strict context validation (exact keys, safe-id patterns, `schemaVersion`), refuse impersonated sessions for writes as Banquinha's tickets Worker does, and audit every call with the organization, the actor and the caller from props.
3. **TypeScript `private` methods on the entrypoint are callable over RPC.** Only JavaScript `#private` members are hidden ([RPC visibility](https://developers.cloudflare.com/workers/runtime-apis/rpc/visibility/#private-properties)). Today `clientId()`, `ownedInbox()` and `changeAllowlist()` in [provisioning.ts L35-L134](../../src/provisioning.ts) are all reachable, and `ownedInbox()` returns an `InboxDO` stub. `whoAmI()` (spike only) is public too. **Recommend:** `#private` methods or module functions, and a closed method list with a test, as Banquinha does in [`rpc-surface.ts`](#banquinhas-pattern). **Unconfirmed:** that a Durable Object stub returned this way is usable by the caller (local test 1).
4. **Token format:** `bnqai_<keyId>_<secret><checksum>`, all base62. A 12-character key id (about 71 bits, public, used for lookup), a 43-character secret (256.0 bits), and a 6-character CRC32 checksum, as GitHub does ([token formats](https://github.blog/engineering/platform-security/behind-githubs-new-authentication-token-formats/)). Total 68 characters. Store `SHA-256(token)` without a pepper: NIST requires a password-hashing scheme only for look-up secrets below 112 bits ([SP 800-63B-4, look-up secret verifiers](https://pages.nist.gov/800-63-4/sp800-63b.html#lookupver)). Compare with `crypto.subtle.timingSafeEqual`, which throws on unequal lengths ([crypto.c++ L1512-L1520](https://github.com/cloudflare/workerd/blob/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a/src/workerd/api/crypto/crypto.c%2B%2B#L1512-L1520)). **Recommend:** default lifetime 90 days, maximum 365, rotation overlap default 24 hours and at most 7 days (GitHub caps at 366 days, GitLab at 365, Stripe overlaps for up to 7 days). The numbers are decision 3.
5. **Look the credential up in D1 on every request, with no shared cache.** KV is eventually consistent for 60 s or more and the Cache API purges one data center only ([KV](https://developers.cloudflare.com/kv/concepts/how-kv-works/), [Cache](https://developers.cloudflare.com/workers/runtime-apis/cache/)). Either would delay revocation. D1 read replication stays inside the EU when the database has a jurisdiction ([D1 data location](https://developers.cloudflare.com/d1/configuration/data-location/#read-replica-locations)), but replica lag delays revocation too. **Recommend:** primary reads first; if latency hurts, an in-isolate cache with a TTL of at most 30 s, which is then the revocation delay. **Unconfirmed:** D1 latency from far locations to the EU primary (spike 1).
6. **Rate limits:** the Rate Limiting binding is approximate, per Cloudflare location, and only has 10 s or 60 s windows ([rate limit, Accuracy](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#accuracy)). **Recommend:** key on the **principal**, not the credential, so two overlapping credentials during rotation do not double the budget. Use separate namespaces for read and act, plus one keyed on the client IP for failed authentications. Answer `429` with `Retry-After` set to the window length. Keep exact daily budgets for act operations in the inbox's Durable Object. Namespace ids are account-wide; 4006 is taken.
7. **One `authenticate(token) → Principal` function serves both front doors.** Effect 4.1.7 gives an `HttpApiMiddleware.Service` with `security: { bearer: HttpApiSecurity.bearer }` that receives the token as a `Redacted` and provides a `CurrentPrincipal` service to handlers. `createMcpHandler` performs no token check: it passes whatever `authInfo` its caller gives to `handler.fetch(request, { authInfo })` ([@modelcontextprotocol/server 2.4.0](#mcp)). The SDK's `requireBearerAuth({ verifier })` wraps our function as an `OAuthTokenVerifier`. **Recommend:** plain bearer tokens on MCP in v1. The MCP spec makes authorization **OPTIONAL** and says HTTP implementations **SHOULD** (not MUST) follow its OAuth flow ([authorization, Protocol Requirements](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#protocol-requirements)). The Messages API MCP connector accepts a token as `authorization_token` ([MCP connector, Authentication](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector#authentication)). **Unconfirmed:** whether claude.ai custom connectors accept a static bearer token or need OAuth (decision 6).
8. **Delete with a Workflow, in this order:** mark deleted and tombstone in one D1 batch, remove grants, tell the inbox DO to refuse writes, wait for in-flight consumers, sweep the R2 prefix, `deleteAll()` the DO, then sweep R2 again a day later. Workflows now run in an **EU jurisdiction** ([Workflows data location](https://developers.cloudflare.com/workflows/reference/data-location/)), and Alchemy 2.0.0-beta.87 has `jurisdiction` on `Workflow`. **Watch out:** after `deleteAll()`, any later call to the same DO id silently creates a fresh object, and our constructor runs migrations at once. **Recommend:** a "provisioned" marker the DO checks on every entry, with migrations run only by an explicit `initialise()`.
9. **Resume is not just a status flip.** A paused inbox rejects new mail in `email()`, but mail already in flight when it paused stays in R2 and waits for the sweep. The sweep looks back only **7 days** and only at active inboxes ([reconcile.ts L16, L77](../../src/reconcile.ts)). After a pause longer than a week, that mail is never stored. **Recommend:** `resumeInbox` runs a one-off sweep of the inbox's whole prefix (no lower time bound), or `pauseInbox` drains in-flight mail before it returns.
10. **Address syntax is close to right; tighten reserved names.** Email Routing supports no internationalized local parts ([postmaster, EAI](https://developers.cloudflare.com/email-service/reference/postmaster/#email-address-internationalization-eai)), so ASCII-only is forced and homoglyphs reduce to ASCII look-alikes (`rn`/`m`, `0`/`o`, `1`/`l`). **Recommend:** keep `isValidLocalPart`, lower the maximum from 64 to 40, and check reserved names against a "skeleton" (dots and hyphens removed, look-alikes folded). Reserve the RFC 2142 roles, `postmaster` (RFC 5321 requires it), and **`admin`, `administrator`, `webmaster`, `hostmaster`**: CAs accept these as proof of domain control for TLS certificates ([CA/B Forum BR §3.2.2.4.4](https://cabforum.org/working-groups/server/baseline-requirements/documents/)). An inbox called `admin@bnq.pt` could obtain a certificate for `bnq.pt`.
11. **Share the contract the way Banquinha shares its own:** versioned request and response types with a `schemaVersion` literal, in Banquinha's `@banquinha/contracts` workspace package ([tickets.ts](#banquinhas-pattern)). Banquinha hand-writes the binding's method types; `wrangler types` only gives it an untyped `Service` ([worker-configuration.d.ts L19-L20](#banquinhas-pattern)). **Recommend:** one dependency-free `contract/provisioning.ts` in this repo, copied into Banquinha by a script, with a hash check on both sides (decision 7).
12. **Replace the skeleton `listMessages` and `searchMessages` with `getInboxStatus`.** It returns counts, usage, quota state and last delivery time, but no attacker-written text. ADR 0007 already limits Banquinha to quarantine metadata.

**Unconfirmed, needs a spike on Cloudflare** (see "Open for a spike"): D1 latency per auth (5), the Rate Limiting binding's limits per Worker (6), thrown-error behaviour across RPC at compatibility date 2026-11-25, a Workflow deleting a large prefix, and `deleteAll()` followed by a stray call.

**Unconfirmed, needs a local test only:** a DO stub returned from an entrypoint method (3), the `WWW-Authenticate` header on Effect's `401`, and the MCP handler with `authInfo` from our verifier.

---

## 1. Caller identity over the service binding

### What `ctx.props` can and cannot do (December 2026)

| Mechanism | Who sets props | Per call? | Usable for Banquinha → us? |
| --- | --- | --- | --- |
| Service binding to another Worker | The caller's binding configuration (`wrangler.jsonc` `services[].props`) | No. Fixed per binding and per deploy | Only to name the caller Worker |
| `ctx.exports` loopback binding | The Worker itself: `ctx.exports.Greeter({ props })` | Yes | No. Only for the Worker's own exports |
| Worker Loader `getEntrypoint(name, { props })` | The Worker that loaded a dynamic Worker | Yes | No. Only for code the caller loads |
| Workers OAuth Provider (`ctx.props` from a verified token) | The provider, from a grant | Yes | No. That is for HTTP callers |

Sources:

- "The Workers platform is designed to ensure that `ctx.props` can only be set by someone who has permission to edit and deploy the worker to which it is being delivered" ([context, `props`](https://developers.cloudflare.com/workers/runtime-apis/context/#props)).
- "Loopback Service Bindings in `ctx.exports` have an extra capability that regular Service Bindings do not: the caller can specify the value of `ctx.props`". It is "permitted in this case because the caller is the same Worker" ([context, `ctx.exports` props](https://developers.cloudflare.com/workers/runtime-apis/context/#specifying-ctxprops-when-using-ctxexports)). It needs the `enable_ctx_exports` flag.
- workerd's config has one static `props` value per service designator: `empty` or a JSON text ([workerd.capnp L707-L715](https://github.com/cloudflare/workerd/blob/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a/src/workerd/server/workerd.capnp#L707-L715)).
- The types match: `LoopbackServiceStub` is callable with `{ props }` (`index.d.ts` L3622-L3627); a plain `Fetcher` is not. `WorkerStubEntrypointOptions.props` belongs to Worker Loader (`index.d.ts` L3650-L3663).
- Spike 0002 question 12 saw the same thing: "there is no per-call way to change them".

Nothing new up to December 2026 lets a caller set props per call on a binding to another Worker. The `ctx.exports` and Workflows changelog entries (2025-09-26, 2026-09-27) are about loopback bindings only.

### Banquinha's pattern

Banquinha's Workers call each other with **a context argument on every method**, not with props:

- The tickets Worker defines `CustomerRpcContext` (`schemaVersion: 1`, `userId`, `actorUserId`, `verifiedEmail`, `organizationId`, `memberships[]`, `impersonating`, `requestId`, optional trace ids) and calls it "Server-owned actor context; never accept browser-derived identity fields" (`apps/tickets/src/rpc.ts` L193-L208 at `8bc6480`).
- `isCustomerContext` checks exact keys, safe-id patterns, `actorUserId === userId`, `impersonating === false`, and 1–100 memberships with closed roles (L238-L298). Each method then finds the membership for the organization (`scopeFor`, L753-L800).
- The staff side has its own `AgentRpcContext` with `isAgentContext` (L326-L463).
- Neither entrypoint reads `ctx.props`. Banquinha's code has no `ctx.props` at all.
- The dashboard builds the context per request from the session and the tenant (`apps/dashboard/src/lib/tickets/customer-context.server.ts` L24-L57). It calls the bindings declared in `apps/dashboard/wrangler.jsonc` L47-L70 (`TICKETS_CUSTOMER`, `TICKETS_AGENT`, `FISCAL_WORKER`, `PAYMENTS_WORKER`, each to a named entrypoint, none with props).
- The method names are a closed list (`apps/tickets/src/rpc-surface.ts` L1-L66).
- **Types:** request and response DTOs live in `@banquinha/contracts` (`packages/contracts`, `private`, version 0.1.0, exports `./src/index.ts` directly, `workspace:*` from the dashboard). Every DTO carries a `schemaVersion` literal, and versions coexist (`TicketCreateRequestV1 | TicketCreateRequestV2`, `AttachmentBeginRequestV2` with `schemaVersion: 2`; `packages/contracts/src/tickets.ts` L154-L241). The context type is **copied by hand**: `TicketCustomerRpcContext` in `apps/dashboard/src/lib/worker-env.server.ts` L120-L133 duplicates the tickets Worker's type. So does the binding's method table (L151-L215). `wrangler types` gives only `Service /* entrypoint … */` (`apps/dashboard/worker-configuration.d.ts` L17-L21).

### Options for this repo

**(a) Props name the caller Worker; a validated context argument names the organization and the actor (recommended).**

```ts
// ctx.props, from Banquinha's binding config:
{ caller: "banquinha-dashboard" }

// first argument of every method:
interface ProvisioningContextV1 {
  readonly schemaVersion: 1;
  readonly organizationId: string;  // Banquinha's tenant
  readonly actorUserId: string;     // for the audit log
  readonly actorRole: "owner" | "admin" | "member" | "viewer";
  readonly impersonating: false;    // refuse impersonated writes
  readonly requestId: string;       // idempotency and tracing
  readonly traceId?: string;
  readonly correlationId?: string;
}
```

- It is Banquinha's existing pattern, so the dashboard reuses `customerContext()` almost unchanged.
- Props stay useful. A second Banquinha Worker (for example operations) gets its own binding with `{ caller: "banquinha-operations", methods: [...] }`. That is the "custom binding" use the docs describe: a binding that only grants what its props say ([context, `props`](https://developers.cloudflare.com/workers/runtime-apis/context/#props)).
- The `clientId` in today's `CallerProps` becomes `organizationId` in the argument.

**(b) One binding per tenant.** Not feasible. Props are static per binding, so each new organization would need a new binding and a redeploy of the dashboard. Bindings are also named in code, so the dashboard would need a lookup table of binding names. Rejected.

**(c1) A capability object per organization.** `provisioning.forOrganization(context)` validates once and returns an `RpcTarget` whose methods are scoped to that organization (the object-capability model the RPC docs describe, [visibility, Security Model](https://developers.cloudflare.com/workers/runtime-apis/rpc/visibility/#security-model)). The trust is the same as (a). It saves passing the context on every call, but stubs have lifetimes and disposal rules ([RPC lifecycle](https://developers.cloudflare.com/workers/runtime-apis/rpc/lifecycle/)), and it differs from how Banquinha calls its other Workers. Not worth it for a handful of calls per page.

**(c2) A signed per-call assertion** (an HMAC over the context with a shared key in Secrets Store). It adds nothing. The dashboard holds the key, so whoever controls the dashboard can sign any organization. Rejected.

### The trust boundary under (a)

- **Who can call:** only Workers in the same account that declare the binding. Account deploy rights stay the perimeter (ADR 0004, unchanged).
- **Who we believe:** the Worker named in props. We trust it to have authenticated the user and to have resolved the organization and the membership correctly. We cannot check either.
- **What we enforce ourselves:** context shape; that every inbox, principal, credential and grant touched belongs to `organizationId` ("not yours" looks like "missing", as today); that a grant joins a principal and an inbox of the **same** organization; per-organization limits; refusing `impersonating: true` on writes; the audit record.
- **What a dashboard bug would do:** act on another organization's inboxes. The audit log (section 8) is the detection.

### Housekeeping in the current entrypoint

- TypeScript `private` does not hide a method from RPC. Only `#private` members are hidden, and arrow-function properties are not exposed ([RPC visibility](https://developers.cloudflare.com/workers/runtime-apis/rpc/visibility/#visibility-of-methods-and-properties)). `clientId`, `ownedInbox` and `changeAllowlist` are on the prototype, so callable. `ownedInbox` returns `{ stub, quotaRevision }`, and RPC can pass stubs ([RPC, Structured cloneable types](https://developers.cloudflare.com/workers/runtime-apis/rpc/#structured-cloneable-types-and-more)). Banquinha could then call any `InboxDO` method without the acting-user check. Exposure is only to Banquinha, and ownership is still checked, but it is not the intended surface.
- `whoAmI()` is a spike-only method; remove it.

---

## 2. Agent token format and lifetime

### Proposed format

```
bnqai_<keyId>_<secret><crc>
  bnqai_   6 chars   fixed prefix ("bnq agent inbox"), for secret scanning
  keyId   12 chars   base62, random, public; D1 primary key for lookup (~71 bits)
  _        1 char    separator (not a base62 character)
  secret  43 chars   base62, random: 43 × log2(62) = 256.03 bits
  crc      6 chars   base62 of CRC32 over everything before it, zero-padded
total     68 chars
regex     \bbnqai_[0-9A-Za-z]{12}_[0-9A-Za-z]{49}\b
```

Why each part:

- **Prefix.** GitHub's post: prefixes make tokens identifiable, and "an underscore is not a Base64 character which helps ensure that our tokens cannot be accidentally duplicated by randomly generated strings like SHAs" ([token formats](https://github.blog/engineering/platform-security/behind-githubs-new-authentication-token-formats/)). GitLab uses `glpat-` ([token prefixes](https://gitlab.com/gitlab-org/gitlab/-/blob/0d0943ec567bc668f6e2cb3a61e93fdbf456655e/doc/security/tokens/_index.md#token-prefixes)); Stripe uses `sk_live_` / `rk_live_` ([API keys](https://docs.stripe.com/keys)).
- **Checksum.** GitHub: "a 32 bit checksum in the last 6 digits", CRC32 encoded in base62 with leading zeros; it lets them "eliminate fake tokens without having to hit our database". GitHub's partner programme recommends "a uniquely defined prefix", "high entropy random strings" and "a 32-bit checksum" ([partner program](https://github.com/github/docs/blob/3307f9dad9f9392d39c84fdb612f0c4046bbcc41/content/code-security/tutorials/secret-scanning-partner-program.md#identify-your-secrets-and-create-regular-expressions)). For us it also rejects garbage before any D1 read. CRC32 is not a secret and proves nothing about validity.
- **Base62, not base64url.** No `-` or `_` inside the random parts, so the regex has clean edges and a double-click selects the whole token. Generate each character from `crypto.getRandomValues` with rejection sampling (discard bytes ≥ 248) to avoid modulo bias.
- **A separate key id.** Lookup by a public id and then a constant-time compare of the hash, as ADR 0006 says. The key id also appears in logs and the audit, never the secret.

### Hashing: plain SHA-256 is enough

- NIST SP 800-63B-4: look-up secrets "shorter than the minimum security strength … (i.e., 112 bits …) SHALL be stored in a salted and hashed form using a suitable password hashing scheme" ([§ look-up secret verifiers](https://pages.nist.gov/800-63-4/sp800-63b.html#lookupver)). Ours are 256 bits, so a fast hash is within the rule. Offline guessing of a 256-bit secret is not possible, with or without a pepper.
- **A pepper (HMAC with a Secrets Store key) adds a secret to manage and no real protection.** ADR 0008 prefers designs with no secret. Do not add one.
- Store `token_hash = SHA-256(full token string)` (32 bytes, a BLOB). Hashing the whole string binds the key id to the secret.

### Constant-time compare

- Workers has `crypto.subtle.timingSafeEqual(a, b)`, a "non-standard extension" ([Web Crypto, timingSafeEqual](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/#timingsafeequal); `index.d.ts` L1347-L1350 on `SubtleCrypto`).
- workerd throws `TypeError` if lengths differ, then calls BoringSSL's `CRYPTO_memcmp` ([crypto.c++ L1512-L1520](https://github.com/cloudflare/workerd/blob/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a/src/workerd/api/crypto/crypto.c%2B%2B#L1512-L1520)). Both sides are 32-byte digests, so the lengths always match.
- Order: format and checksum → D1 by key id → hash and `timingSafeEqual` → `revoked_at IS NULL` and `expires_at > now` → principal not deleted. A missing key id costs the same D1 read as a wrong secret, so timing reveals at most whether a key id exists, and key ids are not secrets.

### Lookup path and revocation

| Option | Latency | Revocation delay | Residency |
| --- | --- | --- | --- |
| D1 primary per request | One round trip to the EU primary | None | EU |
| D1 read replicas (Sessions API) | Lower outside the EU primary's region | Replica lag ("may be arbitrarily out of date", [read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/#primary-database-instance-vs-read-replicas)) | Replicas stay in the jurisdiction ([data location](https://developers.cloudflare.com/d1/configuration/data-location/#read-replica-locations)) |
| In-isolate cache (a `Map` with TTL) | Zero on a hit | The TTL; isolates are many and short-lived | EU data stays in memory only |
| Cache API | Low | Unbounded for other data centers: `cache.delete` purges only the local one ([Cache](https://developers.cloudflare.com/workers/runtime-apis/cache/)) | Cached anywhere |
| KV | Low | "up to 60 seconds or more" ([how KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/)) | Can have a jurisdiction |

**Recommend:** D1 primary per request in v1, one query that returns the credential, principal and grants. Add an in-isolate cache with a TTL of at most 30 s only if measured latency needs it, and state the TTL as the revocation delay. Never cache a failed lookup. Update `last_used_at` at most once every few minutes per credential, through `waitUntil`, so a read never becomes a write per request.

### Lifetime and rotation in comparable systems

| System | Default | Maximum | Rotation overlap |
| --- | --- | --- | --- |
| GitHub fine-grained PAT | 30 days | 366 days, or none (an org can enforce a policy) ([PATs](https://github.com/github/docs/blob/3307f9dad9f9392d39c84fdb612f0c4046bbcc41/content/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens.md)) | None; you create a new token |
| GitLab PAT | 365 days | 365 days (400 behind a flag) ([PATs](https://gitlab.com/gitlab-org/gitlab/-/blob/0d0943ec567bc668f6e2cb3a61e93fdbf456655e/doc/user/profile/personal_access_tokens.md)) | None; "Rotate" revokes the old token at once |
| Stripe secret keys | none | none (you expire them) | "both the old and new keys work for up to 7 days" ([rolling keys](https://docs.stripe.com/keys#rolling-keys)) |

**Recommend** (decision 3): default 90 days, maximum 365, overlap default 24 hours and at most 7 days. Rotation sets the old credential's `expires_at` to `min(old expiry, now + overlap)`; it does not delete it. At most 2 unexpired credentials per principal, so rotation never piles up live tokens.

### GitHub secret scanning partner programme

- GitHub scans public repositories and public npm packages. On a match it `POST`s to "a public, internet accessible HTTP endpoint" with the token, its type and the URL where it was found ([partner program](https://github.com/github/docs/blob/3307f9dad9f9392d39c84fdb612f0c4046bbcc41/content/code-security/tutorials/secret-scanning-partner-program.md#create-a-secret-alert-service)).
- To join: email `secret-scanning@github.com`, agree to the terms, give a name and a regex per secret type, a test account, and the endpoint URL. The endpoint must verify an `ECDSA-NIST-P256V1-SHA256` signature against keys from `api.github.com/meta/public_keys/secret_scanning`.
- For us that is a small public route that revokes the reported credential and records it. The format above is ready for it. Joining is optional and can wait (decision 4).

---

## 3. Rate limits per credential

### The binding

- Configuration: `namespace_id` (a positive integer as a string, "unique … within your Cloudflare account"), `simple.limit`, `simple.period` of **10 or 60** seconds ([rate limit, Configuration](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#configuration)).
- `limit({ key, delta? })`. The key is any string; `delta` defaults to 1 and "the call is allowed while the counter is below the limit, even if `delta` takes it past the limit" (`index.d.ts` L16411-L16431).
- Bindings that share a `namespace_id` share counters per key per location, even across Workers.
- **Per location:** "requests served in another Cloudflare location count toward a separate limit" ([Locality](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#locality)). **Approximate:** counts sync in the background, so bursts can exceed the limit ([Accuracy](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#accuracy)). Spike 0004 saw 9 of 10 pass a 5-per-10 s limit.
- For a strict limit, the docs say to use a Durable Object, "a separate object for each credential" ([Strict limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#strict-limits)).
- **Alchemy:** `Cloudflare.RateLimit(name, { namespaceId, simple: { limit, period: 10 | 60 } })` (`@alchemy.run/cloudflare` `src/Workers/RateLimit.ts` L11-L41), as the stack already does for `INBOX_RATE_LIMIT` with namespace `4006`.
- **Unconfirmed:** how many rate-limit bindings one Worker may have. The pages I read state no limit; the docs show two in one config.

### What to key on

| Binding (proposed namespace) | Key | Window | Purpose |
| --- | --- | --- | --- |
| `AGENT_READ_LIMIT` (4007) | `principalId` | 60 s | List, read, search, attachments |
| `AGENT_ACT_LIMIT` (4008) | `principalId` | 60 s | State, labels, decisions |
| `AUTH_FAIL_LIMIT` (4009) | client IP (`CF-Connecting-IP`) | 60 s | Failed authentications, checked before D1 |
| `INBOX_RATE_LIMIT` (4006, exists) | `inboxId` | 60 s | Ingestion (unchanged) |

- **Principal, not credential.** ADR 0006 says "rate limits apply per credential". During rotation two credentials are live, so keying on the credential doubles the budget, and an agent could mint its way around a limit if Banquinha issued many. A principal is the agent. Keep the key id in logs.
- **Separate read and act budgets**, so a reading loop cannot starve state changes, and an act limit can be tighter.
- **Failed authentications** by IP protect D1 from random key ids. The checksum already drops most garbage without a read. The agent API's `fetch` has the client IP; `email()` does not (threat model §6).
- **Search** may need `delta > 1`, since an FTS query costs more than a read.

### The response

- `429 Too Many Requests` "MAY include a Retry-After header" ([RFC 6585 §4](https://www.rfc-editor.org/rfc/rfc6585.html#section-4)). `Retry-After` is delay-seconds or a date ([RFC 9110 §10.2.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3)).
- The binding does not say when the window resets. Send the window length (`Retry-After: 60`); it is never too short.
- On MCP, answer the HTTP request with `429` before the MCP handler runs, so it is the same for both front doors.

### Where strict limits belong

- **Exact daily budgets for act operations** (for example decisions per day) belong in the inbox's Durable Object, per (principal, inbox). The DO already serialises every write to the inbox.
- A per-principal Durable Object for exact request counts is possible but adds a hop to every request. Not needed for v1.

---

## 4. One auth function for the HTTP API and MCP

### The shared core

```ts
type AuthFailure = "missing" | "malformed" | "unknown" | "expired" | "revoked";
interface Principal {
  readonly principalId: string;
  readonly organizationId: string;
  readonly keyId: string;
  readonly expiresAt: number;
  readonly grants: ReadonlyMap<string /* inboxId */, ReadonlySet<"read" | "act">>;
}
declare const authenticate: (token: string) => Effect.Effect<Principal, AuthFailure>;
```

One function, one D1 query, one rate-limit check order. Both front doors call it; neither parses tokens itself.

### Effect 4.1.7 `HttpApi`

- `HttpApiSecurity.bearer` is `http({ scheme: "Bearer" })` (`effect/src/http-api/HttpApiSecurity.ts` L167).
- `HttpApiBuilder.securityDecode` reads `Authorization`, matches the scheme case-insensitively per RFC 9110 §11.1, and yields the credential as `Redacted`. A missing or malformed header gives `Redacted("")`, not an error (`HttpApiBuilder.ts` L569-L585, L657-L670). The middleware must treat an empty token as `missing`.
- `HttpApiMiddleware.Service<Self, { provides: CurrentPrincipal }>()(id, { security: { bearer: HttpApiSecurity.bearer }, error: [...] })` declares it (`HttpApiMiddleware.ts` L344-L372). The implementation is a record keyed by scheme. Each entry receives `(httpEffect, { credential, endpoint, group })` and returns the effect with the principal provided (`HttpApiMiddlewareSecurity`, L91-L111). In practice: `Effect.flatMap(authenticate(Redacted.value(credential)), (p) => Effect.provideService(httpEffect, CurrentPrincipal, p))`.
- Handlers then `yield* CurrentPrincipal`. The principal can never come from the request body, as ADR 0006 requires.
- **Errors:** `HttpApiError` has `Unauthorized` (401), `Forbidden` (403) and `NotFound` (404), each an empty response (`HttpApiError.ts` L26-L160). It has no 429; define a `TooManyRequests` error with `HttpApiSchema.status(429)` (`HttpApiSchema.ts` L143-L160).

| Case | Status | Body and headers |
| --- | --- | --- |
| No token, bad format, bad checksum, unknown, expired, revoked | 401 | `WWW-Authenticate: Bearer error="invalid_token"` (none for a missing token), [RFC 6750 §3](https://www.rfc-editor.org/rfc/rfc6750.html#section-3), [RFC 9110 §15.5.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.2) |
| Inbox exists, but no grant at all | 404 | Same as missing (ADR 0006; RFC 9110 §15.5.4 allows 404 to "hide" a forbidden resource) |
| Read grant, act attempted | 403 | `WWW-Authenticate: Bearer error="insufficient_scope", scope="act"` (RFC 6750 §3.1). The principal already knows the inbox exists |
| Over a rate limit | 429 | `Retry-After` |

- RFC 9110 says a `401` "MUST" carry `WWW-Authenticate`. Effect's built-in `Unauthorized` renders an empty response. **Unconfirmed:** how to add the header from a middleware error (local test 2).

### MCP with `agents` 0.34.1

- `createMcpHandler(factory, options)` is now the stateless SDK v2 handler; passing an SDK v1 server is deprecated. The options take `route`, `corsOptions`, `allowedHostnames`, `allowedOriginHostnames` and a static `authContext` (`agents` 0.34.1 `dist/handler-stateless-C90kD5_R.d.ts`).
- Where auth comes from (`dist/handler-stateless-B5hU3dxK.js` L29-L80, L332-L335): an explicit `authInfo` passed to `handler.fetch(request, { authInfo })`; otherwise a verified context set by Workers OAuth Provider 1.x on `ctx`; otherwise plain `ctx.props` if non-empty. `getMcpAuthContext()` reads it from an `AsyncLocalStorage`.
- **The handler verifies nothing itself.** The MCP SDK says: "The entry performs no token verification: `authInfo` given to `fetch` is passed through to handlers and the factory as-is" (`@modelcontextprotocol/server` 2.4.0, `createMcpHandler-DzlXH0KL.d.mts` L491-L493). Tool handlers see it as `ctx.http.authInfo`, and the factory receives it, so it can register only the tools the grants allow.
- The SDK ships `requireBearerAuth({ verifier })` for fetch-style hosts. It returns `AuthInfo` or a ready `401`/`403` with `WWW-Authenticate` (`index.d.ts` L53-L180). The verifier is `{ verifyAccessToken(token): Promise<AuthInfo> }`. It rejects a token whose `expiresAt` (seconds since the epoch) is unset. Ours always expire, so that fits.
- Wiring: `verifyAccessToken = (t) => Effect.runPromise(authenticate(t)).then((p) => ({ token: t, clientId: p.keyId, scopes: [], expiresAt: Math.floor(p.expiresAt / 1000), extra: { principal: p } }))`, with a failure mapped to `OAuthError(InvalidToken)`. Then `return handler.fetch(request, { authInfo })`.
- **Custom domain:** set `allowedHostnames`. Without it, only localhost and `workers.dev` get host checks.

### Does MCP require OAuth?

- "Authorization is **OPTIONAL** for MCP implementations. When supported: Implementations using an HTTP-based transport **SHOULD** conform to this specification" ([authorization, Protocol Requirements](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#protocol-requirements)). A plain bearer token is allowed, but it departs from a SHOULD.
- If we do follow the spec: tokens go in `Authorization: Bearer` on every request and never in the query string. Invalid or expired tokens get `401`, insufficient scopes `403` ([Token Requirements](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#token-requirements), [Error Handling](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#error-handling)). We do all of that with opaque tokens too.
- **Clients:** the Messages API MCP connector takes `authorization_token` per server, and "API consumers are expected to handle the OAuth flow and obtain the access token" themselves ([MCP connector, Authentication](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector#authentication)). That is a bearer string, so our token works. Clients that add a server through a UI and then run the OAuth discovery dance (claude.ai custom connectors, some IDEs) may need OAuth. **Unconfirmed:** I could not open Anthropic's custom-connector help page.
- **What OAuth would mean:** an authorization server (Workers OAuth Provider 1.x can be one, in its own Worker, validating over a service binding; [changelog 2026-10-01](https://developers.cloudflare.com/changelog/)), a sign-in and consent page where a Banquinha user picks the principal and inboxes, Protected Resource Metadata (RFC 9728), and audience checks (RFC 8707). That is a user-facing login flow in a service that has none today. Defer it (decision 6).

---

## 5. Inbox lifecycle

### States

`active ⇄ paused`; `active | paused → deleted` (with a purge state). The table already has `status IN ('active','paused','deleted')` ([0001_init.sql](../../migrations/control/0001_init.sql)). Add `deleted_at` and `purged_at` rather than a fourth status, so `email()` and the consumer keep checking one value.

### Create

- Validate the context, the local part (section 6) and `purpose` (length cap, NFC, strip controls as `display.ts` does; it is customer-written and shown to agents as data).
- One D1 batch: `inboxes` row, `addresses` row, audit row. The `addresses.local_part` primary key already makes a taken or tombstoned name fail (`AddressTaken`).
- **Idempotency:** a retried create after a lost reply would get "address taken". Store the creating `requestId` on the inbox and return the existing inbox when the same organization retries with the same `requestId`. Banquinha does the same for ticket creates ("an opaque, caller-generated idempotency key", `packages/contracts/src/tickets.ts` L165-L169).
- Initialise the DO (`initialise(inboxId)`, below) after the batch. A failure there is harmless if every DO method checks the marker and the next call initialises.

### Update

Only `purpose` (and later display name) in v1. The address is not updatable (section 6). Record the old and new purpose lengths, not the text, in the audit; the purpose is customer content.

### Pause and resume

What the code does today for a paused inbox:

- `email()` rejects it with the generic reason, since only `active` passes ([ingest.ts L46-L50](../../src/ingest.ts)).
- The consumer acks without deleting, so in-flight mail stays in R2 (`consumeOne`, L120-L125).
- The reconciliation sweep covers **active inboxes only**, starting **7 days** back ([reconcile.ts L16, L77](../../src/reconcile.ts)).
- Quarantine expiry runs for active inboxes only ([scheduled.ts](../../src/scheduled.ts)). The quota refresh skips only deleted ones.

So mail in flight at the moment of pausing is stored only if the inbox resumes within about 7 days. After that it stays in R2 forever, unindexed. **Resume must:**

1. set `status = 'active'` (audit row);
2. sweep the inbox's whole prefix once, with no lower time bound, re-enqueueing raw objects the DO does not have. This reuses `missingMessages` and the reservation logic, but not the window. Alternative: `pause` waits for the queue to drain, but a backed-up queue makes that unbounded.

Whether agents can read or act on a paused inbox is decision 8. Recommend: pausing stops intake only.

### Delete (a Workflow)

**Workflows facts that matter:**

- Steps retry by default 5 times, 10 s, exponential, with a 10-minute timeout ([sleeping and retrying](https://developers.cloudflare.com/workflows/build/sleeping-and-retrying/)). Steps should be idempotent and granular ([rules of Workflows](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)).
- Instance ids are unique per Workflow, so `delete-<inboxId>` makes a second start fail instead of running twice ([rules, Instance IDs are unique](https://developers.cloudflare.com/workflows/build/rules-of-workflows/#instance-ids-are-unique)).
- Paid limits: 30 s CPU per step (up to 5 min), 1 MiB per step result, 10,000 steps, 10,000 subrequests per instance by default ([limits](https://developers.cloudflare.com/workflows/reference/limits/)).
- **EU residency is now documented.** A `jurisdiction: "eu"` Workflow runs and stores instance state in the EU; its *settings* are stored outside; the jurisdiction is fixed at creation ([data location](https://developers.cloudflare.com/workflows/reference/data-location/)). This answers part of the "before go-live" residency item for Workflows (not for Workers Logs or Analytics Engine).
- **Alchemy:** `Cloudflare.Workflow` has `className`, `scriptName` and `jurisdiction` (`src/Workflows/Workflow.ts` L291-L402 in `@alchemy.run/cloudflare` 2.0.0-beta.87).

**Durable Object facts that matter:**

- "The only way to remove all storage is to call `deleteAll()`." Deleting tables leaves metadata ([remove a Durable Object's storage](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/#remove-a-durable-objects-storage)).
- From compatibility date 2026-02-24, `deleteAll()` also deletes the alarm ([rules, Clean up storage](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/#clean-up-storage-with-deleteall)). We are on 2026-11-25.
- A large `deleteAll()` can time out. "Each `deleteAll()` call does make progress and … it is safe to retry" ([troubleshooting](https://developers.cloudflare.com/durable-objects/observability/troubleshooting/)).
- `ctx.abort()` resets the object at once ([state, `abort`](https://developers.cloudflare.com/durable-objects/api/state/#abort)). Call it after `deleteAll()`, because our `ManagedRuntime` believes migrations already ran.
- **The id can be recreated.** `idFromName(inboxId)` always gives the same id, and an object with empty storage simply starts fresh on the next call. Today the constructor runs migrations in `blockConcurrencyWhile` ([inbox-do.ts L478-L486](../../src/inbox-do.ts)), so any stray call (a late consumer, a sweep, an agent) recreates a working, empty inbox. **Recommend:** run migrations only in an explicit `initialise()`, store a "provisioned" marker, and make every other method refuse when the marker is missing. Data protection (step 6) should note that D1 and DO keep 30 days of point-in-time recovery (ADR 0002).

**R2 facts:** `delete()` takes up to 1,000 keys and `list()` returns up to 1,000 ([R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)). `deletePrefix` already loops ([mail-storage.ts](../../src/mail-storage.ts)). Lifecycle rules are bucket-level, take a prefix, and remove objects "typically … within 24 hours" ([object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)). A rule per deleted inbox is not workable. A bucket-wide age rule only fits once retention (step 6) sets a maximum age for all mail.

**Proposed steps:**

| # | Where | What | Idempotent because |
| --- | --- | --- | --- |
| 0 | RPC `deleteInbox` | One D1 batch: `status='deleted'`, `deleted_at`; `addresses.tombstoned_at`; delete the inbox's grants; audit row. Then create instance `delete-<inboxId>` | Status check; a duplicate instance id fails harmlessly |
| 1 | step | `InboxDO.markDeleted()`: refuse ingest and agent writes from now on | Flag write |
| 2 | `step.sleep` | Wait out in-flight consumers (for example 20 minutes: the consumer checks status once before parsing, ADR 0005) | — |
| 3 | steps | Delete the `<inboxId>/` prefix, one step per N list pages, re-listing from the start each time (no cursor kept across steps) | Deleting what is listed |
| 4 | step | `InboxDO.purge()`: `deleteAll()` then `ctx.abort()` | `deleteAll()` is safe to retry |
| 5 | step | D1: delete `reconciliation_attempts` for the prefix; set `purged_at`; audit row. Keep the `inboxes` row (the tombstone references it) and the audit | Plain updates |
| 6 | `step.sleep` 1 day, then step | Sweep the prefix again; log if anything was found | Same as 3 |

- If step 0 commits but creating the instance fails, the scheduled job finds `status='deleted' AND purged_at IS NULL` and starts it.
- The consumer could also re-check status just before `stub.ingest`; with the DO refusing, that is defence in depth.

### Grants and principals on a deleted inbox

- Delete the inbox's grant rows in step 0, in the same batch. Agent requests then get `404`, the same as never having had a grant.
- Principals and credentials stay; they may hold grants on other inboxes. The audit keeps who had access.
- A principal left with no grants is still valid. Listing that state to Banquinha is enough; do not delete it automatically.

---

## 6. Addresses and reserved names

### Syntax

Current rule: `^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$`, no `..`, lower-cased ([address.ts L20-L22](../../src/address.ts)).

| Rule | Standard | Current | Recommend |
| --- | --- | --- | --- |
| Max length | Local part ≤ 64 octets ([RFC 5321 §4.5.3.1.1](https://www.rfc-editor.org/rfc/rfc5321.html#section-4.5.3.1.1)) | 64 | **40**: room for `+tag` and readable in UIs |
| Characters | `dot-atom`: `atext` allows `!#$%&'*+-/=?^_\`{\|}~` too ([RFC 5322 §3.2.3](https://www.rfc-editor.org/rfc/rfc5322.html#section-3.2.3)) | `a-z 0-9 . -` | Keep. No `+` (our sub-address separator), no `_`, no other symbols |
| Dots | `dot-atom` forbids leading, trailing and double dots | Same | Keep. Dots are significant (`a.b` ≠ `ab`); no Gmail-style folding |
| Leading digit | Allowed | Allowed | Keep |
| Case | Local part is case-sensitive but senders "SHOULD avoid" relying on it ([RFC 5321 §2.4](https://www.rfc-editor.org/rfc/rfc5321.html#section-2.4)) | Lower-cased | Keep |
| Non-ASCII (SMTPUTF8, [RFC 6531](https://www.rfc-editor.org/rfc/rfc6531.html)) | Optional extension | Rejected | Keep rejected: "Email Routing does not support internationalized email addresses", only internationalized domains ([postmaster, EAI](https://developers.cloudflare.com/email-service/reference/postmaster/#email-address-internationalization-eai)) |
| Minimum | — | 1 | **3**, so short role-like names (`ai`, `hr`) are not taken |

### Confusables

ASCII-only removes Unicode homoglyphs (UTS #39 applies to non-ASCII). ASCII look-alikes remain: `rn`/`m`, `vv`/`w`, `0`/`o`, `1`/`l`, and separators (`sup-port`, `sup.port`). **Recommend:** compute a skeleton (remove `.` and `-`, map `0→o`, `1→l`, `rn→m`, `vv→w`) and compare it with the skeletons of **reserved** names only. Comparing with all existing addresses would block legitimate similar names between customers.

### Reserved list (sources)

- **Mail standards:** `postmaster` is required ([RFC 5321 §4.5.1](https://www.rfc-editor.org/rfc/rfc5321.html#section-4.5.1)). RFC 2142 roles: `info`, `marketing`, `sales`, `support` (§3); `abuse`, `noc`, `security` (§4); `postmaster`, `hostmaster`, `usenet`, `news`, `webmaster`, `www`, `uucp`, `ftp` (§5) ([RFC 2142](https://www.rfc-editor.org/rfc/rfc2142.html)).
- **Certificate validation:** CAs may prove domain control by mail to `admin`, `administrator`, `webmaster`, `hostmaster` or `postmaster` at the domain ([CA/B Forum Baseline Requirements §3.2.2.4.4](https://cabforum.org/working-groups/server/baseline-requirements/documents/); I did not read a pinned version of the BR, so confirm the current list before relying on it). With a catch-all, an inbox with one of those names would receive a CA's validation mail for `bnq.pt`. This is the strongest reason for the list.
- **System and mail plumbing:** `root`, `mailer-daemon`, `nobody`, `noreply`, `no-reply`, `bounce`, `bounces`, `dmarc`, `dmarc-reports`, `tls-rpt`, `mta-sts`, `autoconfig`, `autodiscover`, `ssl-admin`, `api`, `mail`, `smtp`, `imap`, `status`.
- **Banquinha brand and roles** (Portuguese and English): `banquinha`, `bnq`, `getquick`, `quick-release`, `staff`, `equipa`, `suporte`, `ajuda`, `contacto`, `geral`, `faturacao`, `billing`, `pagamentos`, `financeiro`, `contabilidade`, `privacidade`, `privacy`, `dpo`, `rgpd`, `gdpr`, `legal`, `juridico`, `seguranca`. ADR 0001 also names `admin`, `support`, `security`, `noreply`.
- **Banquinha's own hosts on `bnq.pt`** (the dashboard, docs and provider-proxy hosts named in Banquinha's deploy scripts) and **client-site subdomains** (for example `<client>-cms`, ADR 0001).

### Keeping client-site names in sync

A search of Banquinha's apps and packages at `8bc6480` (for `subdomain`, `-cms` and `bnq.pt`) found no client-site naming code, only Banquinha's own hosts. Client sites appear to exist only as DNS records in the `bnq.pt` zone. **Unconfirmed:** whether another repository creates them. Options:

| Option | Catches existing | Catches future | Cost |
| --- | --- | --- | --- |
| Static list in code | Yes, if kept up to date | Only on redeploy | A commit per new site |
| D1 `reserved_names` table, written through a provisioning RPC `reserveNames(context, names)` that Banquinha calls when it creates a site | Yes after a backfill | Yes, if Banquinha remembers | One RPC |
| DNS lookup at create time (DoH for `<name>.bnq.pt`) | Yes | No | One subrequest per create; no token needed |

**Recommend:** a static list in code for standards, system and brand names (reviewed, rarely changes), plus a D1 table for client-site and Banquinha host names with an RPC to add them, plus the DoH check as a backstop (decision 9). The reverse case, a client site later named like an existing inbox, is Banquinha's to check; an `isAddressAvailable` RPC would let it.

### Aliases and rename

- With tombstones, every rename burns a name forever, and aliases multiply the names a customer holds.
- **Recommend v1:** one address per inbox, no rename, no aliases. "Changing the address" means creating a new inbox. If rename is needed later, make it "add new address, keep the old one delivering for N days, then tombstone it".
- Tombstones can be abused: an organization could create and delete inboxes to burn names it does not own (a competitor's brand). Per-organization limits on creates per day help. Decision 10: whether the same organization may reclaim its own tombstoned address. ADR 0005 says never, for anyone.

---

## 7. Provisioning RPC surface (draft)

### Conventions

- First argument of every method: `ctx: ProvisioningContextV1` (section 1). Every input is a versioned object (`{ schemaVersion: 1, ... }`) validated with Effect Schema.
- Result: `{ ok: true, ... } | { ok: false, error: { code, message } }` with closed codes: `not_found`, `invalid_input`, `address_unavailable`, `limit_reached`, `invalid_state`, `forbidden_impersonation`, `unavailable`. Banquinha's tickets Worker returns DTO errors the same way (`errorDto`, `rpc.ts` L464-L470).
- **Workers RPC limits:** arguments and results must be structured-cloneable (plus stubs, streams, `Request`/`Response`); application classes need `RpcTarget`; 32 MiB serialized maximum ([RPC](https://developers.cloudflare.com/workers/runtime-apis/rpc/#limitations)). With compatibility date ≥ 2026-04-21, thrown errors keep `name`, `message` and serializable own properties, but not `instanceof` ([error handling](https://developers.cloudflare.com/workers/runtime-apis/rpc/error-handling/)). Spike 0002's "code had hung" log was at an earlier date (spike 3). Keep expected failures as values either way.
- **Compatibility:** the two Workers deploy separately, so old callers meet new code and the reverse. Never change a method's meaning. Add methods, add optional fields, or add a new `schemaVersion` and accept both, as Banquinha does with `V1 | V2`.

### Inboxes

| Method | Input | Output (`ok: true`) |
| --- | --- | --- |
| `createInbox` | `{ localPart, purpose, policyMode? }` | `{ inbox: InboxView }` |
| `getInbox` | `{ inboxId }` | `{ inbox: InboxView }` |
| `listInboxes` | `{ cursor?, limit? }` | `{ inboxes: InboxView[], nextCursor }` |
| `updateInbox` | `{ inboxId, purpose }` | `{ inbox: InboxView }` |
| `pauseInbox` / `resumeInbox` | `{ inboxId }` | `{ inbox: InboxView }` |
| `deleteInbox` | `{ inboxId }` | `{ inboxId, deletedAt }` |
| `getInboxStatus` | `{ inboxId }` | `{ delivered: { messages, bytes }, quarantine: { messages, bytes, budget }, overQuota, lastDeliveredAt, needsHuman }` (`needsHuman`: count of delivered mail in agent state `needs_human`, no ids or text) |
| `isAddressAvailable` | `{ localPart }` | `{ available, reason?: "invalid" \| "reserved" \| "taken" }` |

`InboxView = { inboxId, address, purpose, status, createdAt, deletedAt? }`. "Taken" and "reserved" can be told apart, since addresses are not secret (ADR 0001 as amended).

### Sender policy (existing, re-shaped)

| Method | Input | Output |
| --- | --- | --- |
| `getSenderPolicy` | `{ inboxId }` | `{ mode, allowlist }` |
| `setPolicyMode` | `{ inboxId, mode }` | `{}` (release happens as a side effect) |
| `addAllowlistEntries` / `removeAllowlistEntries` | `{ inboxId, entries }` | `{ changed: string[] }` |
| `listQuarantine` | `{ inboxId, cursor?, limit? }` | `{ messages: QuarantineMetadata[], nextCursor, usage }` (no subject or body, ADR 0007) |

The acting user moves from a separate `actingUserId` argument into the context. Today's `PolicyActor { clientId, userId }` becomes `{ organizationId, actorUserId, requestId }`.

### Agent principals, credentials, grants

| Method | Input | Output |
| --- | --- | --- |
| `createPrincipal` | `{ name, description? }` | `{ principal: PrincipalView }` |
| `listPrincipals` | `{ cursor?, limit? }` | `{ principals: PrincipalView[], nextCursor }` |
| `deletePrincipal` | `{ principalId }` | `{}`; revokes all credentials, removes all grants |
| `issueCredential` | `{ principalId, label?, ttlDays? }` | `{ token, credential: CredentialView }`; **the token is returned only here** |
| `rotateCredential` | `{ keyId, overlapSeconds? }` | `{ token, credential, previous: CredentialView }` |
| `revokeCredential` | `{ keyId }` | `{}` |
| `listCredentials` | `{ principalId }` | `{ credentials: CredentialView[] }` (`keyId`, `label`, `createdAt`, `expiresAt`, `lastUsedAt`, `revokedAt`; never a hash) |
| `setGrant` | `{ principalId, inboxId, scopes: ("read" \| "act")[] }` | `{ grant }`. `act` requires `read` |
| `removeGrant` | `{ principalId, inboxId }` | `{}` |
| `listGrants` | `{ principalId }` or `{ inboxId }` | `{ grants }` |

The principal and the inbox must both belong to `ctx.organizationId`.

### Reserved names (if decision 9 picks the table)

`reserveNames({ names, reason })`, `listReservedNames()`; restricted by props to the Banquinha Worker that manages sites.

### What replaces `listMessages` and `searchMessages`

ADR 0007 gives Banquinha quarantine metadata only, never subjects or bodies. The skeleton's `listMessages` returns subjects and `From` headers; `searchMessages` runs FTS over attacker text. **Recommend:** remove both and add `getInboxStatus`. Showing delivered mail to people in Banquinha would put attacker-written text in front of humans and needs its own design (decision 11). An operator view belongs to the deferred operator path (#4).

### Sharing types

| Option | How | Fits |
| --- | --- | --- |
| Publish a package | `@quick-release/bnq-agent-inbox-contract` on GitHub Packages or npm, types only | Versioned and tidy, but a publish step and a registry token for Banquinha's CI |
| Generated `.d.ts` | Emit declarations of the entrypoint class; Banquinha uses `Service<Entrypoint>` | `wrangler types -c` needs both configs in one tree, and ours is Alchemy (no `wrangler.jsonc`) |
| Copy, as Banquinha does | A dependency-free `contract/provisioning.ts` (context, DTOs, result, method table); a script copies it into `packages/contracts`; both sides test a hash of the file | Matches Banquinha's habits; one obvious file to review |

**Recommend** the copy (decision 7). Keep the file free of Effect imports so Banquinha needs nothing new; our side derives Effect Schemas and checks they match the types.

---

## 8. Audit of control-plane changes (list only; design is step 10)

Every provisioning call writes one row, including denials and validation failures:

- **When and who:** time; `organizationId`; `actorUserId`; `actorRole`; `impersonating`; `caller` from props; `requestId`, `traceId`, `correlationId`.
- **What:** method; target type and id (inbox, principal, credential key id, grant); outcome (`ok` or the error code).
- **Per method:**
  - `createInbox`: address, policy mode, purpose length (not text).
  - `updateInbox`: old and new purpose length or hash.
  - `pauseInbox`, `resumeInbox`: old and new status; for resume, how many messages the catch-up sweep re-enqueued.
  - `deleteInbox`: Workflow instance id; then purge progress (objects deleted, DO purged, final sweep result).
  - `setPolicyMode`, `add/removeAllowlistEntries`: old and new mode, entries changed, messages released. These are recorded in the inbox DO today (`recordPolicyChange`); step 10 decides whether D1 also gets them.
  - `createPrincipal`, `deletePrincipal`: name; for delete, credentials revoked and grants removed.
  - `issueCredential`, `rotateCredential`, `revokeCredential`: key id, principal, expiry, overlap. **Never the token or its hash.**
  - `setGrant`, `removeGrant`: principal, inbox, old and new scopes.
  - `reserveNames`: names added.
- **Outside RPC, same log:** credentials revoked through the secret-scanning endpoint (if built); Workflow failures of a deletion.

---

## Open for a spike (needs Cloudflare)

Run on the staging setup of spikes 0001–0004, torn down afterwards.

1. **D1 auth latency:** a Worker on a custom domain looks up one credential row by key id in the EU D1 primary. Measure p50/p95 from a few locations (EU, US, APAC; for example through `curl` from servers or a worldwide check service). Repeat with Sessions API `first-unconstrained` on a replicated EU database. Decide whether the in-isolate cache is needed.
2. **Rate Limiting bindings per Worker:** deploy a Worker with five Rate Limiting bindings (four namespaces plus one shared). Record whether deploy succeeds and each counts on its own.
3. **Thrown errors over RPC at compatibility date 2026-11-25:** a callee method throws an `Error` with a `code` property. Record what the caller receives and whether the runtime still logs the call as hung (spike 0002).
4. **Deletion Workflow:** with `jurisdiction: "eu"` through Alchemy, delete an inbox prefix of about 20,000 small objects. Record steps, duration, subrequests per step, and that the instance id prevents a second start. Check the instance's jurisdiction through the API.
5. **`deleteAll()` and a stray call:** after `deleteAll()` and `ctx.abort()`, call the DO again. Record that it starts empty, that with the "provisioned" marker it refuses, and that storage metrics return to zero.
6. **A paused inbox across the sweep window:** pause an inbox with one in-flight message, move the sweep's clock past seven days in a test build, resume, and confirm the catch-up sweep stores it.

## Open for a local test (no Cloudflare)

1. Call `ownedInbox` over a service binding in the vitest pool. Confirm it is callable and returns a usable `InboxDO` stub. Then confirm `#private` hides it.
2. Effect `HttpApi`: a security middleware failing with `Unauthorized` and `Forbidden`. Find how to add `WWW-Authenticate` (an error schema with headers, or an outer `HttpRouter` middleware).
3. `createMcpHandler` from `agents` 0.34.1 behind `requireBearerAuth` with our verifier: a tool reads `ctx.http.authInfo.extra.principal`; an expired token gets `401` with the challenge.
4. Token generation and parsing: rejection-sampled base62, CRC32 round-trip, regex boundaries inside JSON, URLs and log lines.

---

## Decisions for the user

1. **How Banquinha's identity reaches us.** (a) props name the caller Worker; a validated context argument carries the organization and the acting user. (b) one binding per tenant. (c1) a capability object per organization. **Recommend (a).** It means amending ADR 0004: the organization *is* a call argument, trusted because only the dashboard can make the call.
2. **What we enforce from Banquinha's roles.** Banquinha checks roles, and we only audit them; or we also require `owner`/`admin` for writes; and whether impersonated sessions may write. **Recommend:** we also require `owner`/`admin` for writes, and refuse impersonated writes, as the tickets Worker does.
3. **Token lifetime and rotation numbers.** **Recommend:** default 90 days, maximum 365, overlap default 24 h and at most 7 days, at most 2 live credentials per principal.
4. **Join GitHub's secret scanning partner programme** now, later, or never. It needs a public endpoint. **Recommend:** later, once agents are in real use; the format is ready.
5. **Rate-limit key and budgets.** By principal (recommended) or by credential as ADR 0006 says; and the numbers for read and act.
6. **OAuth for MCP.** Plain bearer only in v1 (recommended); or build an authorization server now so UI-configured MCP clients work. If claude.ai custom connectors turn out to need OAuth, plain bearer excludes them.
7. **How the RPC types reach Banquinha.** A copied, hash-checked file (recommended); a published package; or Banquinha writes its own.
8. **What pausing means for agents.** Intake only (recommended), or also read-only, or no agent access.
9. **Reserved names.** A static list plus a D1 table fed by Banquinha plus a DNS check (recommended); or a static list only.
10. **Addresses.** One per inbox, no rename, no aliases (recommended). And whether an organization may reclaim its own tombstoned address (ADR 0005 says never).
11. **Does Banquinha need any view of delivered mail?** **Recommend:** no; `getInboxStatus` counts only.

## Proposed ADR changes (not edited here)

- **ADR 0004:** replace "the acting client is never a call argument; it is the client in `ctx.props`" with option (a). State the trust boundary of section 1. Add: entrypoint helpers are `#private`, the method list is closed and tested, the context is versioned.
- **ADR 0005:** the sweep's 7-day window and active-only scope make resume responsible for a catch-up sweep; deletion follows the Workflow order above; the DO refuses calls without a "provisioned" marker.
- **ADR 0006:** the token format, plain SHA-256 (no pepper), rate limits keyed by principal, `401`/`403`/`404`/`429` rules, and the shared `authenticate` function.
- **ADR 0002:** Workflows support `jurisdiction: "eu"`; update the residency note.
- **ADR 0001:** add the CA/B Forum names to the reserved list and point to the list in code.
