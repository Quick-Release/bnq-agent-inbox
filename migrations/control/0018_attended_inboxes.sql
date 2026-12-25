-- Attended inboxes (ADR 0019): people read and answer the inbox's mail in
-- Banquinha. Operator-owned, like custom domains (scripts/attend-inbox.mjs):
-- no RPC writes these. Both rows go with their inbox (deleteInbox).
CREATE TABLE attended_inboxes (
  inbox_id TEXT PRIMARY KEY REFERENCES inboxes(id),
  -- The display name on answers.
  sender_name TEXT NOT NULL CHECK (length(sender_name) BETWEEN 1 AND 60),
  attended_since INTEGER NOT NULL
);

-- Who is told, without any content, that mail is waiting.
CREATE TABLE attended_alert_recipients (
  inbox_id TEXT NOT NULL REFERENCES attended_inboxes(inbox_id),
  address TEXT NOT NULL CHECK (address = lower(address) AND instr(address, '@') > 1),
  PRIMARY KEY (inbox_id, address)
);
