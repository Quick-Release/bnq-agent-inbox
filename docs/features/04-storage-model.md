# 04 — Storage model (D1 + R2)

**Status:** not researched

## What it must do

- **D1:** inboxes, messages (metadata and text body), attachments index,
  threads, per-agent message state (read, processed, labels), decisions log,
  credentials (hashes only), audit log.
- **R2:** raw MIME and attachment bytes, keyed so they are easy to delete per
  inbox.

## Open questions

- D1 limits: database size, row size, query time. One database or one per
  tenant?
- Full-text search over messages: D1 FTS5 support and its cost.
- Query layer: Drizzle, Kysely, or raw SQL? How are migrations run and
  reviewed?
- R2 key layout (`<inbox-id>/<message-id>/raw.eml`?) and whether to encrypt
  objects.
- Are message IDs ULIDs or UUIDv7 (sortable for cursors)?

## Start from

- D1 limits: https://developers.cloudflare.com/d1/platform/limits/
- D1 SQL and FTS5: https://developers.cloudflare.com/d1/sql-api/sql-statements/
- D1 migrations: https://developers.cloudflare.com/d1/reference/migrations/
- R2 Workers API: https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
