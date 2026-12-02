# 0005 — Ingestion: hand-off, duplicate detection and limits

**Status:** accepted (2026-12-01), confirmed by
[spike 0001](../spikes/0001-mail-domain.md) (redelivery) and
[spike 0003](../spikes/0003-ingestion-memory-and-idempotency.md) (memory,
limits, duplicate key; amended 2026-12-02). The global size cap value is still
open.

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
   an anonymous sender cannot fill the quota and defer allowlisted mail. What
   happens when that budget is full is open (Ingestion grilling).
3. **Stream** the raw MIME to R2 (`message.raw` → `FixedLengthStream(rawSize)`
   → `put`; `rawSize` equalled the bytes read in every delivery measured),
   enqueue a pointer, return. No `waitUntil`. If the R2 write or enqueue fails,
   throw so the sender retries. The handler has about **2 s of CPU**; a 24 MiB
   message uses up to 0.5 s.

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

**Safety nets:** a scheduled reconciliation sweep compares R2 objects with each
inbox's index to catch accepted mail that never got stored; an alert fires on
dead-letter queue depth.

**Address reuse:** deleted addresses stay as tombstones in D1 and cannot be
provisioned again, so a new owner never receives a previous owner's mail.

## Consequences

- Agents may see a message flagged as a possible duplicate and must handle it.
- **Large mail fails transiently in `email()`.** Isolate memory is shared by
  concurrent invocations; near 24 MiB, first attempts often died (reported as
  `exceededCpu` at about 10 ms CPU), and one out-of-memory kill took other
  invocations in the same isolate with it. Every message was stored on a retry
  (within 2 minutes). Monitor `email` outcomes by rate.
- A retry after a kill can store a message twice (flagged by the key) or leave
  an R2 object with no queue message; the reconciliation sweep must flag such
  an object as a duplicate rather than store a second copy.
- Tests: `test/duplicate-key.test.ts`, `test/parse.test.ts`.
- **Size cap evidence (spike 0004):** 8 sequential messages each of 10 MiB and
  15 MiB had no failed first attempts, against 7 of 8 near 24 MiB in spike
  0003. A cap of 15 MiB or less looks safe for sequential mail; concurrent load
  is untested. The value is still chosen before go-live.
