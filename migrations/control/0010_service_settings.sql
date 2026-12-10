-- Service-wide settings an operator flips at runtime, without a deploy (#134).
-- One row, created here; Alchemy only applies migrations and never touches the
-- row afterwards, so no later deploy resets a setting.
--
-- hold_mail: when 1, `email()` throws before any other step, so Email Routing
-- answers `421 4.3.0` and senders retry; nothing is stored or bounced. Flipped
-- with `wrangler d1 execute` (docs/runbooks/hold-mail.md).
CREATE TABLE service_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  hold_mail INTEGER NOT NULL DEFAULT 0 CHECK (hold_mail IN (0, 1))
);

INSERT INTO service_settings (id) VALUES (1);
