-- Service-wide retention (ADR 0010, #67): the control-plane retention job's
-- reads, bounded by these partial indexes. Each holds only rows still waiting
-- for the job, so a row leaves its index once anonymised or deleted.

-- Deleted principals whose name or description is still there.
CREATE INDEX principals_to_anonymise ON principals(deleted_at)
  WHERE deleted_at IS NOT NULL AND (name <> '' OR description IS NOT NULL);

-- Credentials by the time they ended (revoked or expired, whichever came
-- first) whose label or hash is still there. The job's query repeats this
-- expression exactly, so SQLite can use the index.
CREATE INDEX credentials_to_anonymise ON credentials(min(coalesce(revoked_at, expires_at), expires_at))
  WHERE label IS NOT NULL OR token_hash <> zeroblob(32);

-- Raw keys the reconciliation sweep gave up on: kept past the sweep window
-- for the orphaned raw mail step, oldest attempt first.
CREATE INDEX reconciliation_attempts_capped ON reconciliation_attempts(last_attempt_at) WHERE limit_reported = 1;
