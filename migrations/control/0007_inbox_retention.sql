-- The inbox's retention period in whole days (ADR 0010), the source of truth:
-- the scheduled run passes it to the inbox's maintenance call. Its bounds are
-- config (retention-limits.ts), checked by createInbox and updateInbox, so
-- only positivity is checked here. Existing inboxes take the default.
ALTER TABLE inboxes ADD COLUMN retention_days INTEGER NOT NULL DEFAULT 90 CHECK (retention_days > 0);
