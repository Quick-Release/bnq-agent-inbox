-- The `delete` scope (ADR 0018, ticket #213): a grant's stored scopes gain
-- `read act delete`. `delete` comes only with both `read` and `act`, so the
-- closed value stays three strings, `read` first.
--
-- SQLite cannot widen a CHECK in place, so the table is rebuilt, as 0011 and
-- 0012 did. Nothing references `grants` (it is a child of `principals` and
-- `inboxes`, never a parent), so dropping it breaks no foreign key; the
-- rebuild keeps every row, its scopes and its times.
CREATE TABLE grants_delete_scope (
  principal_id TEXT NOT NULL REFERENCES principals(id),
  inbox_id TEXT NOT NULL REFERENCES inboxes(id),
  scopes TEXT NOT NULL CHECK (scopes IN ('read', 'read act', 'read act delete')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (principal_id, inbox_id)
);

INSERT INTO grants_delete_scope (principal_id, inbox_id, scopes, created_at, updated_at)
  SELECT principal_id, inbox_id, scopes, created_at, updated_at FROM grants;

DROP TABLE grants;

ALTER TABLE grants_delete_scope RENAME TO grants;

CREATE INDEX grants_inbox ON grants(inbox_id, created_at);
