-- The empty domain preserves each stage's original MAIL_DOMAIN addresses.
-- Registered domains and recipient approvals are operator-owned; no RPC can
-- claim a domain or transfer it to a different organization (ADR 0013).
CREATE TABLE mail_domains (
  domain TEXT PRIMARY KEY CHECK (domain = lower(domain) AND instr(domain, '.') > 0 AND instr(domain, '@') = 0),
  organization_id TEXT NOT NULL UNIQUE,
  zone_id TEXT NOT NULL,
  verified_at INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1))
);

CREATE TABLE mail_domain_recipients (
  domain TEXT NOT NULL REFERENCES mail_domains(domain),
  local_part TEXT NOT NULL CHECK (local_part = lower(local_part)),
  approved_at INTEGER NOT NULL,
  PRIMARY KEY (domain, local_part)
);

CREATE TABLE addresses_domain_scoped (
  domain TEXT NOT NULL DEFAULT '',
  local_part TEXT NOT NULL,
  inbox_id TEXT NOT NULL UNIQUE REFERENCES inboxes(id),
  tombstoned_at INTEGER,
  PRIMARY KEY (domain, local_part)
);
INSERT INTO addresses_domain_scoped (local_part, inbox_id, tombstoned_at)
SELECT local_part, inbox_id, tombstoned_at FROM addresses;
DROP TABLE addresses;
ALTER TABLE addresses_domain_scoped RENAME TO addresses;

CREATE TRIGGER mail_domains_identity_immutable
BEFORE UPDATE OF domain, organization_id, zone_id ON mail_domains
WHEN NEW.domain != OLD.domain OR NEW.organization_id != OLD.organization_id OR NEW.zone_id != OLD.zone_id
BEGIN SELECT RAISE(ABORT, 'MAIL_DOMAIN_IDENTITY_IMMUTABLE'); END;

CREATE TRIGGER mail_domains_no_delete BEFORE DELETE ON mail_domains
BEGIN SELECT RAISE(ABORT, 'MAIL_DOMAIN_IDENTITY_IMMUTABLE'); END;

CREATE TRIGGER addresses_identity_immutable
BEFORE UPDATE OF domain, local_part, inbox_id ON addresses
WHEN NEW.domain != OLD.domain OR NEW.local_part != OLD.local_part OR NEW.inbox_id != OLD.inbox_id
BEGIN SELECT RAISE(ABORT, 'ADDRESS_IDENTITY_IMMUTABLE'); END;

CREATE TRIGGER addresses_custom_domain_owner BEFORE INSERT ON addresses
WHEN NEW.domain != '' AND NOT EXISTS (
  SELECT 1 FROM mail_domains d
  JOIN mail_domain_recipients r ON r.domain = d.domain
  JOIN inboxes i ON i.id = NEW.inbox_id AND i.organization_id = d.organization_id
  WHERE d.domain = NEW.domain AND d.enabled = 1 AND r.local_part = NEW.local_part
)
BEGIN SELECT RAISE(ABORT, 'CUSTOM_DOMAIN_NOT_APPROVED'); END;

-- Changing an inbox's tenant must never bypass the domain's fixed ownership.
CREATE TRIGGER inboxes_custom_domain_owner BEFORE UPDATE OF organization_id ON inboxes
WHEN NEW.organization_id != OLD.organization_id AND EXISTS (
  SELECT 1 FROM addresses a WHERE a.inbox_id = OLD.id AND a.domain != ''
)
BEGIN SELECT RAISE(ABORT, 'MAIL_DOMAIN_IDENTITY_IMMUTABLE'); END;
