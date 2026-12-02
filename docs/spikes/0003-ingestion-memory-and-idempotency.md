# Spike 0003 — Ingestion memory, streaming and idempotency

**Status:** done (2026-12-02); changes undone (see Teardown). Research order step 3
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

## Findings (2026-12-02, deployed 08:23–09:05 UTC)

Code kept on `main`: streaming `email()` (`src/ingest.ts`), the new duplicate
key (`src/mime.ts`), postal-mime with explicit limits in the consumer
(`src/parse.ts`); tests `test/duplicate-key.test.ts` and `test/parse.test.ts`
(41 tests in total pass). Probes (`src/spike-probes.ts`) were removed after the
spike. Tools kept in `spikes/ingestion/`: corpus generator, local memory
measurement, Workers Logs and GraphQL readers, a small API helper.

About 70 messages went through the stack, from 5.8 KB to 25.3 MB. What the
sender saw comes from Email Sending's `emailSendingAdaptive` GraphQL dataset
(`status`, `errorCause`, `errorDetail`); what the Worker saw comes from Workers
Logs (`outcome`, `cpuTimeMs`, `wallTimeMs`).

| # | Question | Answer | Evidence |
| --- | --- | --- | --- |
| 1 | Duplicate key corpus | **Implemented and passing.** It hashes the envelope sender, an allowlist of 17 originator fields (relaxed: unfolded, whitespace collapsed) and a separate body hash (all line endings become CRLF and trailing empty lines are dropped, as in DKIM "simple"). The body is hashed in 1 MiB chunks through `DigestStream`, never copied whole. Matches: trace/ARC/`Authentication-Results`/signature/provider headers, LF vs CRLF, trailing blank lines, refolded headers, header-name case, envelope case and brackets. Differences: body, in-line whitespace, envelope sender, `Resent-*`, `In-Reply-To`, `Reply-To`, a repeated `To`, and 8bit vs quoted-printable (an accepted miss). The header/body split now stops at the first empty line, whatever the line ending (it used to search the whole message for CRLFCRLF first) | `test/duplicate-key.test.ts` |
| 2 | postal-mime on broken mail | **Everything in the research held in workerd.** An unknown charset decodes as UTF-8, or windows-1252 when the bytes are not UTF-8. ISO-8859-1, windows-1252 and Shift_JIS decode correctly; ISO-2022-KR decodes to U+FFFD without throwing. A multipart without a boundary reads as text; a missing closing boundary and invalid base64 are tolerated. Our limits throw `EMAXNESTINGDEPTH` at 300 levels, `EMAXPARTCOUNT` at 20,000 parts and `EMAXHEADERSIZE` at about 2 MB of headers. `message/rfc822` deeper than 3 levels becomes a flagged attachment, and its text stays hidden. In a DSN the bounced original is an attachment, kept out of `text`. **Decision:** a limit error means "store raw, mark unparsed, ack", never a retry (`parseMessage` returns `{ ok: false, unparsed: code }`). Limits: nesting 50, headers 512 KiB, 500 parts, rfc822 depth 3, 1,000 forwarded addresses | `test/parse.test.ts` |
| 3 | Local peak memory (Node 24, same V8) | **Higher than the research estimate of 45–65 MiB.** Peak RSS above baseline when parsing an `ArrayBuffer`: many small attachments 46 MiB; quoted-printable 77; one 17.5 MiB attachment 96; HTML 119; attachment inside nested `message/rfc822` 190. Memory still live after a forced GC is only 18–51 MiB, so the peaks are mostly garbage. Input type matters, as the research said: `Uint8Array` +25 MiB and a stream +51 MiB more than an `ArrayBuffer` | `spikes/ingestion/measure-parse.mjs` |
| 4 | `rawSize` vs bytes read | **Equal in every delivery** (about 70, including 8-bit, LF-only and 25.3 MB messages) | `email.stored` logs, `equal: true` |
| 5 | Streaming `email()` | **Works.** `raw` → `FixedLengthStream(rawSize)` → `R2.put`. For 24 MiB: about 250–470 ms CPU and 0.9–1.3 s wall, the same CPU as buffering. A forced length mismatch throws `FixedLengthStream did not see all expected bytes`; the sender gets `421 4.3.0` and retries. **Adopted** | Workers Logs |
| 6 | Shared isolates and concurrency | See "Memory in `email()`" below. **`email()` and `queue()` never shared an isolate** in any invocation we logged. The consumer scaled to 2 concurrent invocations about 15 s into a backlog of 12 messages of 24 MiB; at one point one isolate parsed two of them at once (`inflight: 2`) and **both succeeded**. The consumer never ran out of memory on real mail | consumer logs |
| 7 | Consumer out of memory → DLQ | **Works, but fast.** Outcome `exceededMemory`, with a fresh isolate on each attempt. Our `retry({ delaySeconds: 5 })` never runs, so the 4 attempts happen within **1.5 s**, then the DLQ consumer records the message. The raw message stays in R2 | `oom-consumer` probe |
| 8 | Limits and what the sender sees | **`email()` CPU limit about 2 s** (CPU burn killed at 2,010 ms twice; no limit configured on the Worker). **Consumer CPU limit 30 s** (killed at 32,000 ms). **`email()` wall time:** a handler that waited was `canceled` after 219 s once, then 311 s on each retry. **Every `email()` failure (throw, out of memory, CPU, length mismatch) reaches the sender as `421 4.3.0 Upstream error`**, a transient error. Email Sending then retried after about 15 s, 1 min and 9 min. Over 25 MiB: the Email Sending API refuses messages above about 24.2 MiB raw before SMTP (`email.too_big`), so the MX reply to oversize mail could not be observed. `SIZE`/`8BITMIME`: not observable (port 25 blocked), but an 8-bit body arrived unchanged (`Content-Transfer-Encoding: 8bit`, raw UTF-8) | GraphQL `errorDetail`, Workers Logs |
| 9 | Null sender | **Not tested.** Email Sending always uses a per-message envelope sender under `cf-bounce.send.quickcloud.dev`, and bounces to it go to Cloudflare, not to us. Needs an outside DSN (go-live check on `bnq.pt`) | — |

### Memory in `email()`: one heavy message can fail its neighbours

The most important result. Messages near 24 MiB sometimes **failed their first
`email()` attempt and were stored only on a retry**:

- On a run of 12 messages of about 24 MiB, every one was eventually stored, but
  there were 12 failed attempts. On a second sequential run of 8, the first
  attempt failed for 7 of them. Delays until storage reached 2 minutes. An
  earlier run of 5 had no failure at all.
- Failed attempts end at about **10 ms CPU and 100–180 ms wall**, right after the
  D1 lookup, before any log line of ours, with the outcome **`exceededCpu`**,
  although no limit was near.
- They cluster in one isolate (for example `60814ad0`). That isolate kept
  serving tiny messages fine, but killed every large one, as well as the
  out-of-memory and CPU-burn probes, within milliseconds. A **fresh** isolate
  reports the same out-of-memory probe correctly as `exceededMemory`.
- When `oom-email` ran out of memory, **two other `email()` invocations in the
  same isolate were killed with it** (`exceededMemory`, 0–1 ms CPU).
- The trigger in the logged run: a large `email()` stalled for 7–11 s (the
  stream from Email Routing was slow), the next large message arrived in the
  same isolate (`inflight: 2`), and from then on the isolate failed every large
  message. Killed invocations never reach `finally`, so their memory and state
  are never released by our code.

Reading (not proven): the isolate's memory, shared by concurrent invocations
and never freed from killed ones, sits near 128 MB. Each later large message
tips it over, and the platform reports that as `exceededCpu`. No mail was lost:
the sender's retries landed on healthy isolates. But **a 4xx from `email()` is
a normal event for large mail, not a rare one**, and one message can fail
others.

## Conclusions

1. **Stream `email()` into R2** with `FixedLengthStream(rawSize)` (done). Keep
   `email()` minimal: its CPU budget is 2 s, and a 24 MiB message uses up to
   0.5 s of it.
2. **Expect transient `email()` failures for large mail** and rely on the
   sender's retries. Monitor `email` outcomes (`exceededCpu`,
   `exceededMemory`, `canceled`) and alert on rates, not single events. The
   global size cap (ADR 0005) is still open. Failures were only seen near
   24 MiB, but smaller sizes were not tested under load. Choose it at go-live
   with outside traffic in mind.
3. **Retries can create duplicates and orphans.** If an attempt is killed
   after `INGEST.send` but before the handler returns, the sender retries and
   the message is stored twice; the duplicate key (flag, never drop) covers
   that. If it is killed between `R2.put` and `INGEST.send`, the R2 object has
   no queue message. The reconciliation sweep (ADR 0005) must then flag it as
   a duplicate rather than store a second copy. None of our failures reached
   `R2.put`, so neither case happened here.
4. **Consumer:** fine at batch size 1 without `max_concurrency`. It has 30 s of
   CPU and parsed two 24 MiB messages at once in one isolate. Out of memory
   goes to the DLQ within seconds, so the DLQ handler and the reconciliation
   sweep (ADR 0005) must treat "raw in R2, no message" as reprocessable.
5. **4xx vs 5xx:** confirmed as the research said. A throw (or any kill) gives
   `421 4.3.0`, and `setReject` gives a permanent 5xx. Over quota or rate limit
   → throw; oversize and policy → `setReject`.
6. **Null sender:** left for the go-live check.

## Teardown (2026-12-02, 09:04–09:08 UTC)

- R2 bucket emptied (49 objects), then `alchemy destroy`: Worker, D1, both
  queues and consumers, the catch-all (restored) and the sending subdomain
  removed. No `bnq-agent-inbox` Workers, D1 databases, queues or EU buckets
  remain.
- Email Routing disabled; `MX 10 mail.quickcloud.dev` re-created; the leftover
  `_dmarc.send.quickcloud.dev` deleted. DNS compared with the pre-spike export:
  **24 records before, 24 after, identical**.
- Token revoked; `SKELETON_*` secrets deleted from Sigillo; local Alchemy state,
  corpora and DNS exports deleted.
