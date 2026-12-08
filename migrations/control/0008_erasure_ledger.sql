-- The erasure ledger (ADR 0010): what each erasure and each inbox purge
-- removed, ids only, so that a restore from recovery copies can remove it
-- again. Never an address: a by-sender erasure stores the ids it resolved to.
-- `message_ids` is a JSON array of message ids, empty for an `inbox` entry.
-- Pruned by the scheduled run past its period (config).
CREATE TABLE erasure_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  organization_id TEXT NOT NULL,
  inbox_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'inbox')),
  message_ids TEXT NOT NULL CHECK (json_valid(message_ids) AND json_type(message_ids) = 'array')
);

CREATE INDEX erasure_ledger_at ON erasure_ledger(at);
