# 04 — Storage model (D1 + Durable Objects + R2)

**Status:** split decided in [ADR 0002](../adr/0002-storage-split-d1-do-r2.md); schemas not designed

## What it must do

- **D1 (`control`):** inbox registry and addresses, credentials (hashes only),
  audit log, webhooks, quotas.
- **`InboxDO` (one SQLite Durable Object per inbox):** messages (metadata and
  text body), attachment index, threads, message state and labels, claims,
  decision log.
- **R2 (`mail`):** raw MIME and attachment bytes under `<inboxId>/`, so an
  inbox is easy to purge.

All in the EU.

## Open questions

- D1 and Durable Object SQLite limits (database size, row size, query time).
- Full-text search: **FTS5 is available in DO SQLite**
  ([SQL storage docs](https://developers.cloudflare.com/durable-objects/api/sql-storage/)).
  Design the FTS tables and tokenizer; avoid `LIKE` search (50-byte pattern
  limit).
- Query layer is decided (`@effect/sql-d1`, `@effect/sql-sqlite-do`; ADR 0003).
  DO SQLite migrations: how are they run and versioned per object?
- Does the ingest dedupe table live in D1 or in the DO?
- R2 key layout (`<inbox-id>/<message-id>/raw.eml`?) and whether to encrypt
  objects.
- Are message IDs ULIDs or UUIDv7 (sortable for cursors)?

## Start from

- D1 limits: https://developers.cloudflare.com/d1/platform/limits/
- D1 SQL and FTS5: https://developers.cloudflare.com/d1/sql-api/sql-statements/
- D1 migrations: https://developers.cloudflare.com/d1/reference/migrations/
- R2 Workers API: https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
