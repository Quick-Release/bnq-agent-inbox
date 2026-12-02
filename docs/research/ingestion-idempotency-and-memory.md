# Research: ingestion idempotency and memory (step 3, feature 03)

> **Corrections from [spike 0003](../spikes/0003-ingestion-memory-and-idempotency.md):**
> peak memory for a 24 MiB parse is higher than the 45–65 MiB estimated in §4
> (46–190 MiB of peak RSS locally, though only 18–51 MiB live after GC). The
> unconfirmed points are now measured: `rawSize` equals the bytes read; a throw
> gives `421 4.3.0`; `email()` has about 2 s of CPU and is cancelled after
> 219–311 s of wall time; `email()` and `queue()` did not share isolates.

- **Question:** the reading-only part of research step 3. This covers the Email Worker contract, memory in `email()` and the queue consumer, streaming to R2, Queues settings, `postal-mime`, the canonical duplicate key, 4xx vs 5xx, and how to classify bounces, auto-replies and list mail.
- **Date researched:** 2026-12-02
- **Method:** I read primary sources only, and nothing was run on Cloudflare.
  - Cloudflare docs: the pages on developers.cloudflare.com. I read their source in `cloudflare/cloudflare-docs` at [`a4a0ae2`](https://github.com/cloudflare/cloudflare-docs/tree/a4a0ae21bb7f23c1d2c4d28b334be0aadb5c60db).
  - workerd at [`d37a9a3`](https://github.com/cloudflare/workerd/tree/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a), plus `@cloudflare/workers-types` 5.20261201.1 from this repo's `node_modules`.
  - postal-mime at tag **v4.2.1** ([`5828feb`](https://github.com/postalsys/postal-mime/tree/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d)), the latest tag. `main` is two commits ahead.
  - RFCs from rfc-editor.org.
- **Builds on:** [spike 0001](../spikes/0001-mail-domain.md) (rejects are `555 5.7.1`, throws are retried, 22.7 MiB read in 180 ms) and [spike 0002](../spikes/0002-walking-skeleton.md).

## Summary: what this implies

1. **Memory is per isolate, not per invocation.** The 128 MB limit covers "the JavaScript heap and WebAssembly allocations", and "a single isolate can handle many concurrent requests" ([limits, Memory](https://developers.cloudflare.com/workers/platform/limits/#memory)). Batch size 1 limits one consumer invocation. It does **not** stop concurrent consumer invocations, or `email()` calls, from sharing one isolate, because our Worker runs both handlers in one script. **Recommend:** give the consumer its own Worker script, cap `max_concurrency`, or both, after the spike measures this.
2. **`email()` can stream to R2 without buffering, in principle.** `put()` accepts a `ReadableStream` of known length, such as the readable half of a `FixedLengthStream` ([R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#bucket-method-definitions)). A `FixedLengthStream` errors if "too many, or too few bytes" pass through ([FixedLengthStream](https://developers.cloudflare.com/workers/runtime-apis/streams/transformstream/#fixedlengthstream)). **Unconfirmed:** whether `rawSize` always equals the bytes `raw` yields. If it ever differs, every attempt for that message throws, and the sender retries for days. The spike must measure this before we switch.
3. **postal-mime always holds the whole message in memory.** It reads a stream "to completion before parsing starts" and says "untrusted input should still be bounded by size" ([README L301, L323](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/README.md?plain=1#L301-L323)). **Pass it an `ArrayBuffer`, not a stream or a `Uint8Array`.** A stream costs two copies, and a typed array is copied with `slice` ([postal-mime.ts L562-L631](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/postal-mime.ts#L562-L631)). Attachments come back as one `ArrayBuffer` each, so expected peak memory is about raw + 2 × decoded attachments. The spike measures it.
4. **postal-mime has the limits we need, with defaults:** nesting depth 256, total header bytes 2 MiB, 10,000 parts, `message/rfc822` depth 10, and 10,000 forwarded addresses ([README L312-L318](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/README.md?plain=1#L312-L318)). Unknown charsets decode as UTF-8, or as windows-1252 when the bytes are not valid UTF-8, and nothing throws. **Set tighter limits explicitly**, such as 100 parts, and check `rfc822DepthExceeded`.
5. **The duplicate key in `src/mime.ts` is the right shape.** It hashes an allowlist of originator headers, the envelope sender and the body. RFC 5322 makes trace fields "strictly informational" ([§3.6.7](https://www.rfc-editor.org/rfc/rfc5322.html#section-3.6.7)), and RFC 8601 and the ARC header fields are added in transit. **Recommended changes** (section 5):
   - Add `In-Reply-To`, `References`, `Sender`, `Reply-To`, the top-level `Content-Type` and `Content-Transfer-Encoding`, and the `Resent-*` block.
   - Normalise header values as in DKIM "relaxed" and the body as in DKIM "simple".
   - Hash the body on its own rather than concatenating it, which today copies up to 25 MiB.
   - Reword ADR 0005 as an **allowlist**.
6. **A Worker can only produce two SMTP outcomes.** `setReject()` gives a permanent 5xx ([email handler, Reject emails](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#reject-emails)). Spike 0001 saw `555 5.7.1 <reason>`. A thrown error gives a temporary 4xx with no reason text that we control ([Error handling](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#error-handling)). No API sets an enhanced status code. **Recommend:**
   - **Oversize:** `setReject`, checked against **one global cap** *before* the inbox lookup, so the reply does not reveal that an address exists (ADR 0007).
   - **Storage quota and rate limit:** throw (4xx). RFC 3463 says mailbox full "should be used as a persistent transient failure" ([X.2.2](https://www.rfc-editor.org/rfc/rfc3463.html#section-3.3)).
   - **Policy:** `setReject`.
7. **Queues settings:** `max_batch_size: 1`. `max_retries` defaults to 3, and without a DLQ, messages past the limit "are deleted permanently". Messages are capped at 128 KB, so we enqueue only a pointer. The consumer gets 15 min wall time and 30 s CPU by default (up to 5 min). `max_concurrency` is unset by default, which allows up to 250 concurrent invocations ([Queues limits](https://developers.cloudflare.com/queues/platform/limits/)).
8. **Classify mail as labels, never as trust or as a reason to drop it.** Every classification header is set by the sender. Detect:
   - DSNs: `multipart/report; report-type=delivery-status` ([RFC 3464 §2](https://www.rfc-editor.org/rfc/rfc3464.html#section-2)).
   - MDNs and ARF reports.
   - `Auto-Submitted` other than `no` ([RFC 3834 §5](https://www.rfc-editor.org/rfc/rfc3834.html#section-5)).
   - `List-Id` and `List-*` ([RFC 2919](https://www.rfc-editor.org/rfc/rfc2919.html), [RFC 2369](https://www.rfc-editor.org/rfc/rfc2369.html)).
   - `Precedence: bulk|list|junk`, as a weak hint only. It is "non-standard, controversial, discouraged" ([RFC 2076 §3.9](https://www.rfc-editor.org/rfc/rfc2076.html)).

---

## 1. The Email Worker handler

### Shape of `ForwardableEmailMessage`

The docs define the interface as follows ([email handler, `ForwardableEmailMessage` interface](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#forwardableemailmessage-interface)). The workerd type definitions agree ([types/defines/email.d.ts L14-L50](https://github.com/cloudflare/workerd/blob/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a/types/defines/email.d.ts#L14-L50)).

| Member | Type | Notes |
| --- | --- | --- |
| `from` | `string` | Envelope `MAIL FROM` |
| `to` | `string` | Envelope `RCPT TO`; one recipient per invocation ([SMTP replies and retries](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#smtp-replies-and-retries)) |
| `headers` | `Headers` | Repeated fields are **joined into one string**, so do not use it for `Authentication-Results` ([Verify Authentication-Results](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#verify-authentication-results-headers)) |
| `raw` | `ReadableStream<Uint8Array>` | "a single-use `ReadableStream`" ([Parse email content tab](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#properties)) |
| `rawSize` | `number` | "Size of raw email in bytes". Workers trace events store it as `uint32_t` ([trace.h L470-L481](https://github.com/cloudflare/workerd/blob/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a/src/workerd/api/trace.h#L470-L481)) |
| `canBeForwarded` | `boolean` | Whether `forward()` is allowed |
| `setReject(reason)` | `void` | "Reject this email message by returning a permanent SMTP error" (types) |
| `forward(rcptTo, headers?)` | `Promise<EmailSendResult>` | Verified destinations only; only `X-` headers can be added |
| `reply(message \| builder)` | `Promise<EmailSendResult>` | Once per event; needs a valid DMARC result on the incoming mail; throws if the mail has more than 100 `References` entries |

The runtime code behind the email event (how `setReject` maps to SMTP, and how `raw` is produced) is **not in public workerd**. Only the types and the Cap'n Proto event struct are public ([worker-interface.capnp L202](https://github.com/cloudflare/workerd/blob/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a/src/workerd/io/worker-interface.capnp#L202)). Everything below about SMTP codes therefore comes from the docs and our own spikes.

### `setReject`, throwing, and timeouts

- **`setReject` gives a permanent 5xx:** "Call `message.setReject(reason)` to reject an email with a permanent `5xx` SMTP error. The sending mail server should not retry" ([Reject emails](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#reject-emails)). Spike 0001 saw the exact reply **`555 5.7.1 <reason>. <id>`**. This is undocumented. Note that RFC 5321 defines `555` as "MAIL FROM/RCPT TO parameters not recognized or not implemented" ([§4.2.3](https://www.rfc-editor.org/rfc/rfc5321.html#section-4.2.3)). The enhanced code `5.7.1` means "Delivery not authorized, message refused" ([RFC 3463 §3.8](https://www.rfc-editor.org/rfc/rfc3463.html#section-3.8)), whatever reason we pass.
- **Throwing gives a temporary 4xx:** "let the error propagate. Cloudflare returns a temporary `4xx` SMTP response, so the sending mail server can retry according to its own retry policy" ([Error handling](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#error-handling)). That makes throwing the **only** way to get a 4xx, and we cannot set its text or enhanced code. **Unconfirmed:** the exact 4xx code. For forwarding failures, the postmaster page lists `421 4.3.0` / `451 4.3.0` ([SMTP errors](https://developers.cloudflare.com/email-service/reference/postmaster/#smtp-errors)), but it does not say these apply to a Worker that throws. Spike 0001 confirmed that Google retried after a throw, at ~7–8 min and then ~18 min.
- **Timeouts and `waitUntil`:** "Work you pass to `ctx.waitUntil()` can delay the final SMTP reply … If the sending server times out while waiting for the reply, it can retry even if your handler already completed its work" ([SMTP replies and retries](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#smtp-replies-and-retries)). On the sender's side, RFC 5321 suggests waiting **10 minutes** for the reply after the final `.` ([§4.5.3.2.6](https://www.rfc-editor.org/rfc/rfc5321.html#section-4.5.3.2.6)). It warns that a spurious timeout there "would typically result in delivery of multiple copies". **Unconfirmed:** whether Cloudflare's MX imposes its own shorter limit on `email()`, and what the sender sees when `email()` exceeds CPU or memory. That is probably a 4xx, since such a failure surfaces as an exception, but no source says so.

### CPU and wall time

- `email()` counts toward "the standard Workers CPU and memory limits". On the Free plan, failures show as `EXCEEDED_CPU` ([Email Routing limits, Workers Free](https://developers.cloudflare.com/email-service/platform/limits/#routing-to-workers-on-the-workers-free-plan)).
- The CPU table lists only HTTP requests and Cron Triggers: on Paid, 30 s by default and up to 5 min with `limits.cpu_ms` ([CPU time](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)). The wall-time table does **not list email handlers** ([Wall time limits by invocation type](https://developers.cloudflare.com/workers/platform/limits/#wall-time-limits-by-invocation-type)).
- **Unconfirmed:** the CPU and wall limit that applies to `email()`. Inference: the HTTP request limits apply, with the SMTP session as the "client".
- Spike 0002 measured 2–15 ms CPU and 450–600 ms wall per accepted message, so this is not a practical constraint unless we parse in `email()`, which we do not.

### Maximum inbound size

- "Inbound message size: 25 MiB. Messages larger than this are rejected" ([Email Routing limits](https://developers.cloudflare.com/email-service/platform/limits/#email-routing-limits)). Cloudflare enforces this before the Worker runs, so the doc example's `rawSize > 25 MiB` check is redundant for us.
- **Unconfirmed:** whether the 25 MiB counts the headers Cloudflare prepends (`Received`, ARC, `Authentication-Results`; spike 0001 Q5), whether the MX advertises `SIZE` ([RFC 1870](https://www.rfc-editor.org/rfc/rfc1870.html)), and which code an oversize sender receives.

## 2. Memory, and streaming into R2

### The 128 MB limit

- "Each isolate can consume up to 128 MB of memory, including the JavaScript heap and WebAssembly allocations. This limit is per-isolate, not per-invocation. A single isolate can handle many concurrent requests." When an isolate exceeds it, "the Workers runtime lets in-flight requests complete and creates a new isolate for subsequent requests". The failing invocation reports outcome `exceededMemory` ([Memory](https://developers.cloudflare.com/workers/platform/limits/#memory), [exceeded memory](https://developers.cloudflare.com/workers/platform/limits/#exceeded-memory)).
- The same page says that buffering a body over the limit can fail with `Memory limit would be exceeded before EOF`, and it recommends streaming instead.
- **How it applies to us:**
  - The docs list no separate memory figure for email or queue handlers, so 128 MB per isolate holds for both.
  - Today one script runs `email()` (which buffers up to 25 MiB) and `queue()` (which buffers 25 MiB and will parse). The docs only say an isolate can serve concurrent requests, so we **cannot rule out** a 25 MiB parse and several 25 MiB `email()` buffers landing in one isolate.
  - **Unconfirmed:** how the runtime places queue-consumer invocations and email events into isolates.
  - Batch size 1 bounds memory *per invocation* only.

### Streaming `raw` into R2

- **Known length required:** "If `value` is a `ReadableStream`, its length must be known: for example, a request body with a `Content-Length` header, or the readable half of a `FixedLengthStream`. Otherwise, `put()` throws `TypeError: Provided readable stream must have a known length …`. This includes … the readable side of a `TransformStream`" ([R2 `put`](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#bucket-method-definitions)).
  - So `env.MAIL.put(key, message.raw)` is not documented to work.
  - An `IdentityTransformStream` alone does not give a known length. It "forwards all chunks … without any changes" ([IdentityTransformStream](https://developers.cloudflare.com/workers/runtime-apis/streams/transformstream/#identitytransformstream)).
- **`FixedLengthStream(n)`** "limits the total number of bytes that the stream will passthrough … An error will occur if too many, or too few bytes are written" ([FixedLengthStream](https://developers.cloudflare.com/workers/runtime-apis/streams/transformstream/#fixedlengthstream)). The pattern is therefore:

  ```ts
  const { readable, writable } = new FixedLengthStream(message.rawSize);
  const [put] = await Promise.all([env.MAIL.put(key, readable, opts), message.raw.pipeTo(writable)]);
  ```

  This is **safe only if `rawSize` equals the stream's byte count exactly**. No source states that. If they differ, the put fails, we throw, and the sender retries a message that can never succeed (inference). **This is the spike's first measurement.**
- **Fallback if `rawSize` is unreliable: multipart upload.**
  - `uploadPart` takes a buffer or a known-length stream. Parts "must be uniform in size", except the last ([R2MultipartUpload](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#r2multipartupload-definition)).
  - The minimum part size is 5 MB, except for the last part. This is stated only in a code comment in the [multipart guide](https://developers.cloudflare.com/r2/api/workers/workers-multipart-usage/).
  - Reading `raw` in 5–10 MiB chunks bounds memory at one chunk. It costs more subrequests and a cleanup path, since unfinished uploads abort after 7 days.
- **Hashing while streaming:** `crypto.DigestStream` is "a `WritableStream` that does not retain the data written into it" ([Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)). `tee()` follows "the branch with the most unread data", which avoids unbounded buffering ([ReadableStream `tee`](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestream/), [workerd streams README, Tee Behavior](https://github.com/cloudflare/workerd/blob/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a/src/workerd/api/streams/README.md#tee-behavior)). We do not need this in `email()`, because the key is computed in the consumer.
- **R2 limits:** 5 GiB for a single-part upload, 4.995 TiB per object ([R2 limits](https://developers.cloudflare.com/r2/platform/limits/)). 25 MiB is far below both.

### Reading back in the consumer

`get()` returns an `R2ObjectBody` whose `body` is a `ReadableStream` ([R2ObjectBody](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#r2objectbody-definition)). postal-mime buffers whatever it is given (section 4), so the cheapest input is `await object.arrayBuffer()`. That holds one copy of the raw message, which postal-mime keeps without copying.

## 3. Queues

| Setting | Value | Source |
| --- | --- | --- |
| Message size | 128 KB (1 KB = 1000 B, incl. ~100 B metadata) | [Queues limits](https://developers.cloudflare.com/queues/platform/limits/) |
| `max_batch_size` | default 10, min 1, max 100 | [Batching](https://developers.cloudflare.com/queues/configuration/batching-retries/#batching) |
| `max_retries` | default 3, platform max 100 | [Delivery failure](https://developers.cloudflare.com/queues/configuration/batching-retries/#delivery-failure), limits |
| After the last retry | to the DLQ if configured, else "deleted permanently" | [Dead letter queues](https://developers.cloudflare.com/queues/configuration/dead-letter-queues/) |
| DLQ with no consumer | messages persist 4 days | same |
| Retry delay | `retry({ delaySeconds })` or consumer `retry_delay`; max 24 h | [Delay on retry](https://developers.cloudflare.com/queues/configuration/batching-retries/#delay-on-retry) |
| Consumer wall time | 15 min | [Queues limits](https://developers.cloudflare.com/queues/platform/limits/) |
| Consumer CPU | 30 s default, `limits.cpu_ms` up to 300,000 | [Increasing consumer CPU](https://developers.cloudflare.com/queues/platform/limits/#increasing-queue-consumer-worker-cpu-limits) |
| Concurrency | autoscaled up to 250 concurrent invocations; `max_concurrency` caps it; Cloudflare recommends leaving it unset | [Consumer concurrency](https://developers.cloudflare.com/queues/configuration/consumer-concurrency/#limit-concurrency) |
| Retention | configurable up to 14 days (Free: 24 h) | limits |

- An uncaught exception from `queue()` is a "failed invocation". `retry()` is **not** a failed invocation, and failed invocations influence autoscaling ([How concurrency works](https://developers.cloudflare.com/queues/configuration/consumer-concurrency/#how-concurrency-works)).
- An out-of-memory consumer counts as a failed invocation (inference from `exceededMemory` being an invocation outcome), so a message that always runs out of memory reaches the DLQ after `max_retries`.
- Our pointer (`IngestMessage`) is well under 128 KB.

## 4. postal-mime (v4.2.1)

**Input.** It accepts a string, `ArrayBuffer`, any `ArrayBufferView`, `Blob` or `ReadableStream<Uint8Array>`. "A stream is read to completion before parsing starts" ([README L301](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/README.md?plain=1#L301)). It needs the `TextDecoder`, `Blob` and `ReadableStream` globals, which Workers has ([README L60](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/README.md?plain=1#L60)).

**Buffering and copies** ([postal-mime.ts L562-L631](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/postal-mime.ts#L562-L631)):

- A `ReadableStream` is collected into a `chunks[]` list and then copied into one `Uint8Array` (`resolveStream`). That `Uint8Array` is a view, and `resolveInput` then **copies it again** with `input.buffer.slice(...)`. Peak: about 2× raw.
- An `ArrayBufferView` (including our `Uint8Array`) is copied once with `slice`.
- An `ArrayBuffer` is used **as is**.
- The parser keeps that buffer for the whole parse ([`parse`, L768-L800](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/postal-mime.ts#L768-L800)).

**Attachments.**

- Decoded content goes into a `ChunkWriter` of 100 KiB chunks. `finalize()` joins them through a `Blob` into one `ArrayBuffer` per part ([chunk-writer.ts L9-L73](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/chunk-writer.ts#L9-L73)). For a moment, the chunks and the joined buffer both exist.
- 7bit, 8bit and binary parts keep their byte ranges ([pass-through-decoder.ts](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/pass-through-decoder.ts)).
- `attachmentEncoding: "base64"` or `"utf8"` converts every attachment again after parsing ([`encodeAttachments`, L735-L766](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/postal-mime.ts#L735-L766)), so keep the default `"arraybuffer"`.
- **Estimate (inference):** raw (25 MiB) + decoded attachments (~0.75 × base64 size ≈ 18 MiB) + transient chunks at finalize (up to the largest attachment) + `text`/`html` strings. That is roughly 45–65 MiB for a 25 MiB message. Each JS string takes 1–2 bytes per character in V8. The spike measures the real figure.

**Limits** ([README L312-L323](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/README.md?plain=1#L312-L323); constants at [postal-mime.ts L81-L96](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/postal-mime.ts#L81-L96)):

| Option | Default | On breach |
| --- | --- | --- |
| `maxNestingDepth` | 256 | throws `EMAXNESTINGDEPTH` |
| `maxHeadersSize` | 2 MiB, across all parts and nested messages; each line counts as at least 64 B | throws `EMAXHEADERSIZE` |
| `maxPartCount` | 10,000 | throws `EMAXPARTCOUNT` |
| `maxRfc822NestingDepth` | 10 | deeper parts become attachments with `rfc822DepthExceeded: true` |
| `maxForwardedAddresses` | 10,000 | throws `EMAXFORWARDEDADDRESSES` |

- **Attachment count and attachment size have no separate limit.** Part count bounds the number of attachments, and our size cap bounds their size.
- A part's content hidden below `maxRfc822NestingDepth` does not appear in `text`, `html` or `attachments`. The README warns scanners to check the flag ([README L325-L336](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/README.md?plain=1#L325-L336)).

**Broken MIME.** It reads malformed input the way Python's `email` and mailparser do, so that it agrees with scanners. The README lists each rule ([README L341-L352](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/README.md?plain=1#L341-L352)):

- The header block ends at the first non-header, non-fold line.
- A bare CR in a header becomes a space.
- A multipart with no boundary, or a non-ASCII one, reads as text.
- A `message/rfc822` part with base64 or quoted-printable encoding becomes an attachment.

Values are "decoded but not sanitized" (L338). That fits ADR 0007.

**Charsets.**

- The decoder is the runtime's `TextDecoder`. In Workers, that is ICU and legacy decoders covering the WHATWG encoding list, from `utf-8` to `x-user-defined` ([workerd encoding-shared.h L22-L61](https://github.com/cloudflare/workerd/blob/d37a9a309131fec5c6c3a6ea6db15fe42904cd6a/src/workerd/api/encoding-shared.h#L22-L61)). The Workers docs page describes `TextDecoder` as UTF-8 only ([Encoding](https://developers.cloudflare.com/workers/runtime-apis/encoding/)), so the docs are narrower than the source.
- An unknown label falls back to UTF-8 when the bytes are valid UTF-8, and windows-1252 when they are not. It never throws ([decode-strings.ts L325-L327, L413-L441, L480-L498](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/decode-strings.ts#L325-L327)).
- Labels that map to the WHATWG "replacement" encoding (ISO-2022-KR and others) decode to U+FFFD.
- Raw 8-bit headers are read as UTF-8, with windows-1252 as the fallback ([mime-node.ts L25-L33](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/mime-node.ts#L25-L33)).
- `text` is normalised to LF ([README L377](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/README.md?plain=1#L377), [mime-node.ts L552-L572](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/mime-node.ts#L552-L572)).

**Reports.** If any part is `message/delivery-status` or `message/feedback-report`, every `message/rfc822` part becomes an attachment, "evidence rather than content" ([postal-mime.ts L541-L559, L784](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/src/postal-mime.ts#L541-L559)). The bounced original therefore never leaks into a DSN's `text`.

**Headers.** `headers` keeps every field in order, duplicates included, and `headerLines` keeps the raw lines ([README L356-L365](https://github.com/postalsys/postal-mime/blob/5828feb9a79e48f8d64bfd0b9ef71c7f607bfb5d/README.md?plain=1#L356-L365)). That is what we need for "first `Authentication-Results` only" and for the duplicate key.

## 5. Canonical duplicate key

### What changes in transit

- **Trace fields:** `Return-Path` and `Received` are trace fields, "strictly informational" ([RFC 5322 §3.6.7](https://www.rfc-editor.org/rfc/rfc5322.html#section-3.6.7)). Every SMTP server "MUST prepend Received lines" ([RFC 5321 §4.4](https://www.rfc-editor.org/rfc/rfc5321.html#section-4.4)).
- **`Authentication-Results`** "MUST be treated as though it were a trace header field" and is prepended by each verifier ([RFC 8601 §2.1, §4.1](https://www.rfc-editor.org/rfc/rfc8601.html#section-4.1)).
- **`ARC-Seal`, `ARC-Message-Signature`, `ARC-Authentication-Results`** are added by each intermediary that seals ([RFC 8617 §4.1](https://www.rfc-editor.org/rfc/rfc8617.html#section-4.1)).
- **`DKIM-Signature`** can be added by any signer along the path ([RFC 6376](https://www.rfc-editor.org/rfc/rfc6376.html)).
- **Provider headers we observed:** `Received-SPF`, `X-Gm-*`, `X-Google-DKIM-Signature` (spike 0001), and `X-CF-SpamH-Score`, `DKIM2-Signature`, `Message-Instance` (spike 0002). None is in an RFC we read.
- **Originator fields:** fields such as `From`, `To`, `Cc`, `Subject`, `Date`, `Message-ID`, `In-Reply-To` and `References` are set by the originator. Resent fields are prepended as a block when "a user" reintroduces a message, and "no other fields in the message are changed" ([RFC 5322 §3.6.6](https://www.rfc-editor.org/rfc/rfc5322.html#section-3.6.6)).

### Message-ID uniqueness

- A message "SHOULD" have a `Message-ID`, and uniqueness "is guaranteed by the host that generates it" ([RFC 5322 §3.6.4](https://www.rfc-editor.org/rfc/rfc5322.html#section-3.6.4)).
- Adding trace or resent fields "does not change the identity of the message and therefore the original 'Message-ID:' field is retained". What counts as the same message is "the meaning that the sender of the message wishes to convey".
- Cloudflare: senders can omit or reuse it, so scope it to the recipient, never treat a missing ID as a match, and never hash `raw` ([Handle redelivery](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#handle-redelivery)).

### Can body bytes change?

- A relay transmits "without modification to the message data other than adding trace information" ([RFC 5321 §2.3.10](https://www.rfc-editor.org/rfc/rfc5321.html#section-2.3.10)). Gateways may transform. Our redeliveries come from the same sending MTA re-sending its queued copy, so in the normal case the body is identical, which spike 0001 confirmed.
- **8BITMIME downgrade:** a client facing a server without 8BITMIME "may implement a gateway transformation to convert the message into valid 7-bit MIME" ([RFC 6152 §3](https://www.rfc-editor.org/rfc/rfc6152.html#section-3)). That changes both the body and `Content-Transfer-Encoding`. RFC 6376 warns that such conversion "will break DKIM signatures" and tells signers to send 7-bit already ([§5.3](https://www.rfc-editor.org/rfc/rfc6376.html#section-5.3)).
  - It would only affect us if one attempt went through a different, non-8BITMIME hop than another.
  - **Unconfirmed:** whether Cloudflare's MX advertises 8BITMIME. If it does not, every 8-bit message is downgraded on every attempt, consistently.
  - The failure mode is a missed flag, never a dropped message.
- **Line endings and whitespace:** DKIM defines "simple" body canonicalisation, which reduces trailing empty lines to one CRLF ([RFC 6376 §3.4.3](https://www.rfc-editor.org/rfc/rfc6376.html#section-3.4.3)), and "relaxed", which also collapses whitespace inside lines and drops it at line ends ([§3.4.4](https://www.rfc-editor.org/rfc/rfc6376.html#section-3.4.4)). Relaxed exists because "some mail systems modify email in transit" ([§3.4](https://www.rfc-editor.org/rfc/rfc6376.html#section-3.4)). Bare CR or LF "MUST be converted to … CRLF" before signing (§5.3).

### Recommendation

Key = SHA-256 over the following, scoped to the inbox (the DO):

1. The envelope `from`, lower-cased. An empty string stands for the null sender.
2. An **allowlist** of top-level header fields, in this fixed order: `From`, `Sender`, `Reply-To`, `To`, `Cc`, `Date`, `Message-ID`, `In-Reply-To`, `References`, `Subject`, top-level `Content-Type`, top-level `Content-Transfer-Encoding`, `Resent-From`, `Resent-Date`, `Resent-Message-ID`, `Resent-To`, `Resent-Cc`.
   - For each, take **all** occurrences in message order.
   - Normalise each value as in DKIM relaxed headers ([§3.4.2](https://www.rfc-editor.org/rfc/rfc6376.html#section-3.4.2)): unfold, collapse WSP runs to one SP, trim. Do not decode encoded words.
   - A length-prefixed encoding avoids separator ambiguity.
   - Including `Content-Type` brings in the boundary, so the body hash is interpreted the same way. Including `Resent-*` keeps deliberate resends from being flagged.
3. The **body hash**, computed separately: SHA-256 of the body after bare-LF → CRLF and DKIM "simple" trailing-CRLF reduction. Do **not** collapse in-body whitespace (relaxed), because it would merge genuinely different messages, and relays must not touch the body anyway.

Comparison:

| Point | ADR 0005 | `src/mime.ts` | Recommended |
| --- | --- | --- | --- |
| Form | lists exclusions (transit headers) | allowlist `KEY_HEADERS` | **allowlist**; reword ADR 0005 to match the code |
| Headers | From, Date, Message-ID, Subject, To/Cc | same | + Sender, Reply-To, In-Reply-To, References, top-level Content-Type and C-T-E, Resent-* |
| Header normalisation | not stated | unfold to `" " + trim` per continuation line; no WSP collapse | relaxed (unfold, collapse WSP, trim) |
| Body | "body bytes" | raw body bytes | bare-LF → CRLF, trailing CRLF reduced (DKIM simple) |
| Hashing | — | **copies head + body into one new buffer** (up to 25 MiB extra) | hash the body on its own (`DigestStream` or `digest` of a `subarray` view), then hash headers + body hash |
| Header/body split | — | finds the first `CRLFCRLF` in the **whole message**, and only then `LFLF`; an LF-only header block followed by a binary part containing `CRLFCRLF` splits in the wrong place (inference from the code); still deterministic, so the key stays stable | use postal-mime's `headerLines` and its header-end rule |

Also: ignore everything not on the allowlist, which covers all of Cloudflare's undocumented headers. Keep "flag, never drop" (ADR 0005). It is what makes a weaker key safe: a forged `Message-ID` plus a copied body only produces a flag.

## 6. 4xx vs 5xx

| Case | RFC guidance | What a Worker can emit | Recommendation |
| --- | --- | --- | --- |
| Mailbox over storage quota | 4.2.2 "Mailbox full … should be used as a persistent transient failure" ([RFC 3463 §3.3](https://www.rfc-editor.org/rfc/rfc3463.html#section-3.3)); `452 insufficient system storage` / `552 exceeded storage allocation` ([RFC 5321 §4.2.2](https://www.rfc-editor.org/rfc/rfc5321.html#section-4.2.2)) | throw → generic 4xx | **throw**. The sender keeps retrying, usually for at least "4-5 days" ([RFC 5321 §4.5.4.1](https://www.rfc-editor.org/rfc/rfc5321.html#section-4.5.4.1)), and the mail arrives once there is space. Reject in `email()` before any R2 write |
| Per-inbox rate limit | X.4.5 "Mail system congestion" is transient-only, though it describes the system rather than the mailbox ([RFC 3463 §3.4](https://www.rfc-editor.org/rfc/rfc3463.html#section-3.4)) | throw → 4xx | **throw** |
| Over the per-mailbox size cap (< 25 MiB) | 5.2.3 "Message length exceeds administrative limit … when the per-mailbox … limit is less than the general system limit … permanent" ([§3.3](https://www.rfc-editor.org/rfc/rfc3463.html#section-3.3)) | `setReject` → `555 5.7.1` (observed) | **`setReject`**. A cap that differs per inbox makes the reply an existence oracle (ADR 0007), so use **one global cap checked before the lookup** |
| Over the system limit | 5.3.4 "Message too big for system … useful only as a permanent error" ([§3.4](https://www.rfc-editor.org/rfc/rfc3463.html#section-3.4)); RFC 1870 `552` ([§6.1](https://www.rfc-editor.org/rfc/rfc1870.html)) | never reaches the Worker (25 MiB) | — |
| Unknown / paused / deleted / policy | 5.7.1 ([§3.8](https://www.rfc-editor.org/rfc/rfc3463.html#section-3.8)) | `setReject` | as today, with one generic reason |
| R2 or Queue failure | transient | throw | as today |

- What Cloudflare allows: `setReject` is permanent, and the enhanced code is `5.7.1` whatever the reason (observed). Throwing gives a 4xx with no text of ours ([Reject emails](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#reject-emails), [Error handling](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#error-handling)).
- **Neither 4.2.2 nor 5.2.3/5.3.4 can be emitted literally.** The reason text in `setReject` is the only place to say "message too large".
- **Costs of throwing:**
  - Each retry is a new `email()` invocation, but a cheap one: it rejects before reading `raw`.
  - Thrown errors look like failures in logs and metrics, so log an `email.deferred` event and treat it as expected.
  - Senders such as Google wait minutes between attempts (spike 0001).

## 7. Bounces, auto-replies and list mail

All of these fields are **set by the sender**. Use them as labels for the agent and as a reason never to auto-act (ADR 0007), never as trust signals or reasons to drop mail.

| Signal | Source | Meaning | Use |
| --- | --- | --- | --- |
| Top-level `multipart/report; report-type=delivery-status` with a `message/delivery-status` part | [RFC 3464 §2](https://www.rfc-editor.org/rfc/rfc3464.html#section-2); `multipart/report` in [RFC 6522 §3](https://www.rfc-editor.org/rfc/rfc6522.html#section-3) (obsoletes RFC 3462) | DSN (bounce or delay) | `kind = dsn` |
| `report-type=disposition-notification` | [RFC 8098 §3](https://www.rfc-editor.org/rfc/rfc8098.html#section-3) | read receipt (MDN) | `kind = mdn` |
| `report-type=feedback-report` | [RFC 5965 §2](https://www.rfc-editor.org/rfc/rfc5965.html#section-2) | abuse report (ARF) | `kind = feedback-report` |
| Null envelope sender `<>` | DSNs and MDNs are sent with a null reverse-path ([RFC 5321 §4.5.5](https://www.rfc-editor.org/rfc/rfc5321.html#section-4.5.5)) | notification | supporting signal; **unconfirmed** how `message.from` represents `<>` (likely `""`) |
| `Auto-Submitted: auto-replied` | [RFC 3834 §5.2](https://www.rfc-editor.org/rfc/rfc3834.html#section-5.2): "SHOULD be used on messages sent in direct response to another message by an automatic process"; MAY be on DSNs/MDNs | auto-reply (vacation etc.) | `auto = replied` |
| `Auto-Submitted: auto-generated` | same: periodic or automatic, not a response; "MUST NOT be used to label DSNs", though some MTAs do | automated | `auto = generated` |
| `Auto-Submitted: no` / absent | same | human | — |
| `List-Id` | [RFC 2919 §3](https://www.rfc-editor.org/rfc/rfc2919.html#section-3): one per message, "MUST only be generated by mailing list software" | list mail; stable list identity | `list = <list-id>` |
| `List-Unsubscribe`, `List-Post`, `List-Help`, … | [RFC 2369 §3](https://www.rfc-editor.org/rfc/rfc2369.html#section-3): "MUST only be generated by mailing lists" | list mail | `list` hint |
| `Precedence: bulk \| list \| junk` | [RFC 2076 §3.9](https://www.rfc-editor.org/rfc/rfc2076.html): "Non-standard, controversial, discouraged". RFC 3834 recommends no particular behaviour on it ([§2](https://www.rfc-editor.org/rfc/rfc3834.html#section-2)) | bulk hint | weak hint only |

- RFC 3834 also lets a responder skip mail carrying any `List-*` field (§2), and its vacation example skips `Precedence: list|junk|bulk` and null `Return-Path` ([§7](https://www.rfc-editor.org/rfc/rfc3834.html#section-7)). This matters only if we ever auto-reply (outbound is deferred, #1).
- postal-mime already keeps the bounced original out of `text` for delivery-status and feedback reports (section 4).
- Cloudflare does not forward NDRs to the original sender ([Known limitations](https://developers.cloudflare.com/email-service/reference/postmaster/#non-delivery-reports-ndrs)). That concerns forwarding, not us.

## Open for the spike

1. **`rawSize` versus actual bytes:** for a corpus (tiny, 1 MiB, 10 MiB, 24.9 MiB, 8-bit body, LF-only body), log `rawSize` and the byte count read from `raw`. They must be equal every time before we adopt `FixedLengthStream`.
2. **Streaming `email()`:** `raw` → `FixedLengthStream(rawSize)` → `R2.put`. Does it work, what does it do to the SMTP reply time, and what happens on a forced mismatch (sender-visible code, retries)? Compare with the current `arrayBuffer()` path for wall and CPU time.
3. **Peak memory in the consumer** with postal-mime for a 25 MiB message. Measure each shape: one 18 MiB base64 attachment; many small attachments; one large `text/html`; quoted-printable; deep `message/rfc822` nesting. Input as `ArrayBuffer`. Use the Workers memory profiler ([workers-profiling]) locally and `exceededMemory` outcomes deployed.
4. **Shared isolates:** send several 24 MiB messages at once, and record whether `email()` and `queue()` invocations co-locate and whether any hit `exceededMemory`. Repeat with the consumer in its own Worker and with `max_concurrency` set (1, then 2–5).
5. **Consumer out of memory → DLQ:** a crafted message that exceeds 128 MB on parse (for example, through `attachmentEncoding: "base64"` or a forced copy) should retry `max_retries` times and land in the DLQ, with the raw message still in R2.
6. **`email()` limits:** which CPU and wall limit applies to `email()`, and what the sender sees on a CPU overrun, on exceeded memory, and on a handler that runs longer than about 10 min.
7. **4xx details:** the exact code and text a sender gets when `email()` throws (`451 4.3.0`?), and for an over-25 MiB message. Does the MX advertise `SIZE` and `8BITMIME`? Port 25 is blocked from the dev machine (spike 0001), so read the bounce or the Email Sending events instead.
8. **Duplicate key corpus** (local tests and `send_raw`):
   - The same message with different trace, ARC and `Authentication-Results` headers → flagged.
   - LF vs CRLF body → flagged.
   - A refolded `Subject` → flagged.
   - A different `Resent-*` block → not flagged.
   - Missing `Message-ID` with an identical body → flagged. Missing `Message-ID` with a different body → not flagged.
   - An 8-bit body versus its quoted-printable downgrade → not flagged (accepted miss).
9. **postal-mime on broken mail:** unknown charset, `iso-2022-kr`, missing boundary, 300-level nesting (expect `EMAXNESTINGDEPTH`), 20,000 parts (expect `EMAXPARTCOUNT`), and headers over 2 MiB. Record which throw, and decide whether the consumer stores the raw message as "unparsed" instead of retrying. **Recommend:** treat a postal-mime limit error as permanent (store raw, mark unparsed, ack), not as a retry.
10. **Null sender:** what `message.from` holds for `MAIL FROM:<>`. This needs a real DSN, for example by sending to a non-existent address at an outside domain with Reply-To/Return-Path pointing at a test inbox.

[workers-profiling]: https://developers.cloudflare.com/workers/observability/dev-tools/memory-usage/
