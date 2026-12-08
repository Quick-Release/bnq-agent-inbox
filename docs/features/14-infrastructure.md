# 14 — Infrastructure, deployment and CI

**Status:** in progress. Tooling decided in [ADR 0003](../adr/0003-alchemy-and-effect.md),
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
   Read/Write. That token was enough for the custom domain.
2. Email Routing on the zone is switched on outside the stack (ADR 0003).
3. `sigillo run -p <project> --env dev --command 'CLOUDFLARE_API_TOKEN=$X CI=1
   npx alchemy deploy --stage skeleton --no-input --yes'` (`MAIL_ZONE_ID` and
   `CLOUDFLARE_ACCOUNT_ID` come from Sigillo `dev`). Without `--yes` a
   non-interactive deploy stops at the plan and changes nothing. A fresh
   stack took 19.6 s.
4. Alchemy state stays local (`.alchemy/`, ignored by git). The stack binds no
   secret, so the state holds none.

Smoke tests live in `spikes/deploy-smoke-caller/`: a throwaway Wrangler Worker
that stands in for Banquinha on the provisioning service binding (ADR 0004),
behind a probe key whose SHA-256 is passed at deploy, plus `setup.mjs`
(inbox, principals, grants, credentials into Sigillo), `smoke-http.mjs` and
`smoke-mcp.mjs`. Deploy the caller only for the test, then delete it through
the API.

**A DNS wildcard blocks inbox creation.** The address check (ADR 0001) treats
any A, AAAA or CNAME answer for `<name>.<mail domain>` as a site host, so on
a zone with a wildcard record every name is `reserved`. `quickcloud.dev` has
a proxied `*.quickcloud.dev` A record; the smoke inbox was created while
that record was briefly deleted and then restored (research index, session
log). `bnq.pt` has no wildcard today (a random name is NXDOMAIN).
