# 0003 — Alchemy for infrastructure; Effect for HTTP, services, SQL and schemas

**Status:** accepted (2026-12-01). Revised the same day after review: Hono was
replaced by Effect's `HttpApi`.

## Context

TypeScript was decided first. Other Quick-Release Workers (`gq-games-api`,
`gq-poirot`) use Alchemy and Effect. Hono was the first choice for HTTP, but
Effect 4 has its own `HttpApi`, which derives routing, validation, typed errors
and an OpenAPI description from Effect Schema. With Hono, OpenAPI would need a
second system.

## Decision

- **Alchemy** defines and deploys all Cloudflare resources (Worker, D1, DOs,
  R2, Queues, Workflow, Email Routing) from `alchemy.run.ts`, and owns D1
  migration history. No second deployment tool.
- **Effect `HttpApi`** for the agent HTTP API, with the OpenAPI description
  generated from it. No Hono.
- **Effect** for application services, errors, configuration and resources.
- **Effect's own SQL clients**, no ORM: `@effect/sql-d1` for D1 and
  `@effect/sql-sqlite-do` for each inbox's Durable Object SQLite (it ships a
  `SqliteMigrator` for in-object migrations).
- **Effect Schema** is the single source of truth for validation and types.
  JSON Schema for agents (OpenAPI, MCP tool inputs) is generated from it. The
  MCP SDK v2 accepts Standard Schema with JSON Schema, and Effect provides
  `toStandardJSONSchemaV1`, so no Zod adapter should be needed (to confirm in
  10; Zod still ships in the bundle through `agents` and the MCP SDK).

## Known friction (from the 2026-12-01 review; confirm in the skeleton spike)

- **Secrets in Alchemy state:** `gq-games-api` blocks secret-bearing non-dev
  deploys because Alchemy writes secrets into local state. Production deploys
  need a solution before go-live.
- **Email Routing teardown:** destroying `Email.Routing` disables routing for
  the whole zone. Protect it.
- **Jurisdiction gaps:** pinned Alchemy does not expose `jurisdiction` on its
  Effect-native DO handle, and its Queue resource has no jurisdiction option
  (ADR 0002).
- **`@effect/sql-d1`:** no transactions (it dies rather than fails), and all
  errors are `UnknownError`, so constraint violations cannot be matched by
  type. Use `batch` and constraints.
- **`@effect/sql-sqlite-do`:** transactions need `ctx.storage`, and
  multi-statement invariants must run in `withTransaction`.
- **Versions:** these modules are marked unstable; Alchemy is beta and its
  latest needs `effect ^4.1.4` while `gq-games-api` pins 4.0.1. Pin versions
  together.
- **MCP transport:** do not use Effect's MCP HTTP transport on Workers (it keeps
  sessions in memory); use the stateless `createMcpHandler` from `agents`.
- **Testing:** `@cloudflare/vitest-plugin` expects Wrangler-style config, while
  house tests spawn `alchemy dev`. Whether local inbound-mail testing works
  under Alchemy is unverified.
