# 0014 — Feed items are a second message source, trusted by subscription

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
