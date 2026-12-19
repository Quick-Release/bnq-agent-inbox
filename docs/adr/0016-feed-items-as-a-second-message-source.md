# 0016 — Feed items are a second message source, trusted by subscription

**Status:** accepted (2026-12-16), from the grilling of
[rss-feed-subscriptions.md](../research/rss-feed-subscriptions.md).

An inbox can follow RSS, Atom and JSON feeds. Each new entry is stored as its
own message in the inbox's `messages` table with `source: "feed_item"`, beside
mail (`source: "inbound_email"`), so list, feed, search, message state, labels,
decisions, retention and erasure by id work on it unchanged. It is **not**
dressed up as an RFC 5322 message pushed through the mail path: the sender
policy delivers only mail carrying Cloudflare's own `dmarc=pass`
(ADR 0007 rule 1), so a synthesized message would be quarantined unless we
forged that verdict, and agents would see an `auth` block for mail that was
never mailed.

Trust comes from the **feed subscription**, not from the sender policy: only
Banquinha adds or removes one (new `write` methods in the provisioning
contract, ADR 0004), and agents can only list them. A tricked agent able to
subscribe could make us fetch attacker URLs and fill the inbox with attacker
text. Feed items skip the sender policy and are never affected by it, but their
content stays untrusted: `trust` remains `untrusted_sender_content`, and only
`source` tells the two kinds apart (one client-visible change instead of two).

Consequences, settled in the same grilling:

- First subscribe delivers nothing already in the feed; later entries arrive.
- `addFeedSubscription` checks only the URL (HTTPS, public host name, none of
  our own domains) and fetches in the background; Banquinha reads the
  **feed subscription status** afterwards. The URL is re-checked on every
  redirect hop, because Cloudflare documents no private-address block for
  `fetch()`.
- A permanent redirect to another host pauses the subscription as `moved`
  until Banquinha adds the new URL; it would otherwise move trust to a host the
  organization never chose.
- Removing a subscription stops fetching; delivered items stay until their
  retention period ends. Erasure of feed items is by message id only; erasure
  by sender stays mail-only (author names are publisher free text).
- Limits are config values: 10 subscriptions per inbox, 60-minute default
  interval (floor 15, at least the feed's `ttl`, capped at 24 h), 2 MiB body,
  20 new items per fetch and 100 per subscription per day, 5 redirect hops,
  `failing` after 5 failures, `disabled` after 3 days, `gone` on 410.
  (Amended by [spike 0009](../spikes/0009-feed-parsing-and-private-fetch.md):
  the byte cap alone does not bound memory, since 2 MiB of 14,000 tiny items
  peaked near 90 MiB; a feed with more than about 1,000 entries is refused
  before parsing. Cloudflare's own refusals of private targets (`530`/1016,
  `403`/1002, `403`/1003) count as fetch failures, never as the feed host's
  answer; our URL checks stay, as that blocking is undocumented.)

(Amended 2026-12-16, #203: what building spec
[#195](https://github.com/Quick-Release/bnq-agent-inbox/issues/195) settled,
tickets #196–#202 and #204.)

- **One reason for every platform refusal.** The three Cloudflare codes share
  the error reason `platform_refused`; the code itself is only in the
  `feed.refused` log event, so the contract's closed list of reasons doesn't
  grow with Cloudflare's codes.
- **A timeout is a failed fetch, not a queue retry.** Timeouts, network
  errors, refused hops, platform refusals, caps and unexpected statuses all
  take one failure path: backoff, `failing` after 5, `disabled` after 3 days.
  The queue retries only a fetch our own code failed to finish
  (`feed.fetch-failed`, then the dead-letter queue).
- **Backoff and `Retry-After` are capped at 24 hours**
  (`feedLimits.maxBackoffHours`), so a hostile or broken header can't park a
  subscription for weeks.
- **`429` and `503` count as failures** (reason `rate_limited`): they honour
  `Retry-After` but still count towards `failing` and `disabled`, so a host
  that never stops refusing ends disabled.
- **Held-back items wait in the inbox** (owner decision 5 on PR #206,
  replacing "held-back items arrive only if the feed still lists them"). An
  entry past the per-fetch or per-day item cap, or past the storage quota, is
  recorded as seen and kept in `feed_held_items` with its JSON already at its
  message's R2 key; agents don't see it. Each later fetch, a `304` included,
  delivers the subscription's held items first, oldest first, while there is
  room, even if the feed no longer lists them. At most
  `feedLimits.heldItemsPerSubscription` (200) wait per subscription; past
  that the oldest are dropped, never delivered, with `feed.held-dropped`.
  Held items are not delivered usage, so they don't count towards the quota;
  the cap bounds them. A removed subscription's held items go when it is
  forgotten. Cloudflare Queues was considered and rejected: a message holds
  at most 128 KB, a delay at most 12 hours (the daily cap can need 24), and
  each redelivery counts as a retry towards the dead-letter queue.
- **Review fixes (PR #206).** The stored URL is checked against the URL
  rules again before each fetch, with our current hosts (a custom mail domain
  can be added after the subscription), and refused as `url_refused`. The
  consumer reads the subscription again after the fetch and delivers nothing
  if it was removed, paused or deleted meanwhile. A new item's R2 prefix is
  recorded for cleanup before its object is written, and storing or holding
  it cancels the record; dropped held items get a cleanup record in the
  transaction that drops them; so no object outlives a failed call.
  Reconciliation does not take a held item's object for missing mail. A held
  item keeps the feed URL it was fetched from. The boundary for new entries
  is the first successful fetch, not the add: an entry published in between
  is not delivered (the contract says so). Not changed: a duplicated queue
  message can fetch a subscription twice and the later result's schedule
  wins; seen keys and the daily cap still bound what is delivered.
- **Validators stay when items are held back by a cap**, since held items no
  longer depend on the feed listing them again. An over-quota postpone still
  clears them (`recordFetchPostponed`).
- **A removed subscription is kept one day as a tombstone**
  (`retentionLimits.servicePeriodsDays.removedFeedSubscriptions`), so a late
  retry of the add answers `invalid_state` instead of adding it back. The
  control-plane retention job then has the inbox forget its seen keys and
  deletes the row.
- **Our own domains are refused by exact host match only**: stage domains,
  agent hosts and custom mail domains, not their subdomains. Besides
  `localhost`, names under `.localhost`, `.local`, `.internal` and `.arpa` are
  refused as local names.
- **Probable duplicates compare a normalised link**: `http:` read as
  `https:`, `utm_*` parameters (any case) and the fragment dropped, the rest of
  the query kept. The item keeps its link as the feed gave it.
- **Feed dead letters alert through `ingest-trouble`.** The account is at its
  5-Monitor limit, so the existing Monitor also counts `feed.dlq-recorded`
  and e-mails the stage's alert addresses; the event is at error level, so
  Workers Issues e-mails it too. (Amended 2026-12-19: `health`, which
  replaced `ingest-trouble` (ADR 0011), counts it the same way.)

## Considered options

- **Synthesize mail and reuse the mail path:** rejected above.
- **An external RSS-to-email service pointed at the inbox:** works with no code,
  but DMARC then proves only the service's domain, busy feeds become digests,
  free plans add ads to the body, and a third party learns what the
  organization follows. Still available to any organization; not something we
  operate.
- **A separate `feed_items` table:** every read, search, retention and erasure
  query would need a join or a union.
- **WebSub push:** deferred; few blogs advertise a hub, polling is needed as a
  fallback anyway, and it adds a public unauthenticated endpoint.
