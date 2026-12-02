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

## Settled in the Ingestion grilling (2026-12-02)

- **Message ids** are UUIDv7, assigned in `email()`. The order agents see is a
  separate **delivery sequence**: a monotonic integer the inbox DO assigns at
  delivery or release (the cursor in 08 builds on it).
- **R2 layout:** `<inboxId>/<messageId>/raw.eml` and
  `<inboxId>/<messageId>/att/<n>`; a message and an inbox are each one prefix.
  Encryption stays a step 6 decision.
- **Attachments** are one R2 object each under `att/<n>`, written before
  the DO row. Size and SHA-256 describe the stored bytes, which are the
  decoded part, except calendar parts: postal-mime stores those as UTF-8 with
  LF line endings, so their hash does not match the original part (#10).
- **Body text** lives in the DO as derived text (raw values, cleaned when
  read) up to 1 MiB, with a `text_truncated` flag; HTML is not stored apart
  from the raw MIME.
- **Full-text index:** `unicode61 remove_diacritics 2`; columns subject, body
  (first 256 KiB), author address and display name, attachment filenames, all
  cleaned; delivered mail only.
- **Sender policy, counters, quarantine state** live in the inbox DO (ADR
  0007); the quota state that `email()` reads is on the D1 `inboxes` row (ADR
  0005).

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
