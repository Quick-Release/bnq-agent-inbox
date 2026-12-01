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
- **Effect's own SQL clients**, no ORM: `@effect/sql-d1` for D1 and
  `@effect/sql-sqlite-do` for each inbox's Durable Object SQLite. (Unlike
  `gq-games-api`, no Drizzle.)

## Consequences

- Follow `gq-games-api` as the house pattern; pin versions and check their
  majors before following examples.
- Cloudflare's skills often assume Wrangler config; translate their advice to
  Alchemy resources rather than adding a `wrangler.jsonc` as a source of truth.
- Migrations: Alchemy owns D1 migration history; DO SQLite migrations run
  inside each object, so they need their own versioned runner (research in 04).
- **Effect Schema** (from `effect`) is the single source of truth for
  validation and types. Hono validates through `@hono/standard-validator`
  (Effect Schema implements Standard Schema); `@hono/effect-validator` declares
  `effect >=3.10` and may not fit Effect 4's Schema API.
- JSON Schema for agents (API docs, MCP tool inputs) is generated from Effect
  Schema. The MCP SDK describes tools with Zod (its peer dependency), so the
  MCP boundary needs an adapter, or confirmation that the SDK accepts Standard
  Schema or JSON Schema (research in 10).
