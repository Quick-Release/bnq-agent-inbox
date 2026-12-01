# 14 — Infrastructure, deployment and CI

**Status:** tooling decided in [ADR 0003](../adr/0003-alchemy-and-effect.md);
the walking skeleton is step 2 of the research order.

## What it must do

Define and deploy the Worker, D1, DOs, R2, Queues (with DLQs), Workflow and
Email Routing for each environment, with CI that tests and deploys.

## Open questions (for the skeleton)

- Alchemy gaps: DO jurisdiction on the Effect-native handle, Queue
  jurisdiction, protecting `Email.Routing` from teardown (ADR 0003).
- Production secrets: Alchemy writes secrets to local state; how
  `gq-games-api` solves non-dev deploys.
- Version pins: Alchemy beta and `effect ^4.1.4`.
- Staging: literal rules on a staging subdomain (ADR 0001).
- Testing: `@cloudflare/vitest-plugin` vs `alchemy dev`; simulating inbound
  mail locally.
- The Cloudflare API token Alchemy deploys with: Email Routing and Workers
  permissions only, never zone-wide DNS edit (the zone holds client-site DNS);
  where it is stored.

## Start from

- Alchemy: https://alchemy.run
- `gq-games-api/alchemy.run.ts` (house pattern)
- Workers Vitest integration: https://developers.cloudflare.com/workers/testing/vitest-integration/
- Local email testing: https://developers.cloudflare.com/email-service/observability/local-development/routing/
