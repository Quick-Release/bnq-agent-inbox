-- The erasure ledger's `allowlist` kind (#135, ADR 0010): a by-sender erasure
-- also replaces that address with `<erased>` in the inbox's allowlist history,
-- and the entry records where, so a Durable Object restore can do it again.
-- `entries` is a JSON array of `[changeId, position]` pairs, never the
-- address; empty for the other kinds, as `message_ids` is for these.
--
-- SQLite cannot widen a CHECK in place, so the table is rebuilt. Nothing
-- references it, and the rebuild keeps every row and its id.
CREATE TABLE erasure_ledger_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  organization_id TEXT NOT NULL,
  inbox_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'inbox', 'allowlist')),
  message_ids TEXT NOT NULL CHECK (json_valid(message_ids) AND json_type(message_ids) = 'array'),
  entries TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(entries) AND json_type(entries) = 'array')
);

INSERT INTO erasure_ledger_new (id, at, organization_id, inbox_id, kind, message_ids)
  SELECT id, at, organization_id, inbox_id, kind, message_ids FROM erasure_ledger;

DROP TABLE erasure_ledger;

ALTER TABLE erasure_ledger_new RENAME TO erasure_ledger;

CREATE INDEX erasure_ledger_at ON erasure_ledger(at);
