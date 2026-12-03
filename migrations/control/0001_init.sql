-- Edited in place until the first deploy (no control database exists yet).
-- Once deployed, never edit this file: add a new numbered migration instead.
-- Control plane (ADR 0002). Skeleton subset: inboxes, addresses, dead letters.
CREATE TABLE inboxes (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'deleted')),
  created_at INTEGER NOT NULL,
  -- Set while paused; cleared on resume.
  paused_at INTEGER,
  -- One-off catch-up for the next reconciliation sweep after a resume: list
  -- the inbox's mail from this time instead of the normal lookback, then
  -- clear it (ADR 0005, Provisioning and identity grilling).
  catch_up_from INTEGER
);

CREATE INDEX inboxes_organization ON inboxes(organization_id);

-- One row per local part ever provisioned. Deleted addresses keep their row
-- (tombstoned_at set) so they can never be provisioned again (ADR 0005).
CREATE TABLE addresses (
  local_part TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES inboxes(id),
  tombstoned_at INTEGER
);

CREATE INDEX addresses_inbox ON addresses(inbox_id);

CREATE TABLE dead_letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  queue TEXT NOT NULL,
  body TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  received_at INTEGER NOT NULL
);
