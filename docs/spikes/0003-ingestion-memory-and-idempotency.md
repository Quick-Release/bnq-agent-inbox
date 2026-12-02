# Spike 0003 — Ingestion memory, streaming and idempotency

**Status:** planned (2026-12-02); waiting for a go-ahead. Research order step 3
(feature 03). Settles the pending half of
[ADR 0005](../adr/0005-ingestion-idempotency-and-limits.md) (memory, limits,
4xx vs 5xx, the duplicate key).

Built on the reading-only research in
[ingestion-idempotency-and-memory.md](../research/ingestion-idempotency-and-memory.md);
its "Open for the spike" list is the source of the questions below.

## Goal

Measure, on the real stack, what the reading could not confirm: whether
`email()` can stream mail to R2 without buffering, how much memory the consumer
needs to parse a 25 MiB message with `postal-mime`, whether the two handlers
share an isolate, and what senders see in each failure case. Settle the
canonical duplicate key with a local test corpus.

The product code on `main` changes only where a finding says it should
(streaming in `email()`, the duplicate key, parser limits); measurement probes
live in `spikes/ingestion/` and are thrown away.

## Questions to answer

**Local first (no Cloudflare)**

1. **Duplicate key corpus** in `test/` (research §5, item 8): different trace,
   ARC and `Authentication-Results` headers → flagged; LF vs CRLF body →
   flagged; refolded `Subject` → flagged; different `Resent-*` block → not
   flagged; missing `Message-ID`, same body → flagged, different body → not
   flagged; 8-bit body vs its quoted-printable downgrade → not flagged
   (accepted miss). Implement the recommended allowlist and normalisation,
   hashing the body separately (no 25 MiB concatenation).
2. **postal-mime on broken mail** (item 9): unknown charset, `iso-2022-kr`,
   missing boundary, 300-level nesting, 20,000 parts, headers over 2 MiB.
   Which throw, with which error? Decide the consumer's reaction (recommended:
   limit error → store raw, mark unparsed, ack; no retry).
3. **Local peak memory** for a 25 MiB message, `ArrayBuffer` input, by shape:
   one 18 MiB base64 attachment, many small attachments, one large
   `text/html`, quoted-printable body, deep `message/rfc822` nesting. Workers
   memory profiler in `wrangler dev` (item 3).

**Deployed (staging stage, `quickcloud.dev`)**

4. **`rawSize` vs bytes read** from `raw` across a corpus: tiny, 1, 10 and
   24.9 MiB, 8-bit body, LF-only body (item 1). Equal every time?
5. **Streaming `email()`:** `raw` → `FixedLengthStream(rawSize)` → `R2.put`.
   Works? Wall and CPU time against the current `arrayBuffer()` path. What
   does a forced length mismatch do (sender-visible result, retries)? (item 2)
6. **Shared isolates and concurrency:** several 24 MiB messages at once; do
   `email()` and `queue()` co-locate, does anything hit `exceededMemory`?
   Repeat with `max_concurrency` 1, then 2–5, and with the consumer in its own
   Worker if the first run shows pressure (item 4).
7. **Consumer out of memory → DLQ:** a crafted message that exceeds 128 MB on
   parse retries `max_retries` times and lands in the DLQ; raw MIME stays in
   R2 (item 5).
8. **`email()` limits and 4xx details:** which CPU/wall limit applies; what the
   sender sees on a throw, CPU overrun and exceeded memory; the exact 4xx code
   and text; the reply to a message over 25 MiB; whether the MX advertises
   `SIZE` and `8BITMIME` (items 6, 7). Port 25 is blocked from the dev machine,
   so read bounces and Email Sending events.
9. **Null sender:** what `message.from` holds for `MAIL FROM:<>`, from a real
   DSN (item 10).

## What it changes

| Where | Change | Undo |
| --- | --- | --- |
| Workers | Alchemy stack `bnq-agent-inbox`, stage `skeleton` (same as spike 0002): Worker, D1, R2, Queue + DLQ, `InboxDO`, all EU; probe logging of `rawSize`, bytes read, timings and memory outcome | `alchemy destroy`, checked by hand; empty the bucket first |
| Workers (only if question 6 needs it) | A second Worker `bnq-agent-inbox-skeleton-consumer` holding only `queue()` | Destroyed with the stack |
| `quickcloud.dev` | Same routing change as spikes 0001 and 0002: remove `MX 10 mail.quickcloud.dev`, enable Email Routing, catch-all → skeleton Worker | Same undo, then compare DNS with a fresh export |
| `send.quickcloud.dev` | Email Sending domain again, for the corpus (`send_raw`, up to 25 MiB including base64) | Delete the sending subdomain and its `_dmarc.send` record; compare DNS |

Nothing on `bnq.pt` or `banquinha.pt`. Cost: within Workers Paid allowances; a
few dozen messages, a few hundred MiB in R2 for under a day.

## Credentials

Same token as spike 0002 (`scripts/mint-skeleton-token.mjs`), 48 h expiry,
stored in Sigillo `dev`, revoked at the end. Alchemy state stays local and is
deleted at teardown.

## Test sends

`scripts/send-test-mail.mjs --mime-file` with a generated corpus (generator in
`spikes/ingestion/`, never committed corpora over 1 MiB). For question 9, send
from `send.quickcloud.dev` to a non-existent address at an outside domain with
the return path on a test inbox, so the bounce arrives with `MAIL FROM:<>`.
If that does not produce a null sender, I will ask you for one real bounce.

## Done when

Every question has an answer with evidence in a **Findings** section here;
ADR 0005 is updated (memory limits, 4xx vs 5xx, allowlist wording) and the
feature 03 file reflects it; the duplicate-key corpus tests pass with
`npm test`; every change in the table is undone and DNS matches the pre-spike
export.

## Needs from you

- **Go-ahead** for the deployed part (questions 4–9). The local part
  (questions 1–3) needs no Cloudflare and can start right away.
