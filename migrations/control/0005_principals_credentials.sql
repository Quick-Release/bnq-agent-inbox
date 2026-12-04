-- Edited in place until the first deploy (no control database exists yet).
-- Once deployed, never edit this file: add a new numbered migration instead.
-- Agent principals and their credentials (ADR 0006). A deleted principal
-- keeps its row for the audit. `created_request_id` makes createPrincipal
-- idempotent per organization (ADR 0004).
CREATE TABLE principals (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  created_at INTEGER NOT NULL,
  created_request_id TEXT NOT NULL,
  deleted_at INTEGER,
  UNIQUE (organization_id, created_request_id)
);

CREATE INDEX principals_organization ON principals(organization_id, deleted_at);
-- Pages of listPrincipals, and the creates-per-day count.
CREATE INDEX principals_organization_created ON principals(organization_id, created_at, id);

-- `key_id` is the token's public part; only SHA-256(token) is stored, never
-- the token. Revocation and expiry are checked on every request (no cache).
CREATE TABLE credentials (
  key_id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES principals(id),
  token_hash BLOB NOT NULL CHECK (length(token_hash) = 32),
  label TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_used_at INTEGER
);

CREATE INDEX credentials_principal ON credentials(principal_id, expires_at);
