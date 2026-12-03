-- Edited in place until the first deploy (no control database exists yet).
-- Once deployed, never edit this file: add a new numbered migration instead.
ALTER TABLE inboxes ADD COLUMN over_quota INTEGER NOT NULL DEFAULT 0 CHECK (over_quota IN (0, 1));
ALTER TABLE inboxes ADD COLUMN quota_revision INTEGER NOT NULL DEFAULT 0;
