-- One private connection (ADR 0014). Approval replaces the previous session.
CREATE TABLE dot_oauth (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  binding TEXT NOT NULL,
  code_hash TEXT,
  challenge TEXT,
  access_hash TEXT,
  access_until INTEGER,
  refresh_hash TEXT,
  expires_at INTEGER NOT NULL
);
