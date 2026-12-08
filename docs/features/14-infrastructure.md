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
   it), and since #72 Notifications Write (the alerts: Monitors, the Issues
   policy and automation). The current lists are `DEPLOY_TOKENS` in
   `stages.ts`.
   Before a stage's first deploy, mint its DNS-read token and copy it to
   Secrets Store (`docs/agents/cloudflare-credentials.md`); the deploy fails
   without it.
2. Email Routing on the zone is switched on outside the stack (ADR 0003).
3. `sigillo run -p <project> --env dev --command 'CLOUDFLARE_API_TOKEN=$X CI=1
   npx alchemy deploy --stage skeleton --no-input --yes'` (`MAIL_ZONE_ID` and
   `CLOUDFLARE_ACCOUNT_ID` come from Sigillo `dev`). Without `--yes` a
   non-interactive deploy stops at the plan and changes nothing. A fresh
   stack took 19.6 s.
4. Alchemy state stays local (`.alchemy/`, ignored by git). The stack binds
   its one secret (`DNS_READ_TOKEN`) from Secrets Store by reference, so the
   state holds no secret value.

## Stages and deploy tokens (ADR 0012, #63)

The stages are the table in `stages.ts`; `alchemy.run.ts` refuses any other
stage name. Each row has the mail domain, the agent hostname, the resource
prefix, whether the stack onboards a test sending subdomain, and whether the
release guard applies:

| Stage | Mail domain | Agent hostname | Prefix | Test sending subdomain | Release guard |
| --- | --- | --- | --- | --- | --- |
| `skeleton` | `quickcloud.dev` | `agent-inbox.quickcloud.dev` | `bnq-agent-inbox-skeleton` | yes (`send.quickcloud.dev`) | no |
| `production` | `bnq.pt` | `agent-inbox.bnq.pt` | `bnq-agent-inbox-production` | no | yes |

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
