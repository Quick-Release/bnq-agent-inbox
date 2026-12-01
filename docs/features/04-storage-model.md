# 04 — Storage model (D1 + Durable Objects + R2)

**Status:** split decided in [ADR 0002](../adr/0002-storage-split-d1-do-r2.md); schemas not designed

## What it must do

- **D1 (`control`):** inbox registry, addresses and tombstones, agent
  principals, grants and credential hashes, control-plane audit, quotas.
- **`InboxDO` (one SQLite Durable Object per inbox, always via the EU
  namespace):** messages, attachment index, threads, state and labels,
  decision log and inbox activity audit, duplicate keys, FTS5 index.
- **R2 (`mail`):** raw MIME and attachment bytes under `<inboxId>/`, so an
  inbox is easy to purge.

Stored in the EU (D1, R2, DO and Queues); processing is not restricted
(ADR 0002).

## Open questions

- D1 and Durable Object SQLite limits (database size, row size, query time).
- Full-text search: **FTS5 is available in DO SQLite**
  ([SQL storage docs](https://developers.cloudflare.com/durable-objects/api/sql-storage/)).
  Design the FTS tables and tokenizer; avoid `LIKE` search (50-byte pattern
  limit).
- Query layer is decided (`@effect/sql-d1`, `@effect/sql-sqlite-do`; ADR 0003).
  DO SQLite migrations: `SqliteMigrator` from `@effect/sql-sqlite-do`; when
  does each object run it?
- R2 key layout (`<inbox-id>/<message-id>/raw.eml`?) and whether to encrypt
  objects.
- Are message IDs ULIDs or UUIDv7 (sortable for cursors)?

## Start from

- D1 limits: https://developers.cloudflare.com/d1/platform/limits/
- DO SQL storage (FTS5): https://developers.cloudflare.com/durable-objects/api/sql-storage/
- DO data location (jurisdictions): https://developers.cloudflare.com/durable-objects/reference/data-location/
- R2 Workers API: https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
