-- Edited in place until the first deploy (no control database exists yet).
-- Once deployed, never edit this file: add a new numbered migration instead.
-- Control-plane audit (ADR 0004): one row per provisioning call, refusals and
-- validation failures included. Context fields are null when the call's
-- context did not carry a valid value for them. `details` holds per-method
-- JSON: lengths, counts and key ids, never purpose text, a token or a hash.
CREATE TABLE control_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  organization_id TEXT,
  actor_user_id TEXT,
  actor_role TEXT,
  impersonating INTEGER CHECK (impersonating IN (0, 1)),
  caller TEXT NOT NULL,
  request_id TEXT,
  trace_id TEXT,
  correlation_id TEXT,
  method TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  outcome TEXT NOT NULL,
  details TEXT
);

CREATE INDEX control_audit_organization ON control_audit(organization_id, at);
