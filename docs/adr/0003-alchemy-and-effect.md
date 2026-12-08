# 0003 — Alchemy for infrastructure; Effect for HTTP, services, SQL and schemas

**Status:** accepted (2026-12-01). Revised the same day after review: Hono was
replaced by Effect's `HttpApi`. Friction list checked in
[spike 0002](../spikes/0002-walking-skeleton.md) (2026-12-02).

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
  `toStandardJSONSchemaV1`, so no Zod adapter should be needed (Zod still
  ships in the bundle through `agents` and the MCP SDK). **Checked in step 9**
  (2026-12-04, a local run against `@modelcontextprotocol/server` 2.4.0,
  [mcp-interface.md](../research/mcp-interface.md) §4): it works only as
  `toStandardJSONSchemaV1(toStandardSchemaV1(s))`; `toStandardJSONSchemaV1`
  alone makes every tool call fail. Use `Schema.optionalKey`, not
  `Schema.optional`, in tool schemas: `optional` advertises `null` but
  rejects it. Spike 0006 repeats the check inside the repo.

## Known friction (2026-12-01 review, results from spike 0002)

- **Secrets in Alchemy state (confirmed):** a `Config.Redacted` binding is
  written in plaintext, twice, to `.alchemy/state/…/<Worker>.json` (mode 664).
  Removing the binding removes it from state. Before production: either a
  protected state store (chosen too, ADR 0012), or keep runtime secrets out of Alchemy entirely
  (`wrangler secret put` or Secrets Store bindings). **Decided in
  [ADR 0008](0008-runtime-secrets-in-secrets-store.md):** Secrets Store,
  bound by reference; the stack refuses secret values.
- **Email Routing teardown (confirmed in source):** destroying `Email.Routing`
  disables routing for the whole zone, so zone routing stays **outside** the
  stack. `Email.CatchAll` is safe inside it: on destroy it restores the
  catch-all to its state before Alchemy managed it.
- **Jurisdiction gaps: closed** in 2.0.0-beta.87. D1, R2 and Queues take
  `jurisdiction`, and the Effect-native DO handle has `.jurisdiction()`.
- **`@effect/sql-d1`:** no transactions (it dies rather than fails), and all
  errors are `UnknownError` (Effect's `UniqueViolation` reason exists but this
  driver never produces it). Match the D1 message at `error.reason.cause`.
  `batch` is atomic (spike 0002: no orphan rows after a conflict).
- **`@effect/sql-sqlite-do`:** transactions need `ctx.storage`, and
  multi-statement invariants must run in `withTransaction`.
- **Versions:** these modules are marked unstable; Alchemy is beta. Pinned
  exactly: `alchemy`/`@alchemy.run/cloudflare` 2.0.0-beta.87 and every
  `effect`/`@effect/*` package at 4.1.7. Upgrade them together.
- **MCP transport:** do not use Effect's MCP HTTP transport on Workers (it keeps
  sessions in memory); use the stateless `createMcpHandler` from `agents`.
- **Testing (resolved):** `wrangler.test.jsonc` mirrors the stack's bindings
  for `@cloudflare/vitest-plugin` (as in `gq-poirot`); it is never deployed.
  `email()` and `queue()` are tested by calling the handlers with a fake
  message and `createMessageBatch`. Local workerd has no DO jurisdictions, so
  the test config sets `LOCAL_TEST=1`. Keep the plugin current: its workerd
  must support the compatibility date.
