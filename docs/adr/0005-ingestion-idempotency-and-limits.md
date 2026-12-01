# 0005 — Ingestion: hand-off, duplicate detection and limits

**Status:** accepted (2026-12-01) for the redelivery behaviour, confirmed by
[spike 0001](../spikes/0001-mail-domain.md); memory and parser limits are still
to be tested in the ingestion spike (research step 3).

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
   (ADR 0007), the inbox's size cap (lower than 25 MiB) and a per-inbox rate
   limit. Over quota → reject; the 4xx (retry later) vs 5xx (permanent) choice
   is made per case in 03.
3. Write the raw MIME to R2, enqueue a pointer, return. No `waitUntil`. If the
   R2 write or enqueue fails, throw so the sender retries.

**Duplicate detection:** the key is a hash of the envelope sender, the
originator headers (From, Date, Message-ID, Subject, To/Cc) and the body
bytes, scoped to the inbox. Transit headers are excluded: `Received`,
`Received-SPF`, `ARC-*`, `Authentication-Results`, `DKIM-Signature` and
provider headers such as `X-Gm-*`. The spike showed raw bytes change on every
redelivery while the body and originator headers stay identical. A matching key
**flags** the new message as a probable duplicate; it is never silently
dropped, so a forged or reused Message-ID cannot suppress real mail.

**Queue consumer:** processes **one message at a time** (batch size 1) so large
parses do not exceed isolate memory. It checks the inbox is still active before
writing, so in-flight mail cannot repopulate a deleted inbox. Failures retry,
then go to a dead-letter queue.

**Safety nets:** a scheduled reconciliation sweep compares R2 objects with each
inbox's index to catch accepted mail that never got stored; an alert fires on
dead-letter queue depth.

**Address reuse:** deleted addresses stay as tombstones in D1 and cannot be
provisioned again, so a new owner never receives a previous owner's mail.

## Consequences

- Agents may see a message flagged as a possible duplicate and must handle it.
- The canonical key and memory behaviour need a test corpus including 25 MiB
  messages.
