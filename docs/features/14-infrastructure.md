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
