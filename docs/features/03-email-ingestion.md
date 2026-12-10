# 03 — Email ingestion and parsing

**Status:** research done (step 3). [ADR 0005](../adr/0005-ingestion-idempotency-and-limits.md)
amended by [spike 0003](../spikes/0003-ingestion-memory-and-idempotency.md):
streaming `email()`, the duplicate key and postal-mime limits are on `main`.
The pipeline (`email()` → R2 + Queue → consumer → `InboxDO`) works end to end
([spike 0002](../spikes/0002-walking-skeleton.md)).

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

## Ingestion grilling (2026-12-02)

Settled; see ADRs 0005 and 0007 and the spec issue. Size cap 15 MiB; quota
state on the D1 row read by `email()`; policy decided in the inbox DO;
attachments one R2 object each; classification and threading moved to the
Agent API unit (raw `In-Reply-To`, `References`, `Auto-Submitted`, `List-Id`
and `Content-Type` are stored now). Placeholder limits until step 6: 60
messages per 60 s per inbox, quota 1 GiB or 50,000 messages, quarantine budget
100 MiB or 500 messages (was 2,000; lowered for go-live until a full-budget
release is measured on the platform, #92), quarantine expiry 30 days.

## Open questions

Settled in spike 0003: the duplicate key (ADR 0005), postal-mime limits and
"unparsed" handling (`src/parse.ts`), 4xx vs 5xx (throw for quota and rate,
`setReject` for oversize and policy), and the CPU limits (`email()` 2 s,
consumer 30 s). Settled in #92 and #133 without an outside DSN: a null
sender (`MAIL FROM:<>`), whether `message.from` is `""` or `"<>"`, is stored
or quarantined, never thrown or retried into the dead-letter queue
(`test/ingestion-policy.test.ts`).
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
