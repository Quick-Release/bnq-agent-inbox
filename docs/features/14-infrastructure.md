# 14 — Infrastructure, deployment and CI

**Status:** grilled (Operations unit, 2026-12-08): CI, deploys, state and
the production stage in [ADR 0012](../adr/0012-operator-deploys-and-remote-state.md);
DNS-read token lifecycle in ADR 0008. Tooling decided in [ADR 0003](../adr/0003-alchemy-and-effect.md),
checked in [spike 0002](../spikes/0002-walking-skeleton.md); secrets decided in
[ADR 0008](../adr/0008-runtime-secrets-in-secrets-store.md).

## What it must do

Define and deploy the Worker, D1, DOs, R2, Queues (with DLQs), Workflow and
Email Routing for each environment, with CI that tests and deploys.

## Open questions

Answered by spike 0002 and ADR 0008: jurisdiction gaps (closed in beta.87),
`Email.Routing` stays outside the stack, secrets in Secrets Store, versions
pinned, local tests through `wrangler.test.jsonc`.

- Where Alchemy state lives once CI or a second operator deploys.
- CI: what runs on each push, and who can deploy.
- The Cloudflare API token Alchemy deploys with: Email Routing and Workers
  permissions only, never zone-wide DNS edit (the zone holds client-site DNS);
  where it is stored.

## Start from

- Alchemy: https://alchemy.run
- `gq-games-api/alchemy.run.ts` (house pattern)
- Workers Vitest integration: https://developers.cloudflare.com/workers/testing/vitest-integration/
- Local email testing: https://developers.cloudflare.com/email-service/observability/local-development/routing/

## Test deploy (`skeleton` stage, `quickcloud.dev`)

First deployed with the Agent API on 2026-12-08 (spec #36, PR #48) and left
running. The stack serves the agent API on its custom domain
`agent-inbox.quickcloud.dev` (`domain` in `alchemy.run.ts`; Cloudflare creates
the DNS record, a proxied `AAAA 100::`, and the certificate). `workers.dev`
stays off.

How to deploy, as done that day:

1. Mint a token with `scripts/mint-token.mjs` (hours, not days) into Sigillo
   `dev` (`docs/agents/cloudflare-credentials.md`). Account: Workers Scripts,
   D1, Workers R2 Storage, Queues, Email Sending (Read and Write), Workers Tail
   Read, Workers Observability Read, Email Routing Addresses Read, Account
   Analytics Read. Zone `quickcloud.dev`: Zone Read, DNS Read/Write, Email
   Routing Rules Read/Write, Zone Settings Read/Write, Workers Routes
   Read/Write. That token was enough for the custom domain. Since #49,
   include Secrets Store Read/Write too (to copy the DNS-read token and bind
   it), and since #72 Notifications Write (the alerts: Monitors and the
   Issues policy) and Workers Observability Write (the Issues automation;
   without it Cloudflare answers "Authentication error"). The current lists
   are `DEPLOY_TOKENS` in `stages.ts`.
   Before a stage's first deploy, mint its DNS-read token and copy it to
   Secrets Store (`docs/agents/cloudflare-credentials.md`); the deploy fails
   without it.
2. Email Routing on the zone is switched on outside the stack (ADR 0003).
   If `alerts.ts` changed, run `node scripts/alerts-check.mjs validate
   <stage>` with the same env and token: Cloudflare refuses a Monitor query
   only when the deploy creates it, after the rest of the stack has changed.
   **At the account's Monitor limit** (`ACCOUNT_MONITOR_LIMIT`, 5, shared by
   every stage in the account, which production uses up and `skeleton`, with
   `monitors` off, leaves alone), a deploy that swaps a Monitor fails: Alchemy
   creates the new one before it deletes the old. Delete the outgoing Monitor
   through the API first (`DELETE /accounts/<account>/alerting/v3/policies/<id>`,
   after checking its name); Alchemy's own delete is then a no-op.
3. `sigillo run -p <project> --env dev --command 'CLOUDFLARE_API_TOKEN=$X CI=1
   npx alchemy deploy --stage skeleton --no-input --yes'` (`MAIL_ZONE_ID` and
   `CLOUDFLARE_ACCOUNT_ID` come from Sigillo `dev`). Without `--yes` a
   non-interactive deploy stops at the plan and changes nothing. A fresh
   stack took 19.6 s.
4. Alchemy state lives in the Cloudflare State Store (below, "Alchemy
   state"), so any checkout or worktree can deploy without copying state in.
   The stack binds its one secret (`DNS_READ_TOKEN`) from Secrets Store by
   reference, so the state holds no secret value.

## Stages and deploy tokens (ADR 0012, #63)

The stages are the table in `stages.ts`; `alchemy.run.ts` refuses any other
stage name. Each row has the mail domain, the agent hostname, the resource
prefix, whether the stack onboards a test sending subdomain, whether the
release guard applies, whether the stage deploys the Monitors (#131;
feature 13), and whether the stack points the zone's catch-all at the Worker
(#132). Every stage redacts the query string; it is pinned in the Worker's
observability block (`observability.ts`), not set per stage (#130):

| Stage | Mail domain | Agent hostname | Prefix | Test sending subdomain | Release guard | Monitors | Catch-all |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `skeleton` | `quickcloud.dev` | `agent-inbox.quickcloud.dev` | `bnq-agent-inbox-skeleton` | yes (`send.quickcloud.dev`) | no | no | yes |
| `production` | `bnq.pt` | `agent-inbox.bnq.pt` | `bnq-agent-inbox-production` | no | yes | yes (`health` and, until it is proven, four of the old five) | no, until the cutover |

**Catch-all flag (#132).** With `catchAll` off the stack declares no
`Email.CatchAll`, so production's first deploy (#94) can be deployed,
smoke-tested and destroyed without touching `bnq.pt`'s mail. The cutover's
mail step (#95) is its own PR that sets `catchAll: true` for production,
followed by a deploy; rolling it back is a PR that sets it to `false` and
another deploy, which deletes the resource, and Alchemy then restores the
catch-all to its state before Alchemy managed it (ADR 0003). The rule
(`stageCatchAll` in `catch-all.ts`) keeps the logical id, name and props it
had before the flag, so `skeleton` redeploys with no change to its catch-all.

The stage's Sigillo env must supply `MAIL_ZONE_ID` (its mail zone) and
`ALERT_EMAIL` (its alert address). The stack refuses to run without either.
Neither is committed, because the repository is public.

**Release guard.** For `production`, `alchemy.run.ts` refuses to run unless
the working tree is clean (untracked files count), `HEAD` is on `main` and
equals `main` on the remote (asked with `git ls-remote`, not a stale
`origin/main`), and CI passed for that commit. The CI check asks `gh api
repos/{owner}/{repo}/commits/<sha>/check-runs?check_name=check`: at least one
run must exist and every run must have concluded `success`. **The CI
workflow's job must be named `check`** (`CI_CHECK_NAME` in
`production-guard.ts`). `gh` must be signed in. The guard lists every reason
it refuses.

**Deploy tokens.** Mint one per deploy with `scripts/mint-<stage>-token.mjs`
(4 h by default). These wrap `scripts/mint-token.mjs` with the stage's row of
`DEPLOY_TOKENS` in `stages.ts`. Zone groups apply to the stage's mail zone
only. The production token has no DNS Write, because `bnq.pt` holds
client-site DNS, and no Email Sending. Cloudflare's API reference lists
Workers Scripts Write as enough to attach a Worker custom domain (`PUT
/accounts/{account_id}/workers/domains`). The `skeleton` deploy has always
had DNS Write as well, so this is unproven. If the first production deploy
fails to attach `agent-inbox.bnq.pt` for lack of DNS Write, do not widen the
token. Instead:

1. Attach the domain once, outside the stack, with a separately minted
   short-lived token: `PUT /accounts/<account>/workers/domains` with
   `{"hostname": "agent-inbox.bnq.pt", "service": "bnq-agent-inbox-production",
   "zone_id": "<bnq.pt zone id>"}`.
2. Remove `domain` from the production Worker in the stack (a stage flag),
   as zone Email Routing already is (ADR 0003).
3. Record the attachment here.

Smoke tests live in `spikes/deploy-smoke-caller/`: a throwaway Wrangler Worker
that stands in for Banquinha on the provisioning service binding (ADR 0004),
behind a probe key whose SHA-256 is passed at deploy, plus `setup.mjs`
(inbox, principals, grants, credentials into Sigillo), `smoke-http.mjs` and
`smoke-mcp.mjs`. Deploy the caller only for the test, then delete it through
the API.

**DNS wildcards.** The address check (ADR 0001, amended in #49) asks the
Cloudflare DNS records API whether `<name>.<mail domain>`, or any name below
it, has a record of its own; a wildcard record never matches. Redeployed
2026-12-08 with `*.quickcloud.dev` in place: a fresh name got an inbox, while
`send` (records only below it) and site names such as `fpa` were refused as
`reserved`. Before #49 the DoH check saw the wildcard's answer and refused
every name, and the smoke inbox was created while the record was briefly
deleted (research index, session log).

## Alchemy state (ADR 0012, #64)

The state moves from local files (`.alchemy/state` in the canonical checkout,
gitignored) to Alchemy's Cloudflare State Store, encrypted, in our account.
`state-store.ts` names the store and chooses between the two:

- **Store.** `Cloudflare.state({ workerName: "bnq-agent-inbox-alchemy-state" })`,
  pinned to `CLOUDFLARE_ACCOUNT_ID` when that is set. No other project's
  store shares it. Alchemy deploys it on first use: a Worker with a SQLite
  Durable Object `Store` and `workers.dev` on, behind a bearer token.
- **Its secrets.** Alchemy 2.0.0-beta.87 creates two secrets in the account's
  one Secrets Store (`default_secrets_store`), each 32 random bytes made by
  Alchemy, and never prints or commits them:
  `AlchemyStateStoreToken_bnq_agent_inbox_alchemy_state` (the bearer
  token) and `AlchemyStateStoreEncryptionKey_bnq_agent_inbox_alchemy_state`
  (the AES key for state at rest). The names in #64,
  `AlchemyStateStoreToken` and `StateStoreEncryptionKey`, are the Worker's
  binding names. Only Alchemy's default store `alchemy-state-store` uses the
  bare names as secret names. Alchemy
  reads the token back through a short-lived edge preview of the store's
  Worker. Outside CI it caches the URL and token in the operator's Alchemy
  profile (`~/.alchemy`), never in the repo. An existing secret of either
  name is **adopted without a warning**, which is why the collision check
  comes first. Losing the key makes the stored state unreadable. Never delete
  either secret, and never run `alchemy state bootstrap --force` against this
  store.
- **Switch.** Since the move (2026-12-09) the store is the default.
  `BNQ_AGENT_INBOX_STATE=local` falls back to local state, for `skeleton`
  only, when the store is down; any other value is refused, and any other
  stage (`production`) refuses local state (`checkStateBackend` in
  `state-store.ts`). The fallback needs a current `.alchemy/state`: there is
  none on disk after the move, and Alchemy plans the whole stack as new
  without one, so never deploy with `--yes` on a plan that creates what
  exists.
- **Permissions.** The first use creates the Worker and the two secrets, so
  it needs Workers Scripts Write and Secrets Store Write. The `skeleton`
  deploy token has both. Later deploys only read the secrets: production's
  token (Secrets Store Read, Workers Scripts Write) is enough.
- **`alchemy state migrate` does not apply.** In beta.87 the Cloudflare store
  doesn't implement it ("does not replace another store"), so
  `scripts/move-alchemy-state.mjs` copies the stage itself.

### Moving the state

Each step is live and waits for the operator's go-ahead. Work from the
canonical checkout, which holds `.alchemy/state`. Use a token from
`scripts/mint-skeleton-token.mjs` in Sigillo `dev`, and revoke it afterwards.

1. **Back up** `.alchemy/state` to a scratch directory outside the repo.
   The checkout must have this procedure's scripts and `alchemy.run.ts`
   (merged from #64).
2. **Collision check (read-only).**
   `node scripts/move-alchemy-state.mjs check` lists the account's Workers and
   Secrets Store secrets. It reports a Worker named
   `bnq-agent-inbox-alchemy-state`, a Worker whose name differs from it only
   in `-` and `_` (which would share its secrets), either secret name above,
   and any number of Secrets Stores other than one. It exits 1 on any of
   these. It also lists the other Alchemy state-store secrets it saw (for
   example the default store's bare `AlchemyStateStoreToken`); those are no
   collision. **If it reports a collision, stop and report it.** Record the
   output under "Collision check" below.
3. **Dry run.** `node scripts/move-alchemy-state.mjs move --stage skeleton`
   runs the check again and counts the local records. It writes nothing and
   doesn't touch the store.
4. **Move.** `… move --stage skeleton --yes` creates the store (Worker and
   two secrets), copies every record and the stack output of
   `bnq-agent-inbox/skeleton`, and reads them back. It refuses a store that
   already holds different state for the stage. Local state is left as it
   was. If the move stops part way, rerun with `--yes --resume`. That skips
   the check, which would now find our own Worker and secrets.
5. **No-change deploy.** From a fresh worktree with no `.alchemy/`, run the
   step-3 deploy command above with `BNQ_AGENT_INBOX_STATE=cloudflare`, first
   without `--yes`. The plan must show no changes. A create or replace means
   the move missed something: stop, and keep deploying from local state
   while you find out why. Then deploy with `--yes` and confirm it changed
   nothing. This also proves the acceptance criterion "a deploy from a fresh
   worktree, with no local state, works".
6. **Make it the default.** In `state-store.ts`, make `cloudflare` the default.
   Leave `local` only as an explicit choice for a store that is down. Then
   retire the worktree workaround, which copies `.alchemy/state` into a
   worktree before deploying and back afterwards. Before archiving the
   local state in scratch, list `.alchemy/state`. Any stack or stage other
   than `bnq-agent-inbox/skeleton` was not moved: move it with
   `--stage <stage>`, or record why it can go. (Alchemy may itself delete a
   local `CloudflareStateStore/*_bnq-agent-inbox-alchemy-state` leftover of
   an interrupted bootstrap. That is not ours.)

To roll back before step 6, unset `BNQ_AGENT_INBOX_STATE`. Local state is
untouched by the move. After a deploy against the store, though, the
deployed resources may have moved on from what local state records.

### Collision check

Run 2026-12-09 at 00:43 UTC on the GETQUICK account, with `sigillo run -p
<BNQ Agent Inbox> --env dev --command 'CLOUDFLARE_API_TOKEN=… node
scripts/move-alchemy-state.mjs check'` and the `skeleton` deploy token. It
read 105 Workers and 3 secrets in `default_secrets_store`. No Worker named
`bnq-agent-inbox-alchemy-state` or sharing its secrets, and neither secret
name existed. The only other state-store secrets were the default store's
bare `AlchemyStateStoreToken` and `AlchemyStateStoreEncryptionKey`, which are
no collision. Result: **no collision.**

### The move (2026-12-09)

Done as in "Moving the state" above, from a worktree holding a copy of the
canonical `.alchemy/state` (backed up to scratch first):

- The dry run counted 17 records and the stack output of
  `bnq-agent-inbox/skeleton`, the only stack and stage in local state.
- `move --stage skeleton --yes` created the store (its Worker and two
  secrets) and copied and read back all 17 records and the output.
- From a fresh worktree with its own `npm ci` and no `.alchemy/`, the plan
  against the store showed no changes, and the deploy with `--yes` did
  nothing ("Done: 0 succeeded"). A fresh worktree whose `node_modules` is a
  symlink to another checkout plans a Worker update instead: the JavaScript
  is the same, but the source map's paths point into the other checkout.
- The local state was archived to scratch, outside the repository.

