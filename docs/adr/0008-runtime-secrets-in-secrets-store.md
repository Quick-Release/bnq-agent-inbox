# 0008 — Runtime secrets live in Cloudflare Secrets Store, never in Alchemy

**Status:** accepted (2026-12-02), verified by a probe the same day (below).

## Context

Spike 0002 showed that Alchemy writes a secret binding's value in plaintext,
twice, to its local state file (ADR 0003). The options compared were: Alchemy
local state; a guard that keeps secrets out of Alchemy; Alchemy's encrypted
Cloudflare state store; Secrets Store bound by reference; Worker secrets set
outside Alchemy (`wrangler secret put`); Alchemy-managed Secrets Store secrets
(value in state again); other remote state stores; fetching from Sigillo at
runtime.

Most of the design needs no secret: Banquinha uses a service binding,
agent tokens are stored as hashes, and storage is reached through bindings.
Secrets would come with an at-rest encryption key (if 12 chooses one), webhook
signing keys (deferred) or a token-hashing pepper.

## Decision

- **Sigillo is the source of truth.** `scripts/put-store-secret.mjs` copies a
  value from Sigillo (on stdin) into the account's Secrets Store
  (`default_secrets_store`), creating or replacing it. Secret names start with
  `BNQ_AGENT_INBOX_`.
- **The Worker binds secrets by reference** with
  `Cloudflare.SecretsStore.Secret.lookup({ storeId, name })`, passed unyielded
  in the Worker's `env`. Code reads them with `await env.X.get()`.
- **No secret value ever enters Alchemy.** `alchemy.run.ts` refuses to deploy
  when a Worker env value is a `Config` or `Redacted`. Do not use the
  `SecretsStore.Secret` resource with a `value`, `wrangler secret put` on an
  Alchemy-managed Worker, or `Config.Redacted` bindings.
- Prefer designs that need no secret at all.
- **Named exception: the host check's DNS-read token** (amended after #49,
  2026-12-08). The address check (ADR 0001) lists the mail zone's DNS records
  at runtime, so the Worker needs a Cloudflare API token. Unlike the narrow,
  expiring tokens agents mint for a task (`docs/agents/cloudflare-credentials.md`),
  this one is **non-expiring**: an expired token would refuse every inbox
  create. It is kept narrow instead: **one per stage**, **account-owned**,
  with **DNS Read on the mail zone only**; minted with
  `scripts/mint-token.mjs --no-expiry`, which takes only `DNS Read` on one zone.
  It lives in Sigillo and in Secrets Store as
  `BNQ_AGENT_INBOX_<STAGE>_DNS_READ_TOKEN` (for `skeleton`,
  `BNQ_AGENT_INBOX_SKELETON_DNS_READ_TOKEN`), bound by reference as `DNS_READ_TOKEN`,
  and is **rotated yearly and after any incident** (mint the new one, copy it,
  check a create, then revoke the old one). The zone id is not a secret: it
  reaches the Worker as the plain variable `MAIL_ZONE_ID`.

## Evidence (probe, 2026-12-02)

A throwaway Worker deployed with Alchemy bound a probe secret by reference
(`spikes/secrets-store/`):

- **State held only the reference** (store id, secret id and name, scopes);
  the value appeared nowhere under `.alchemy/`.
- `env.PROBE.get()` returned the value in 1–3 ms.
- **Rotation needs no redeploy:** after replacing the value through the API,
  requests served the new value within about 4 seconds.
- The guard stopped a dry-run deploy that added a `Config.Redacted` binding.
- Probe Worker, secret and token were deleted afterwards.

## Consequences

- Secrets Store is in open beta, with 100 production secrets per account,
  shared by every project in the Quick-Release account.
- The store is account-wide: anyone with Secrets Store write access can change
  a value. Keep that role narrow; minted tokens get `Secrets Store Write` only
  when a task copies a secret.
- Rotation: update Sigillo, rerun the copy script; Workers pick it up within
  seconds. Old and new values can overlap briefly across isolates, so a
  rotated key must stay valid for a short window (for example, verify with both
  during a signing-key rollover).
- Local tests need placeholder values (Alchemy and Miniflare have a local
  Secrets Store).
- Alchemy state moves to the encrypted Cloudflare state store
  ([ADR 0012](0012-operator-deploys-and-remote-state.md)); it still holds no
  secret value of ours.
- **DNS-read token lifecycle** (Operations grilling, 2026-12-08): an operator
  creates it before a stage's first deploy and records its token id and
  creation date in Sigillo beside it. One rotation script mints the new
  token, copies it to Secrets Store, checks one address lookup, then revokes
  the old one; each rotation opens a GitHub issue due in 11 months. A revoked
  or broken token is seen at once: `host_lookup_failed` is an error-level
  event, and Issues alerts (ADR 0011).
