-- Edited in place until the first deploy (no control database exists yet).
-- Once deployed, never edit this file: add a new numbered migration instead.
-- Re-enqueues by the reconciliation sweep (ADR 0005): capped per raw key and
-- spaced at least an hour apart; rows older than the sweep window are pruned.
CREATE TABLE reconciliation_attempts (
  r2_key TEXT PRIMARY KEY NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts >= 0),
  last_attempt_at INTEGER NOT NULL,
  limit_reported INTEGER NOT NULL DEFAULT 0 CHECK (limit_reported IN (0, 1)),
  invalid_reported INTEGER NOT NULL DEFAULT 0 CHECK (invalid_reported IN (0, 1))
);
CREATE INDEX reconciliation_attempts_last_attempt ON reconciliation_attempts(last_attempt_at);
