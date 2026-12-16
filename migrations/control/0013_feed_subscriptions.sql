-- Feed subscriptions (ADR 0014, #196): the feeds an inbox follows, added and
-- removed only by Banquinha. `url` is normalised (`src/feed-url.ts`) and
-- unique among an inbox's live subscriptions; `created_request_id` makes the
-- add idempotent per (organization, request id). A removal only sets
-- `removed_at`, so a late retry of its add finds it and adds nothing; the
-- scheduled run deletes such rows after
-- `retentionLimits.servicePeriodsDays.removedFeedSubscriptions`. Deleting the
-- inbox deletes its rows in the same batch, and an add inserts only while the
-- inbox is active, so a deleted inbox never gets one back.
--
-- The fetcher's columns: `next_fetch_at` (due at once on add), the last
-- response's validators (`etag`, `last_modified`), the failure counters
-- (`consecutive_failures`, `first_failure_at`), the last fetch and error,
-- `moved_to` while `moved`, and the items stored on `items_day` (a UTC day,
-- `YYYY-MM-DD`). `created_by` is the acting user who added it.
CREATE TABLE feed_subscriptions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  inbox_id TEXT NOT NULL REFERENCES inboxes(id),
  url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'failing', 'disabled', 'gone', 'moved')),
  next_fetch_at INTEGER NOT NULL,
  etag TEXT,
  last_modified TEXT,
  last_fetched_at INTEGER,
  last_success_at INTEGER,
  last_error TEXT CHECK (last_error IS NULL OR last_error IN (
    'timeout', 'network_error', 'http_status', 'too_large', 'too_many_entries', 'invalid_feed',
    'url_refused', 'redirect_refused', 'too_many_redirects', 'platform_refused', 'rate_limited'
  )),
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  first_failure_at INTEGER,
  moved_to TEXT,
  items_day TEXT,
  items_today INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_request_id TEXT NOT NULL,
  removed_at INTEGER,
  UNIQUE (organization_id, created_request_id)
);

CREATE UNIQUE INDEX feed_subscriptions_live_url ON feed_subscriptions(inbox_id, url) WHERE removed_at IS NULL;
CREATE INDEX feed_subscriptions_inbox ON feed_subscriptions(inbox_id, created_at);
-- The scheduled run's due selection: live subscriptions whose status is still fetched.
CREATE INDEX feed_subscriptions_due ON feed_subscriptions(next_fetch_at) WHERE status IN ('active', 'failing') AND removed_at IS NULL;
-- The control-plane retention job's read: removed rows only.
CREATE INDEX feed_subscriptions_removed ON feed_subscriptions(removed_at) WHERE removed_at IS NOT NULL;
