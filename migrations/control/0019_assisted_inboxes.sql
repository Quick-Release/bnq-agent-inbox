-- The switch of an attended inbox's assistant (ADR 0020). A row is "on". Operator-owned
-- (scripts/attend-inbox.mjs --assistant): no RPC writes it. Off by default and after a release.
CREATE TABLE assisted_inboxes (
  inbox_id TEXT PRIMARY KEY REFERENCES attended_inboxes(inbox_id),
  -- Only mail that arrived from this moment on is ever read by a model.
  since INTEGER NOT NULL
);
