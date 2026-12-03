-- Edited in place until the first deploy (no control database exists yet).
-- Once deployed, never edit this file: add a new numbered migration instead.
-- Control plane (ADR 0002). Skeleton subset: inboxes, addresses, dead letters.
CREATE TABLE inboxes (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'deleted')),
  -- Organization-written (ADR 0004): cleaned, 1 to 500 characters. The audit
  -- keeps its length only.
  purpose TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- Makes createInbox idempotent per organization (ADR 0004).
  created_request_id TEXT NOT NULL,
  -- Set once the inbox's Durable Object is initialised, after the batch that
  -- claimed the address. Until then the inbox is hidden: not shown, mail
  -- refused, skipped by the scheduled run; a createInbox retry with the same
  -- request id finishes it (ADR 0005). One left unfinished for a day is
  -- abandoned: the scheduled run deletes it as deleteInbox would.
  provisioned_at INTEGER,
  deleted_at INTEGER,
  -- Set by the deletion Workflow once the inbox's mail, Durable Object and
  -- reconciliation records are gone (ADR 0005). A deleted inbox without it
  -- has its Workflow (re)started by the scheduled run.
  purged_at INTEGER,
  -- Set while paused; cleared on resume.
  paused_at INTEGER,
  -- One-off catch-up for the next reconciliation sweep after a resume: list
  -- the inbox's mail from this time instead of the normal lookback, then
  -- clear it (ADR 0005, Provisioning and identity grilling).
  catch_up_from INTEGER
);

CREATE UNIQUE INDEX inboxes_created_request ON inboxes(organization_id, created_request_id);
CREATE INDEX inboxes_organization ON inboxes(organization_id, created_at, id);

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
