CREATE TABLE reconciliation_attempts (
  r2_key TEXT PRIMARY KEY NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts >= 0),
  limit_reported INTEGER NOT NULL DEFAULT 0 CHECK (limit_reported IN (0, 1))
);
