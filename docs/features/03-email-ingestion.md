# 03 — Email ingestion and parsing

**Status:** next (research step 3). [ADR 0005](../adr/0005-ingestion-idempotency-and-limits.md)
accepted for redelivery; the pipeline (`email()` → R2 + Queue → consumer →
`InboxDO`) works end to end in [spike 0002](../spikes/0002-walking-skeleton.md).

## What it must do

- **`email()`:** look up the inbox, apply policy, size cap and per-inbox rate
  limit (**quotas are enforced here**, before any write), write raw MIME to R2,
  enqueue, return. No `waitUntil`.
- **Queue consumer** (batch size 1): check the inbox is still active, parse,
  store attachments in R2, compute the duplicate key, write the message to the
  inbox's DO, apply the sender policy (deliver or quarantine; ADR 0007).

Parsed fields: envelope from/to, header From/To/Cc/Reply-To, subject, date,
Message-ID, In-Reply-To/References, text part (preferred), HTML-derived text
(flagged as derived), attachment list, authentication results (first
`Authentication-Results` header from Cloudflare), duplicate flag.

## Open questions

- Canonical duplicate key: exact header set and body normalisation (ADR 0005).
- Parser: `postal-mime` with broken MIME, charsets, and 25 MiB messages inside
  128 MB of isolate memory.
- 4xx vs 5xx for over-quota and oversize mail.
- Classification of bounces, auto-replies and mailing-list mail (headers such
  as `Auto-Submitted`, `List-Id`, DSNs).
- Threading algorithm: who owns it, and how forged `References` are handled
  (thread membership confers no trust; ADR 0007).
- Attachment scanning: Banquinha's tickets Worker already runs ClamAV on
  inbound mail. Reuse it?

## Start from

- Email handler: https://developers.cloudflare.com/email-service/api/route-emails/email-handler/
- postal-mime: https://github.com/postalsys/postal-mime
- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Queues batching: https://developers.cloudflare.com/queues/configuration/batching-retries/
- Banquinha `apps/tickets` (existing inbound pipeline)
