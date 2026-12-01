# 0003 — Alchemy for infrastructure, Effect for services, Hono for HTTP

**Status:** accepted (2026-12-01)

## Context

TypeScript and Hono were already decided. Deployment tooling was open between
Wrangler, Alchemy and the beta `cf` CLI. Other Quick-Release Workers
(`gq-games-api`, `gq-poirot`) use Alchemy and Effect.

## Decision

- **Alchemy** defines and deploys all Cloudflare resources (Worker, D1, DO,
  R2, Queues, Workflow, Email Routing, Access) from `alchemy.run.ts`, and owns
  D1 migration history. No second deployment tool.
- **Effect** for application services, errors, configuration and resource
  access.
- **Hono** for the HTTP layer only (routing, middleware), calling Effect
  services.

## Consequences

- Follow `gq-games-api` as the house pattern; pin versions and check their
  majors before following examples.
- Cloudflare's skills often assume Wrangler config; translate their advice to
  Alchemy resources rather than adding a `wrangler.jsonc` as a source of truth.
- Still open: query layer for D1 (Drizzle, as in `gq-games-api`, or
  `@effect/sql-d1` alone) and schema/validation library.
