# 0005 — Ingestion: hand-off, duplicate detection and limits

**Status:** accepted (2026-12-01), confirmed by
[spike 0001](../spikes/0001-mail-domain.md) (redelivery) and
[spike 0003](../spikes/0003-ingestion-memory-and-idempotency.md) (memory,
limits, duplicate key; amended 2026-12-02). Size cap and quota mechanism
settled in the Ingestion grilling (2026-12-02).

## Context

Email Routing can call the `email()` handler again for a recipient that already
succeeded, for example when a multi-recipient message partly fails. The docs
say: senders can omit or reuse `Message-ID`, and "do not use a hash of
`message.raw` as a fallback: transit headers such as `Received` can change
between attempts" ([email handler, Handle redelivery](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#handle-redelivery)).
`ctx.waitUntil()` in the handler can delay the SMTP reply and cause retries.
Inbound messages can be up to 25 MiB; an isolate has 128 MB of memory.

## Decision

**In `email()` (before any write):**
0. **Amended by the go-live spec (#129, built in #134):** read the hold
   switch first, before the size cap, the lookup and the rate limit. While
   an operator holds mail (`hold_mail` in the one-row `service_settings`
   table in D1, flipped with `wrangler d1 execute`, never by a deploy),
   `email()` logs `email.held` and throws, so every sender gets
   `421 4.3.0` and retries; nothing is stored or rejected. A failed read
   throws too. The flag costs one indexed D1 read per mail; a held mail
   costs a second, the address lookup that names its inbox in the log. Runbook: [hold-mail.md](../runbooks/hold-mail.md).
1. Normalise `message.to`, look up the inbox in D1. Unknown, paused or deleted
   → `setReject()` with one generic reason.
2. Check the sender policy that can be decided from the envelope and headers
   (ADR 0007), **one global size cap** (lower than 25 MiB, checked against
   `rawSize` before the inbox lookup, so the reply does not reveal whether an
   address exists) and a per-inbox rate limit. A Worker can produce only two
   SMTP outcomes (spike 0003): `setReject()` → permanent 5xx (`555 5.7.1`),
   and a throw or any kill → `421 4.3.0`. Oversize and policy →
   `setReject()`. Over storage quota or rate limit → throw, so the sender
   retries. **Amended by spike 0004:** a sender-policy failure is never an
   SMTP outcome. It is decided after storage, in the consumer, and the message
   is **quarantined** (ADR 0007), so policy cannot be probed and legitimate
   senders are not bounced. Only oversize and unknown addresses are rejected.
   The rate limit is the Workers Rate Limiting binding, keyed by inbox, as a
   cheap first gate (it works in `email()` but is approximate: 9 of 10 passed
   a 5-per-10 s limit); exact counters live in the inbox's Durable Object.
   **Quarantined mail has its own budget**, separate from the inbox quota, so
   an anonymous sender cannot fill the quota and defer allowlisted mail (what
   happens when it is full: see the grilling section below).
3. **Stream** the raw MIME to R2 (`message.raw` → `FixedLengthStream(rawSize)`
   → `put`; `rawSize` equalled the bytes read in every delivery measured),
   enqueue a pointer, return. No `waitUntil`. If the R2 write or enqueue fails,
   throw so the sender retries. The handler has about **2 s of CPU**; a 24 MiB
   message uses up to 0.5 s.
   (amended 2026-12-02, #13) If the enqueue fails, try to delete that raw
   object before rethrowing so a later sweep does not recover a second copy
   alongside the sender's retry. Log a failed deletion.

**Duplicate detection:** the key is a SHA-256, scoped to the inbox, over:
- the envelope sender (lower-cased; `<>` is the empty string);
- an **allowlist** of top-level fields, every occurrence in order: `From`,
  `Sender`, `Reply-To`, `To`, `Cc`, `Date`, `Message-ID`, `In-Reply-To`,
  `References`, `Subject`, `Content-Type`, `Content-Transfer-Encoding` and
  `Resent-From/Date/Message-ID/To/Cc`. Values are normalised as in DKIM
  "relaxed" (unfolded, whitespace runs collapsed, trimmed);
- a separate body hash after DKIM "simple" canonicalisation (every line ending
  becomes CRLF, trailing empty lines dropped), computed in chunks without
  copying the body.

Everything else is ignored. That covers transit headers (`Received`,
`Received-SPF`, `ARC-*`, `Authentication-Results`, `DKIM-Signature`) and every
provider header. Spike 0001 showed raw bytes change on every redelivery while
the body and originator headers stay identical. A deliberate resend
(`Resent-*`) is not flagged; an 8-bit body and its quoted-printable downgrade
are not matched (an accepted miss). A matching key
**flags** the new message as a probable duplicate; it is never silently
dropped, so a forged or reused Message-ID cannot suppress real mail.

**Queue consumer:** processes **one message at a time** (batch size 1), with
no `max_concurrency` cap for now. It has 30 s of CPU, and one isolate parsed
two 24 MiB messages at once (spike 0003). It checks the inbox is still active
before writing, so in-flight mail cannot repopulate a deleted inbox. It parses
with postal-mime from one `ArrayBuffer` (no copies), with explicit limits
(nesting 50, headers 512 KiB, 500 parts, `message/rfc822` depth 3). A message
over a limit is stored raw and marked unparsed, not retried. Failures retry,
then go to a dead-letter queue. An out-of-memory kill skips our retry delay,
so the 4 attempts take seconds.

**Safety nets:** a scheduled reconciliation sweep compares recent R2 objects
with each active inbox's index to catch accepted mail that never got stored.
The Operations unit owns the alert on dead-letter queue depth: a Monitor on
the platform's dead-letter writes (ADR 0011).

**Address reuse:** deleted addresses stay as tombstones in D1 and cannot be
provisioned again, so a new owner never receives a previous owner's mail.

## Consequences

- Agents may see a message flagged as a possible duplicate and must handle it.
- **Large mail fails transiently in `email()`.** Isolate memory is shared by
  concurrent invocations; near 24 MiB, first attempts often died (reported as
  `exceededCpu` at about 10 ms CPU), and one out-of-memory kill took other
  invocations in the same isolate with it. Every message was stored on a retry
  (within 2 minutes). Monitor `email` outcomes by rate.
- (Amended 2026-12-02, #15.) A kill can leave an R2 object with no queue pointer. The reconciliation sweep
  can enqueue that object with the same id. If an SMTP retry creates a second
  raw object, it has its own id and can be flagged as a probable duplicate.
- Tests: `test/duplicate-key.test.ts`, `test/parse.test.ts`.
- **Size cap evidence (spike 0004):** 8 sequential messages each of 10 MiB and
  15 MiB had no failed first attempts, against 7 of 8 near 24 MiB in spike
  0003. A cap of 15 MiB or less looks safe for sequential mail; concurrent load
  is untested.

## Ingestion grilling (2026-12-02)

- **Message identity and delivery order.** `email()` assigns a UUIDv7 and
  writes raw MIME to `<inboxId>/<messageId>/raw.eml`. The queue consumer uses
  the id in that key, so retrying the pointer keeps the same id. UUIDs generated
  in one Worker isolate increase even within a millisecond. Across isolates,
  UUID ordering uses the timestamp. The inbox DO assigns the delivery sequence
  from a persistent counter in the transaction that stores and indexes the
  message. A replay keeps the existing sequence.
- **Size cap: 15 MiB** of raw MIME (about 11 MiB of base64 attachments),
  checked against `rawSize` before the lookup, `setReject("Message too
  large")`. It is a config value, so go-live load testing can lower it without
  a code change.
- **Storage quota mechanism.** The inbox's Durable Object keeps exact byte and
  message counters for delivered mail. When the consumer pushes an inbox over
  quota, it writes a quota state on the inbox's `inboxes` row in D1; `email()`
  already reads that row in its lookup, so it throws (`421 4.3.0`) while the
  state is set, at no extra cost. The state clears when usage drops below the
  quota (for example after retention deletes mail). Values are placeholders in
  config until step 6 (feature 12).
  Considered: a DO call from `email()` (exact, but adds latency to every SMTP
  reply) and checking only in the consumer (too late: the sender already got
  `250`).
  (Amended 2026-12-02, #11.) Whoever changed usage publishes the state: the
  consumer after ingest, and the provisioning RPC after a release. Each state
  carries a revision from the DO, and D1 applies it only if newer, so
  concurrent or replayed writers cannot install a stale state. A failed D1
  write is retried by the queue (a replayed pointer republishes without
  counting again); a policy RPC that throws has already been applied and is
  safe to call again. Clearing needs a writer too: the scheduled job
  recomputes and publishes the state for inboxes marked over quota, which also
  covers a quota raised in config.
- **Quarantine budget full:** evict non-releasable quarantine first, then
  stub; see ADR 0007.
- **Probable duplicates across states:** for delivered mail, `duplicate_of`
  points only at delivered messages, so it never reveals a quarantined id;
  quarantined mail may point at any message; a release recomputes it.
- **Inbox inactive in flight:** for a deleted (or missing) inbox the consumer
  deletes the raw object (and any attachment objects) and acks, so a deleted
  inbox keeps no orphans. For a paused inbox it acks without deleting: the
  mail was accepted, so it stays in R2 and the reconciliation sweep stores it
  within seven days of the inbox becoming active again (amended 2026-12-02,
  archive PR #17 review). The
  consumer checks once, before parsing, so mail already past that check can
  still write objects; deleting an inbox (unit 01) must therefore sweep the
  inbox's whole R2 prefix after marking it inactive (amended 2026-12-02,
  #10).
- **Safety nets are in the Ingestion unit** (amended 2026-12-02, #13). Each
  sweep lists the UUIDv7 message prefixes of active inboxes, starting seven
  days back and stopping at one hour before the scheduled time. It checks all
  candidates with one DO call per inbox and heads only missing messages. It
  re-enqueues raw objects uploaded over an hour ago that have valid envelope
  and received time metadata. Replays use the same message id and are
  idempotent. D1 reserves up to three re-enqueues per raw key, at least an
  hour apart, so a backed-up queue cannot use them all up at once, and records
  when the cap (or unusable metadata) was logged; records older than the
  window are pruned, except those at the cap (amended 2026-12-08, #67): they
  mark orphaned raw mail, which the control-plane retention job deletes with
  its record 14 days after arrival unless the inbox stored the message after
  all (ADR 0010). Failed sends release their reservation when D1 is
  available. A kill between reservation and send can consume an attempt. The
  cron runs every 15 minutes (mail is only swept after an hour).
- **Scheduled run** (amended 2026-12-02, #14). One cron run does three jobs,
  each isolated per inbox, in this order: the quota refresh (one DO call per
  inbox marked over quota, plus a D1 write only when its state changed), the
  sweep (about two subrequests per active inbox) and quarantine expiry (one
  DO call per active inbox; at most 50 messages per inbox per run, oldest
  first, so a full 500-message budget drains in about 2.5 hours; amended
  2026-12-10, #133, from 2,000 and 10 hours). Expiry
  only writes stubs; each inbox's cleanup alarm deletes their R2 content, so
  a spam wave expiring 30 days later cannot use up the run's subrequests. The
  refresh goes first because it is what lets a blocked inbox accept mail
  again. About three subrequests per active inbox means one run covers some
  thousands of active inboxes; beyond that the jobs must be split across runs
  or Workers. Check on the first
  deploy that R2 returns delimited prefixes as workerd does (the code accepts
  them with or without the trailing slash).
  Amended 2026-12-08 (#66, ADR 0010): quarantine expiry is now the first step
  of one maintenance call per active or paused inbox, which in the same
  transaction deletes mail past the inbox's retention period (at most 200
  messages per run, oldest first) and returns the quota state, which the run
  publishes as the consumer does (revision-guarded). Still one DO call per
  inbox, plus a D1 write only when the quota state changed.
  The sweep also retries recent dead-lettered mail. The DLQ consumer keeps
  recording to D1, and alerting on DLQ depth and `email` outcome rates is the
  Operations unit's responsibility (feature 13), including failures outside the sweep window.
- **Per-inbox rate limit:** Alchemy now has a `Cloudflare.RateLimit` binding,
  so the first gate lives in the stack (spike 0004 used Wrangler because the
  binding was missing then).

## Provisioning and identity grilling (2026-12-03)

- **Resume catches up; pause does not drain.** Mail accepted just before a
  pause stays in R2, and the sweep skips paused inboxes and looks back only
  seven days, so a long pause would lose it (spike 0005, question 5). Resuming
  records a one-off catch-up window for the inbox, from the pause time minus
  the sweep window; the next scheduled sweep covers that window for the inbox,
  then clears it. Only mail accepted before the pause can be missing, since a
  paused inbox rejects new mail. Resume stays a cheap D1 write and reuses the
  sweep's re-enqueue caps.
  Considered: draining the queue in `pauseInbox` (unbounded when the queue is
  backed up) and listing the whole prefix inside `resumeInbox` (grows with the
  inbox).
- **Paused inboxes in the scheduled run:** pausing stops intake only, so
  quarantine expiry and the quota refresh run for paused inboxes too; the
  sweep still skips them (the resume catch-up covers that).
- **The inbox DO has a provisioned marker.** Migrations run only in an
  explicit, idempotent `initialise()`, which `createInbox` calls after its D1
  batch and which writes the marker; every other method refuses while the
  marker is missing or says the inbox is being deleted. Without it, any stray
  call after `deleteAll()` recreated an empty, working inbox (spike 0005,
  question 10). The marker moves one way: not provisioned, provisioned,
  deleting. (Amended 2026-12-16, ADR 0017: a provisioned inbox also applies
  pending migrations on its first call after a deploy; the marker still
  gates it.)
- **Deleting an inbox** (a Workflow in the EU jurisdiction, instance id = the
  inbox id, so a repeated delete cannot start a second run):
  1. `deleteInbox`, in one D1 batch: status `deleted` and `deleted_at`, the
     address tombstoned, the inbox's grants deleted, an audit row; then it
     starts the Workflow.
  2. The DO is marked deleting and refuses writes.
  3. Sleep about 20 minutes, past any consumer that read the status before
     the delete.
  4. Delete the `<inboxId>/` prefix, re-listing each step and following
     `truncated` (pages were not full in spike 0005).
  5. `deleteAll()`, and the call returns once it is confirmed (amended
     2026-12-08, #58: a `ctx.abort()` straight after `deleteAll()` lost the
     unconfirmed deletion on the platform, so the purge never finished).
  6. Delete the inbox's reconciliation records; set `purged_at`.
  7. Sleep a day, sweep the prefix again, log anything found.

  The scheduled job starts the Workflow for any deleted inbox that has no
  `purged_at` and no running instance. Pausing first is not required.
- **Tombstones are never reclaimed**, not even by the organization that
  deleted the inbox. To stop anyone burning names they do not own into
  tombstones, each organization has a cap on inbox creates per day (config).
- **Abandoned creates** (settled while building, 2026-12-03). `createInbox`
  claims the address and inbox rows, then initialises the DO, then sets
  `provisioned_at` together with its `ok` audit row. An inbox without
  `provisioned_at` is hidden everywhere (`not_found`, not listed, mail
  refused, skipped by scheduled jobs) but holds its address and counts
  toward the limits; a retry with the same `requestId` finishes it. The
  scheduled run abandons one still unfinished a day after creation, through
  the same batch as `deleteInbox` (address tombstoned, audit row
  `abandonCreate` with caller `scheduled`), and the deletion Workflow purges
  it. A later retry of that create answers `invalid_state`; if it had already
  initialised the DO, it marks it deleting and purges it again first.

## Operations grilling (2026-12-08)

- **The purge also deletes the inbox's `dead_letters` rows and clears its
  purpose**, writes an erasure-ledger entry, and `getInbox` returns
  `purgedAt`, which is Banquinha's confirmation (ADR 0010).
- **Deadline:** purged from live storage within 2 days of `deleteInbox`. The
  scheduled run logs `inbox.deletion-overdue` at error level for a deleted
  inbox still without `purged_at` 6 hours after deletion; Issues alerts
  (ADR 0011).
- **Proof (#58):** "inbox deletion removes Durable Object data" holds only
  once a live check on the test stage passes: mail delivered, inbox deleted,
  then `purgedAt` set, the R2 prefix empty, the D1 rows gone and the object
  refusing as not provisioned.
- **Dead letters are kept 14 days**; the sweep's retries of recent dead
  letters fit inside that.
