# 16 — Feed subscriptions

**Status:** implemented (spec
[#195](https://github.com/Quick-Release/bnq-agent-inbox/issues/195), tickets
#196–#204), not deployed. Research step 11:
[rss-feed-subscriptions.md](../research/rss-feed-subscriptions.md) and
[spike 0009](../spikes/0009-feed-parsing-and-private-fetch.md). Decisions:
[ADR 0014](../adr/0014-feed-items-as-a-second-message-source.md) (feed items
as a second message source, trusted by subscription) and
[ADR 0015](../adr/0015-inbox-schema-migrations-on-first-use.md) (inbox schema
migrations on first use). Vocabulary: `GLOSSARY.md`, section **Feeds**.

An inbox can follow RSS, Atom and JSON feeds. Each entry that appears after
the subscription was added arrives as a **feed item**: a delivered message
with `source: "feed_item"`, read, searched and acted on like mail.

## What is built

- **Subscriptions through Banquinha only:** `addFeedSubscription`,
  `listFeedSubscriptions`, `removeFeedSubscription` in the provisioning
  contract; statuses `active`, `failing`, `disabled`, `gone`, `moved`. What
  Banquinha builds is in the
  [handover](../handover/banquinha-integration.md#feed-subscriptions-can-follow-after-go-live).
- **Agents can only list them:** `GET /v1/inboxes/:inboxId/feed-subscriptions`
  and the MCP tool `list_feed_subscriptions` (read scope). `list_messages`
  and `messages_since` take an optional `source` filter.
- **Fetching:** the scheduled run queues due subscriptions on `feed-fetch`
  (with `feed-fetch-dlq`); the consumer fetches with conditional headers,
  manual redirects re-checked against the URL rules, a 2 MiB body cap and a
  1,000-entry cap, and backs off on failure. Limits are in `feed-limits.ts`.
- **Feed items:** title as subject, author as display name, text from the
  content (HTML converted), enclosures as metadata, a `feed` block instead of
  `auth`, probable duplicates flagged by link (scheme, `utm_*` parameters and fragment ignored). No backfill on subscribe.
- **Caps:** at most 20 items per fetch and 100 per subscription per day.
  Items past a cap or the storage quota are held in the inbox and delivered
  first by a later fetch with room; at most 200 wait per subscription.
- **Data protection:** kept like mail, erasable by id (not by sender),
  purged with the inbox; recorded in the
  [processing facts sheet](../data-protection/processing-facts-sheet.md) and
  the Art. 30 records. Log events in ADR 0011.

## Deferred

WebSub push, enclosure downloads, feed discovery from a web page,
authenticated feeds, and erasure by feed author or host (spec #195, Out of
Scope). No reminder issue yet.
