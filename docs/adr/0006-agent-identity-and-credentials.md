# 0006 — Agent identity and credentials

**Status:** accepted (2026-12-01); details settled in the Provisioning and
identity grilling (2026-12-03), from the
[research note](../research/identity-and-provisioning-contract.md) and
[spike 0005](../spikes/0005-identity-and-inbox-lifecycle.md).

## Context

Earlier documents disagreed: the README said one bearer token per inbox,
features 05 and 06 allowed one credential for several inboxes. Claims, the
decision log and the audit log all need a stable agent identity that the agent
cannot simply assert.

## Decision

- An **agent principal** is a first-class entity, owned by an organization
  and created through the provisioning entrypoint (ADR 0004).
- A principal holds **grants**: (inbox, scope) pairs. Scopes separate at least
  **read** from **act** (state changes, labels, decisions). Sending, when built
  (09), will be its own scope.
- Credentials are **opaque random tokens** (at least 256 bits) with a key-id
  prefix for lookup; only a SHA-256 hash is stored. Every credential **must
  expire**. Rotation issues a new token while the old one stays valid for an
  overlap window.
- The principal behind a request comes from the credential, never from a
  request field. Claims, decisions and audit entries record that principal.
- **No agent scope can change sender policy, allowlists, quarantine release
  rules or the inbox purpose** (amended 2026-12-02, threat model). Those are
  written only through the provisioning RPC (ADR 0004). Otherwise one injected
  email could make an agent allowlist its sender.
- Scopes per action (details in step 5 and the API specs):

  | Action | Scope |
  | --- | --- |
  | List, search, read messages and attachments; read the cursor | read |
  | Change message state, labels; write decisions | act |
  | Read quarantined mail or its metadata | never an agent scope |
  | Release quarantined mail | never an agent scope |
  | Sender policy, allowlists, purpose | never an agent scope |
  | Send mail (09, deferred) | its own scope |
  | Delete a finished message (amended 2026-12-19, ADR 0018) | delete, opt-in per inbox, only with read and act |

Quarantine decided in the Ingestion grilling (2026-12-02): agents never see
quarantined mail or its metadata, and never release it. Banquinha sees
metadata through a provisioning RPC, and releases by changing the allowlist
(ADR 0007). Letting an agent read quarantine would reopen the injection channel
the quarantine closes; letting it release would let an injected agent release
mail to itself.

## Consequences

- Revoking a principal revokes all its access at once.
- Rate limits apply per principal (amended 2026-12-03; see below).
- Inbox and message lookups answer the same `404` for "does not exist" and "no
  grant", so a tenant cannot probe another tenant's IDs.

## Provisioning and identity grilling (2026-12-03)

**Token format:** `bnqai_<keyId>_<secret><crc>`, all base62: a 12-character
public key id (the lookup key, shown in logs and the audit), a 43-character
secret (256 bits) and a 6-character CRC32 of everything before it, 68
characters in all. The prefix and checksum make leaked tokens findable by
secret scanners and let us drop garbage before any lookup. We store
`SHA-256(token)` with no pepper: NIST SP 800-63B-4 asks for a password-hashing
scheme only below 112 bits, and a pepper would be one more secret to manage
(ADR 0008) for no gain. Hashes are compared with
`crypto.subtle.timingSafeEqual`.

**Lifetime:** 90 days by default, 365 at most. Rotation gives the old
credential `min(its expiry, now + overlap)`, with an overlap of 24 hours by
default and 7 days at most (Stripe's limit). A principal has at most two
unexpired credentials. All four numbers are config values.

**No cache for credential lookups in v1.** Every authenticated request reads
D1 once (credential, principal and grants in one query), so revocation takes
effect on the next request. Spike 0005 measured 42 ms p50 from Iberia; read
replicas did not help. Failed lookups are never cached. `last_used_at` is
updated at most every few minutes, in the background. If latency outside
Europe turns out to matter, an in-isolate cache with a TTL of at most 30 s is
the fallback, and that TTL becomes the documented revocation delay.
Considered: KV (60 s or more of staleness) and the Cache API (purges one data
centre only), both of which leave revocation unbounded.

**Rate limits are keyed by principal, not credential**, so the two live
credentials of a rotation do not double the budget. Separate Rate Limiting
bindings for read and act, plus one keyed by client IP for failed
authentications, checked before D1. Over a limit: `429` with
`Retry-After` set to the window. The bindings are approximate and per
location (spikes 0004, 0005); exact daily act budgets, when needed, belong in
the inbox DO.

Starting budgets (config): read 600 and act 120 requests per 60 s per
principal; 20 failed authentications per 60 s per client IP.

(Spike 0006, 2026-12-04.) The binding allows a call whenever its count is
still at or below the limit, whatever the call's `delta`, and does not count
refused calls; windows behaved as fixed 60 s windows. So charge `delta` 1
per request; a weighted call can overshoot the limit by its own weight. An
authenticated read measured ~60 ms for this D1 lookup from Iberia (with the
grants subquery), part of ~200 ms for a whole message read.

**Principals and grants.** `act` requires `read`. A grant joins a principal
and an inbox of the same organization, on an active or paused inbox, never a
deleted one. Deleting a principal marks it deleted (the row stays for the
audit) and, in the same batch, revokes its credentials and removes its
grants. A principal left without grants stays valid and simply sees no
inboxes. Principal creates are capped at 20 per organization in any 24 hours,
deleted ones included (config, like inbox creates), and `listPrincipals`,
`listCredentials` and `listGrants` are paged like `listInboxes` (#33).

**Failed authentications per IP** (settled while building, 2026-12-03). A
Rate Limiting binding cannot be checked without counting a request, so each
failure is counted on `AUTH_FAIL_LIMIT`; once an IP goes over, that Worker
instance refuses it with `429` for 60 seconds before any D1 read. The block
list holds IP addresses only, never credential results, so the no-cache rule
stands. It is per instance: a new instance takes up to 20 D1 reads per IP
before it blocks. When the list is full it evicts its oldest entries, never
all of them. A request without `CF-Connecting-IP` (only internal callers) is
neither counted nor blocked: there is no address to key it on.

**One `authenticate(token)`** serves both front doors: the Effect `HttpApi`
bearer middleware (with a wrapper that adds the `WWW-Authenticate` challenge
Effect's `401` lacks) and, in the Agent API unit, MCP through
`requireBearerAuth`. Clients see one answer for every authentication failure.

**Plain bearer tokens on MCP in v1, no OAuth.** The MCP specification makes
authorization optional. Whether claude.ai custom connectors accept a static
bearer token was open until step 9; **confirmed (2026-12-04,
[mcp-interface.md](../research/mcp-interface.md) §1):** claude.ai custom
connectors (web, Desktop, mobile, Cowork) send a fixed `Authorization`
value through "Request headers" on every plan
([Add a connector that isn't in the directory](https://claude.com/docs/connectors/custom/remote-mcp#authenticate-with-request-headers));
so do Claude Code, the Messages API MCP connector and Codex. ChatGPT accepts
only OAuth or no auth, so it is out of reach until OAuth exists. A claude.ai
connector's authentication cannot be changed after it is added: rotating its
token means removing and re-adding the connector. OAuth, if ever added, can
sit on the same endpoint, told apart by the `bnqai_` prefix.

(Step 9 finding, for the Agent API grilling.) `requireBearerAuth` does not
fit the rule above as it stands: its verifier sees only the token, not the
client IP the failed-authentication limit is keyed on, and it refuses an
`AuthInfo` without `expiresAt`. The note proposes one request-level gate
shared by `/v1` and `/mcp` instead. claude.ai calls come from Anthropic's
published ranges, so one IP may carry many tenants' connectors (spike 0006,
question 13).

**GitHub's secret scanning partner programme: later**, once agents are in
real use. The token format is ready for it; it needs a public revoke
endpoint.
