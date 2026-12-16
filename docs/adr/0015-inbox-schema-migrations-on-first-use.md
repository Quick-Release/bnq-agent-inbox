# 0015 — Inbox Durable Objects run pending schema migrations on first use

**Status:** accepted (2026-12-16), from the grilling of
[rss-feed-subscriptions.md](../research/rss-feed-subscriptions.md). Changes one
rule of ADR 0005.

ADR 0005 runs inbox DO migrations only in `initialise()`, at inbox creation, so
a new migration never reaches an inbox that already exists. Production holds
inboxes (the pilot and the custom-mail-domain inboxes) whose addresses cannot
be reused once tombstoned, so "recreate the inbox" is not a way to give them a
new schema. Feed items (ADR 0014) are the first change that needs new columns
in existing inboxes, and every later schema change will need the same.

From now on, a **provisioned** inbox DO applies any pending numbered
migrations on its first call after a deploy, before doing anything else. The
provisioned marker still gates it: an inbox that is not provisioned or is being
deleted refuses as before and is never migrated, so a stray call still cannot
recreate an empty, working inbox (the reason `initialise()` exists, spike
0005, question 10). `initialise()` stays the only way to provision.

## Considered options

- **Feeds only on inboxes created after the change:** existing organizations
  would have to delete inboxes and lose their addresses to tombstones.
- **Migrate from the cron's per-inbox maintenance call:** leaves a window after
  each deploy in which new code meets an old schema; first use closes it.
