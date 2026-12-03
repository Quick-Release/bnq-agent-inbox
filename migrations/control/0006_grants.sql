-- Edited in place until the first deploy (no control database exists yet).
-- Once deployed, never edit this file: add a new numbered migration instead.
-- Grants (ADR 0006): which agent principal may reach which inbox, and how.
-- `scopes` is `read` or `read act` (`act` needs `read`). A grant joins a
-- principal and an inbox of the same organization, on an inbox that is
-- provisioned and not deleted; deleting the principal or the inbox removes
-- its grants in the same batch. The audit keeps who had which scopes.
CREATE TABLE grants (
  principal_id TEXT NOT NULL REFERENCES principals(id),
  inbox_id TEXT NOT NULL REFERENCES inboxes(id),
  scopes TEXT NOT NULL CHECK (scopes IN ('read', 'read act')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (principal_id, inbox_id)
);

CREATE INDEX grants_inbox ON grants(inbox_id, created_at);
