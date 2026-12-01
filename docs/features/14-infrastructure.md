# 14 — Infrastructure, deployment and CI

**Status:** not researched

## What it must do

Define and deploy the Worker, D1, R2, Queues, Email Routing settings and
secrets for each environment, with CI that tests and deploys.

## Open questions

- Wrangler vs Alchemy (used in `gq-games-api` and `gq-poirot`).
- Environments: is there a staging domain for mail, since `bnq.pt` is
  production?
- Testing: `@cloudflare/vitest-pool-workers` for D1, R2 and `email()` handler
  tests; how to simulate inbound mail locally.
- Who holds the Cloudflare API token that manages Email Routing rules, and how
  it is stored.

## Start from

- Wrangler configuration: https://developers.cloudflare.com/workers/wrangler/configuration/
- Workers Vitest integration: https://developers.cloudflare.com/workers/testing/vitest-integration/
- Local email testing: https://developers.cloudflare.com/email-routing/email-workers/local-development/
- Alchemy: https://alchemy.run
- `gq-games-api` `alchemy.run.ts` for the house pattern
