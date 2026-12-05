# Research: agent actions and decisions (step 8, feature 07)

> **Spike 0006 answered the open items (2026-12-04, [findings](../spikes/0006-agent-api-on-the-platform.md#findings)).** DO SQLite enforces foreign keys and cascades by default; `WITHOUT ROWID`, JSON checks, `RAISE(ABORT)` and `DELETE … LIMIT` work. The idempotency and `expected_version` semantics hold only inside `withTransaction` (both fail every round without it). Fingerprints need sorted-key serialisation, and labels decoded as sets. A full decision writes 16 rows (+1 per swept key) at ≤ 1 ms CPU; a replay 2. Read accounting is 0 rows for repeats with a 5-minute throttle. **Correction:** the Rate Limiting binding allows a call whenever the count is still at or below the limit, whatever its `delta`, so a bulk act can overshoot by its own size.

- **Question:** the reading-only part of research step 8. It covers the v1 action set (message state, labels, archive, soft-delete, `needs-human`), the decision record, idempotency keys and concurrency without claims, the audit of agent activity, exact act budgets, whether agent changes reach polling agents, and a schema and endpoint sketch. Already decided and not reopened here: read and act scopes, `act` requires `read`, no agent scope touches quarantine, release, sender policy, allowlist or purpose ([ADR 0006](../adr/0006-agent-identity-and-credentials.md), [ADR 0007](../adr/0007-sender-policy-and-untrusted-content.md)); no hard delete by agents; claims and leases deferred ([#3](https://github.com/Quick-Release/bnq-agent-inbox/issues/3)); webhooks deferred ([#2](https://github.com/Quick-Release/bnq-agent-inbox/issues/2)); the v1 notification is a polling cursor by **delivery sequence**; rate limits per principal (read 600 and act 120 per 60 s); agent-written decisions carry provenance and are not trusted.
- **Date researched:** 2026-12-04
- **Method:** I read primary sources only. Nothing was run on Cloudflare and no code was changed.
  - This repository at [`48f60bb`](https://github.com/Quick-Release/bnq-agent-inbox/tree/48f60bb7f9667ecd850067b7a08c99b002342ff9): `src/agent-api.ts`, `src/env.ts`, `src/authenticate.ts`, `src/inbox-do.ts`, `src/control.ts`.
  - From this repo's `node_modules`: `@cloudflare/workers-types` 5.20261201.1, `effect` 4.1.7, `@effect/sql-sqlite-do` 4.1.7.
  - Cloudflare docs on developers.cloudflare.com, fetched 2026-12-04 (unversioned): [Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), [Durable Objects alarms](https://developers.cloudflare.com/durable-objects/api/alarms/), [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).
  - RFCs from rfc-editor.org: [RFC 8620](https://www.rfc-editor.org/rfc/rfc8620.html) and [RFC 8621](https://www.rfc-editor.org/rfc/rfc8621.html) (JMAP), [RFC 9051](https://www.rfc-editor.org/rfc/rfc9051.html) (IMAP4rev2), [RFC 7162](https://www.rfc-editor.org/rfc/rfc7162.html) (CONDSTORE/QRESYNC), [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html) (HTTP semantics), [RFC 6585](https://www.rfc-editor.org/rfc/rfc6585.html), [RFC 6750](https://www.rfc-editor.org/rfc/rfc6750.html).
  - IETF [draft-ietf-httpapi-idempotency-key-header-09](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/09/) (21 November 2026; active WG draft, IESG state "I-D Exists", expires 25 May 2027).
  - Stripe [Idempotent requests](https://docs.stripe.com/api/idempotent_requests) (API v1 text), Gmail API [labels guide](https://developers.google.com/workspace/gmail/api/guides/labels) and [`users.messages.modify`](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/modify), OWASP [LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/) and the OWASP [Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html), NIST [SP 800-92 Rev. 1 ipd](https://csrc.nist.gov/pubs/sp/800/92/r1/ipd). All unversioned, fetched 2026-12-04.
- **Builds on:** [threat-model-mail-security.md](threat-model-mail-security.md) §1 (scope table) and §4 points 5 and 8; [identity-and-provisioning-contract.md](identity-and-provisioning-contract.md) §3 (rate limits) and §8 (control-plane audit); [cloudflare-agentic-inbox.md](cloudflare-agentic-inbox.md) §4 row 07. Sibling notes written in parallel: `agent-read-api.md` (step 7) and `mcp-interface.md` (step 9); where this note touches their ground it says so.

## Summary: what this implies

1. **Keep the v1 action set to three things: a message state, agent labels and decisions.** The state is one closed enum per message, shared by the inbox: `new` → `processed` | `ignored` | `needs_human`, any-to-any after that (section 1). **Drop archive** as a separate action: in Gmail and JMAP archive means "out of the inbox view", which `processed` and `ignored` already say. **Drop soft-delete from v1** (decision for the user): with no hard delete, it only hides mail from other agents, which is a tool an injected agent could use to bury a message; retention (feature 12) removes mail anyway. **No `seen` flag**: a principal's progress is its own delivery cursor, and per-principal read state is what the audit records (section 4).
2. **Labels are free-form but narrow:** 1–64 characters of `[a-z0-9._:-]`, starting with a letter or digit, at most 32 per message and 20 added or removed per request. That is stricter than JMAP keywords (1–255 printable ASCII, [RFC 8621 §4.1.1](https://www.rfc-editor.org/rfc/rfc8621.html#section-4.1.1)) on purpose: labels are agent-written text that other agents read, so a small charset leaves little room for injected prose. Facts the system computes (risky attachment, probable duplicate, authentication verdict, unparsed) stay typed fields, never labels, so an agent cannot forge or remove them.
3. **`needs_human` leads to a count, not a queue, in v1.** There is no human UI, and Banquinha sees no delivered mail (ADR 0007, 2026-12-03). Recommend: agents can list `needs_human` messages; `getInboxStatus` adds a `needs_human` count (no text); anything richer waits for the operator path (#4). **Release from quarantine stays never an agent action** (ADR 0006/0007): the agent that reads or releases quarantine is the injection channel the quarantine closes.
4. **A decision is structured with one bounded free-text field:** `summary` (≤ 4 KiB UTF-8, required), `data` (a JSON object, ≤ 16 KiB, optional), an optional `supersedes` decision id, and an optional state and label change applied in the same transaction. The server sets id (UUIDv7), principal id, credential key id, time and change sequence. **Append-only**: corrections are new decisions that supersede, enforced with an `UPDATE` trigger. Other agents read decisions as `"source": "agent"` with the principal, outside the `untrusted` object and never marked trusted ([threat model §4 point 5](threat-model-mail-security.md#what-to-do-in-api-and-mcp-responses)), cleaned on read like headers.
5. **Idempotency key on every act, scoped to (principal, inbox):** required (`400` when missing), 1–255 printable ASCII ([Stripe](https://docs.stripe.com/api/idempotent_requests) allows 255), kept 24 hours (config), with a fingerprint of operation, target and decoded body. Same key and same fingerprint → the stored response, not re-applied and not charged; same key, different fingerprint → `422` ([draft-09 §2.7](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-09#section-2.7)). Store **only successful results**: failures had no effect, so a retry re-evaluates. Expired keys are ignored on lookup and swept lazily inside act transactions, no alarm. No `409 in progress` case exists, because one `withTransaction` in the DO closes the input gate (`@effect/sql-sqlite-do` 4.1.7 `src/SqliteClient.ts` L199). On MCP the key is a tool argument, since a tool call cannot set an HTTP header.
6. **Concurrency without claims: last writer wins by default, with an optional precondition.** Each message carries a `version` (the inbox's change sequence at its last agent change, like IMAP's mod-sequence, [RFC 7162 §3.1](https://www.rfc-editor.org/rfc/rfc7162.html#section-3.1)). State changes and decisions accept `expected_version`; a mismatch is `409 version_mismatch` with the current state. Label add and remove commute and need none. This gives agents JMAP's `ifInState` ([RFC 8620 §5.3](https://www.rfc-editor.org/rfc/rfc8620.html#section-5.3)) per message, and is what claims (#3) can later build on.
7. **Audit every act in the inbox DO; aggregate reads.** One `activity` row per act request that reaches the DO, including replays, conflicts and budget refusals, with principal, key id, operation, target, outcome and change sequence; no request bodies or decision text (they live in `decisions`). Reads at up to 600 per minute per principal would be ~864,000 rows a day per busy principal, so record reads as daily counters per (principal, kind) plus, per message, the first and last read by each principal. Banquinha needs nothing new for step 8 beyond the `needs_human` count; how it reads activity is step 10.
8. **Exact daily act budget: build it in v1, cheaply.** The Rate Limiting binding stays the first gate in the Worker (approximate, per location, [Accuracy](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#accuracy)); the DO adds one counter row per (principal, UTC day), checked and incremented in the act transaction **after** the idempotency lookup, so a replay is never charged twice. Over budget: `429` with `Retry-After` until the next UTC midnight. The binding does support weighted requests (`delta`, [Weighted requests](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#weighted-requests)); v1 acts are one message each, so `delta` stays 1 for acts (search weighting is step 7's call).
9. **Agent changes become visible through a per-message change sequence, not a second notification cursor.** New mail stays on the delivery sequence (decided). The same `version` column that powers preconditions also lets the read API offer `changed_since=<seq>` (step 7 owns the endpoint), like IMAP `CHANGEDSINCE` ([RFC 7162 §3.1.4.1](https://www.rfc-editor.org/rfc/rfc7162.html#section-3.1.4.1)) or JMAP `/changes` ([RFC 8620 §5.2](https://www.rfc-editor.org/rfc/rfc8620.html#section-5.2)). It costs one integer column, one counter row and a partial index. Deletions by retention are not reported in v1 (no `VANISHED`); a gone message answers `404`.
10. **Endpoints:** `POST /v1/inboxes/{inboxId}/messages/{messageId}/state`, `/labels` and `/decisions` (the last can carry a state and labels, so "decide and mark processed" is one act, one key and one budget unit), plus `GET …/decisions` under read. Status codes: `200`/`201`; replay returns the stored status with an `Idempotency-Replayed: true` header (ours); `400` bad or missing key or body; `403 insufficient_scope` for read-only grants ([RFC 6750 §3.1](https://www.rfc-editor.org/rfc/rfc6750.html#section-3.1)); `404` no grant, unknown, quarantined or deleting; `409` version mismatch; `422` key reuse; `429` rate or daily budget (section 7).

**Unconfirmed, needs a local test (no Cloudflare):** that DO SQLite enforces `ON DELETE CASCADE` (foreign keys on) and supports `WITHOUT ROWID`, `json_valid`/`json_type` in `CHECK`, `RAISE()` in triggers and row-value `IN` deletes; and that a fingerprint over the schema-decoded body is stable across key order and whitespace.

**Unconfirmed, needs a spike on Cloudflare:** the CPU and rows-written cost of an act transaction with its sweep, and of a read counter upsert on every read, on a deployed DO.

---

## 1. The v1 action set

### Prior art

| System | Per-message state | Labels / keywords | Archive | Delete |
| --- | --- | --- | --- | --- |
| IMAP4rev2 | System flags `\Seen`, `\Answered`, `\Flagged`, `\Deleted`, `\Draft` ([RFC 9051 §2.3.2](https://www.rfc-editor.org/rfc/rfc9051.html#section-2.3.2)) | Keywords "defined by the server implementation"; the server "MAY permit the client to define new keywords" (§2.3.2) | Move to another mailbox | `\Deleted` then `EXPUNGE` |
| JMAP Mail | `$seen`, `$flagged`, `$answered`, `$draft`; `$junk`, `$notjunk`, `$phishing`, `$forwarded` from the IANA registry ([RFC 8621 §4.1.1](https://www.rfc-editor.org/rfc/rfc8621.html#section-4.1.1)) | Keywords: "a case-insensitive string of 1-255 characters in the ASCII subset %x21-%x7e", excluding `( ) { ] % * " \`; returned lower-case (§4.1.1) | Mailbox membership | `\Deleted` mail "MUST NOT be visible via JMAP" |
| Gmail API | `UNREAD`, `STARRED`, `IMPORTANT` are labels | `SYSTEM` and `USER` labels; "no `USER` label can be created with the same name as any `SYSTEM` label" ([labels guide](https://developers.google.com/workspace/gmail/api/guides/labels)); up to 100 label ids added and 100 removed per `modify` ([modify](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/modify)) | Not named in the guide; `INBOX` is a label that can be applied manually, so archive is removing it (**[inference]**) | `TRASH` label, then delete |
| `agentic-inbox` | `read`, `starred` columns; folders | None | `archive` folder | `delete_email`; no decision log, no `needs-human` ([cloudflare-agentic-inbox.md §4 row 07](cloudflare-agentic-inbox.md#4-per-feature-comparison)) |

All three mail systems model a **human's** view: seen or not, which folder. Our readers are agents working a queue, and the question other agents ask is "has someone dealt with this, and how?". That is a disposition, not a folder.

### Recommended set

| Action | v1? | Why |
| --- | --- | --- |
| Set message state: `new`, `processed`, `ignored`, `needs_human` | **yes** | The queue disposition feature 07 asks for. One closed enum, so other agents and Banquinha's count can rely on its meaning |
| Add and remove agent labels | **yes** | Open-ended categorisation (`invoice`, `supplier:acme`) without schema changes |
| Record a decision | **yes** | The provenance trail (section 2) |
| Archive | **drop** | Equals "state is not `new`": `processed` and `ignored` already take the message out of the default `state=new` listing |
| Soft-delete | **drop from v1** (decision for the user) | With no hard delete it only hides mail. Hiding is what `ignored` plus a default filter already does, visibly and with provenance. A hidden-by-default "deleted" bit lets an injected agent bury a message from the other agents; the message is still stored and still counts against quota until retention (12) removes it |
| `seen` / mark read | **drop** | Per inbox it is meaningless with several agents (one agent's read is not another's). Per principal it duplicates the principal's own delivery cursor and costs a row per (principal, message). The audit records who read what (section 4) |
| Flag / star | **drop** | `needs_human` or a label covers it |
| Release from quarantine | **never** | ADR 0006 table and ADR 0007 (Ingestion grilling): an agent that reads quarantine is the injection channel the quarantine closes, and an injected agent could release mail to itself. Release happens only as a side effect of Banquinha widening the sender policy |

**State transitions.** Every delivered message starts `new`. Any state may follow any other, including back to `new` (an agent handing a message back). A closed enum with free transitions keeps the server simple; the decision log, not the state machine, records why. Quarantined mail has no agent state: agents cannot address it, and a released message becomes delivered with state `new` (it is new mail to agents, ADR 0007).

**Naming.** `messages.state` already means delivered or quarantined in `1_init` ([`src/inbox-do.ts` L81](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/inbox-do.ts#L81)). The new column needs another name (this note uses `agent_state`) and a glossary entry (**Message state**: an agent's disposition of a delivered message) distinct from **Delivered**/**Quarantined**.

### Labels

- **Charset and length:** lower-case ASCII `[a-z0-9._:-]`, 1–64 characters, first character `[a-z0-9]`. Lower-case avoids JMAP's case-folding question; no spaces or punctuation beyond separators means a label cannot hold a sentence of instructions. `:` allows a namespace (`supplier:acme`).
- **Counts:** at most 32 labels per message and 20 added plus 20 removed per request (Gmail allows 100 each; agents need far fewer). Add an inbox-wide cap on distinct labels (for example 1,000) only if the step 7 listing of labels needs one. All numbers are config.
- **System facts are not labels.** Risky attachment, probable duplicate, authentication verdict, text source, unparsed: these are typed fields we compute (ADR 0005, 0007). Keeping them out of the label namespace means an agent can neither forge nor clear them, which Gmail achieves by reserving system label names.
- **Provenance:** each label row records the principal and key id that added it, and the read API returns it, so a label is attributable like a decision. Removing a label deletes its row; the `activity` row keeps the history.

### `needs_human` with no human UI

Feature 07 leaves this open. Options:

| Option | What happens | For | Against |
| --- | --- | --- | --- |
| **A. State only** | Agents list `state=needs_human`; nothing else | No work | Nobody human ever sees it |
| **B. A count in Banquinha** (recommended) | `getInboxStatus` adds `needs_human: N` (and perhaps the oldest one's time) | Banquinha can show "3 messages need attention" without showing attacker or agent text; fits ADR 0007's "Banquinha sees no delivered mail" | The human still has nowhere to read the message |
| **C. A metadata list in Banquinha** | A provisioning RPC lists `needs_human` message ids, times, author address and authentication verdict, like `listQuarantine` | Lets a customer find the mail in their own mail tooling by sender and date | Opens a second read path into delivered mail; decision summaries must stay out (agent text can carry attacker text) |
| **D. Wait for the operator path** (#4) | Staff look | No customer UI | Deferred; staff see customer mail |

`needs_human` is also the natural target of OWASP's "require a human to approve high-impact actions" ([LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)): an agent that is unsure parks the message instead of acting downstream.

---

## 2. The decision record

### Shape

| Field | Set by | Notes |
| --- | --- | --- |
| `id` | server | UUIDv7, like message ids (feature 04) |
| `message_id` | client (path) | Required in v1: every decision is about one delivered message. Inbox-level decisions can come later |
| `principal_id`, `key_id` | server, from the credential | ADR 0006: "the principal behind a request comes from the credential, never from a request field". The key id is public and safe to store ([`src/authenticate.ts` L27-L28](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/authenticate.ts#L27-L28)) |
| `recorded_at` | server | ms since epoch |
| `change_seq` | server | The inbox change sequence this decision took (section 6) |
| `idempotency_key` | client | Kept with the decision so an agent can find "the decision I made for request X" after a crash |
| `summary` | client | Free text, 1–4,096 bytes UTF-8, required: the "what and why" a later agent or human reads |
| `data` | client | Optional JSON **object**, ≤ 16 KiB serialized, depth ≤ 8: machine-readable outcome (`{"invoice_id": "…", "amount": …}`). Opaque to us |
| `supersedes` | client | Optional id of an earlier decision on the same message |
| `state`, `labels_added`, `labels_removed` | client, optional | Applied in the same transaction; recorded on the decision so the record says what it changed |

**Why both free text and JSON.** Free text alone is unqueryable and invites long prose; JSON alone loses the reason a later agent needs. A required short `summary` plus an optional opaque `data` object is the cheapest shape that serves both, and leaves the schema of `data` to each integration. The size limits keep a decision far below the DO's 8 MB row limit ([DO limits, SQL storage limits](https://developers.cloudflare.com/durable-objects/platform/limits/)) and bound what one decision can push into another agent's context.

### Immutable, append-only

The OWASP Logging Cheat Sheet asks for "tamper detection so you know if a record has been modified or deleted" ([Protection](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#protection)), and ADR 0002 says decisions are "written once, here". So: no update endpoint, an `UPDATE` trigger that aborts, corrections as new decisions with `supersedes`. A decision is deleted only with its message (retention, feature 12) or its inbox (`deleteAll()`); a message-level erasure (step 6) would delete them too, since a decision about a message can quote personal data from it. That is a deliberate trade: decisions are mail data, not a permanent audit trail; the permanent trail is the `activity` row, which holds no free text (section 4).

### How other agents read them

- Returned with the message (or from `GET …/decisions`) as JSON values only, each with `"source": "agent"`, `principal_id`, `key_id`, `recorded_at`, **outside** the `untrusted` object and **not** marked trusted ([threat model §4 point 5](threat-model-mail-security.md#what-to-do-in-api-and-mcp-responses)). OpenAI's guidance covers this case: "treat … text from other agents as untrusted input, even when they arrive through an authenticated service" (quoted in [threat model §4](threat-model-mail-security.md#what-the-primary-sources-say)).
- **Store raw, clean on read**, like headers (ADR 0007, "Clean-up runs on read"): strip C0/C1 controls (keep newline and tab in `summary`), bidi and invisible characters, NFC, flag when anything changed. The Logging Cheat Sheet's rule for data from another trust zone is the same: validate, encode for the output format, limit size ([Event collection](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#event-collection)).
- `data` is returned as the JSON object it was written as; its string values get the same clean-up.
- Banquinha never sees `summary` or `data` in v1 (section 1, option B).

---

## 3. Idempotency and concurrency

### What the sources say

- **IETF draft-09** (an active httpapi WG draft, not yet with the IESG). The key "MUST be unique and MUST NOT be reused with another request with a different request payload"; "a resource MAY define what makes a key unique" (§2.2). The resource "SHOULD define such expiration policy and publish it" (§2.3). It "MAY compute a fingerprint of the request payload"; on mismatch it fails the request (§2.4). Missing key → `400`; reuse with a different payload → `422`; retry while the first is still processing → `409` (§2.7). Clients must correct the request before retrying, except after `409` ([draft-09](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-09)).
- **Stripe (API v1).** Keys "up to 255 characters long"; it "saves the status code and body of the first request … after endpoint execution begins", including `500`s; keys can be removed "after they're at least 24 hours old", after which a reused key is a new request; parameters are compared and a mismatch errors; validation failures and concurrent conflicts are not saved and can be retried ([Idempotent requests](https://docs.stripe.com/api/idempotent_requests)).
- **HTTP.** `POST` is not idempotent, and "a client SHOULD NOT automatically retry a request with a non-idempotent method unless it has some means to know that the request semantics are actually idempotent" ([RFC 9110 §9.2.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)). The key is that means.

### Recommended semantics

1. **Required on every act** (state, labels, decisions); `400 idempotency_key_required` when missing. On HTTP it is the `Idempotency-Key` header (an Effect `HttpApiEndpoint` takes a `headers` schema, `effect` 4.1.7 `src/http-api/HttpApiEndpoint.ts` L1213). On MCP it is a required tool argument, because an MCP tool call carries no per-call HTTP headers (for `mcp-interface.md`). Both reach the DO as the same argument.
2. **Format:** 1–255 characters, printable ASCII (`%x21-7E`); recommend a UUID, as the draft and Stripe do. We do not require the draft's Structured Field string quoting (§2.1) in v1, since agent clients will send a bare UUID; **accept both** a bare token and a quoted sf-string. (Decision for the user if strict draft conformance matters.)
3. **Scope:** (principal, inbox). The table lives in the inbox DO, so the inbox is implicit; the principal is part of the key so two agents cannot collide, and one cannot learn another's keys.
4. **Fingerprint:** SHA-256 over the operation name, the target message id and the body **after** schema decoding, serialised with sorted keys. Same key on another endpoint or message → `422`. **Unconfirmed** (local test): stability of that serialisation.
5. **What is stored:** only successful results (`200`/`201`, status and body). Everything else (`400`, `404`, `409`, `422`, `429`) had no effect, so a retry re-evaluates; this is Stripe's rule for validation failures, extended to our conflicts. A precondition failure is therefore not "stuck" on its key: the client reads the new version and, since its body changes, uses a new key (the draft's "clients MUST correct the requests").
6. **Retention:** 24 hours (config), published in the API docs (draft §2.3). After expiry the key is unknown and the request runs again, as at Stripe. Agents retry within minutes, so 24 h is generous.
7. **Replay:** return the stored status and body, plus `Idempotency-Replayed: true` (our header name, so clients and the audit can tell). The replay is not charged to the daily budget (section 5) and is recorded in `activity` with outcome `replayed`.
8. **No `409 in progress`.** Lookup, apply and store run in one `sql.withTransaction`, which in `@effect/sql-sqlite-do` 4.1.7 uses `storage.transaction()` and "closes the input gate, blocking dispatcher tasks until it completes" (`src/SqliteClient.ts` L8-L9, L199). A second request with the same key waits and then sees the stored row.

### Expiry: lazy sweep, not an alarm

- A DO has **one** alarm: "Each Durable Object is able to schedule a single alarm at a time", and `setAlarm` "will override the existing alarm" ([alarms, Background](https://developers.cloudflare.com/durable-objects/api/alarms/#background), [setAlarm](https://developers.cloudflare.com/durable-objects/api/alarms/#setalarm)). The inbox DO already uses its alarm for quarantine cleanup ([`src/inbox-do.ts` L409-L414](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/inbox-do.ts#L409-L414)); sharing it means a scheduler table. Each `setAlarm()` is also a billed row write ([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
- **Recommend:** correctness never depends on the sweep, because lookups check `expires_at > now`. Each act transaction then deletes at most 50 expired keys (and budget rows older than two days) through the `expires_at` index. An idle inbox keeps its expired keys until the next act or the daily retention fan-out (feature 12) visits it; that is at most one day of rows (worst case 120 × 1,440 = 172,800 per principal), each small.
- Use `DELETE … WHERE (principal_id, idem_key) IN (SELECT … ORDER BY expires_at LIMIT 50)`; `DELETE … LIMIT` needs a compile option we cannot assume. **Unconfirmed** (local test): row-value `IN` on DO SQLite.

### Concurrency without claims

Several agents may act on one inbox; claims are deferred (#3). Options:

| Option | Works how | Fit |
| --- | --- | --- |
| Last writer wins | Each write applies | Fine for commutative changes (label add/remove, appending decisions). For state, two agents can both "process" a message, and the second silently overwrites `needs_human` with `processed` |
| `If-Match` / `ETag` → `412` | Strong comparison; "to prevent the 'lost update' problem" ([RFC 9110 §13.1.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1), [§15.5.13](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.13)); `428` can make it mandatory ([RFC 6585 §3](https://www.rfc-editor.org/rfc/rfc6585.html#section-3)) | Standard on HTTP, but headers are not available to MCP tool calls |
| JMAP `ifInState` | Whole-type state string; mismatch → `stateMismatch` ([RFC 8620 §5.3](https://www.rfc-editor.org/rfc/rfc8620.html#section-5.3)) | Too coarse: any change anywhere in the inbox fails every conditional write |
| IMAP `UNCHANGEDSINCE` | Per-message mod-sequence; the store "MUST NOT be performed" if the message changed ([RFC 7162 §3.1.3](https://www.rfc-editor.org/rfc/rfc7162.html#section-3.1.3)) | Per message, exactly the granularity we need |

**Recommend:** a per-message `version` (the inbox change sequence of its last agent change, 0 at delivery), returned on every read. `state` and `decisions` accept an optional `expected_version` body field (works on HTTP and MCP alike); a mismatch is `409 version_mismatch` whose body carries the current `agent_state`, `version` and latest decision id, so the agent can re-read and decide ([RFC 9110 §15.5.10](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.10): `409` "should generate content that includes enough information for a user to recognize the source of the conflict"). `409` rather than `412` because the precondition is in the body, not a header field. Optional in v1, not `428`-mandatory: single-agent inboxes should not pay a read before every write. Tool descriptions should tell agents to send it. Labels take no precondition. This is the "fencing token" idea of feature 07 in miniature: a claim (#3) can later be a version-checked state write plus a lease.

---

## 4. Audit of agent activity

### Where

ADR 0002 puts the inbox activity audit (reads and decisions) in the inbox DO and the control-plane audit in D1 (`control_audit`, [`src/control.ts` L52-L80](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/control.ts#L52-L80)). `sender_policy_changes` in `1_init` ([`src/inbox-do.ts` L52-L59](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/inbox-do.ts#L52-L59)) is the model: an integer-keyed append-only table, written in the same transaction as the change it records.

### What an act row records

Following the Logging Cheat Sheet's "when, where, who and what" ([Event attributes](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#event-attributes)): time, principal id, credential key id, request id (the Worker's `cf-ray` or our own), operation, message id, outcome (`ok`, `replayed`, `version_mismatch`, `budget_exhausted`, `invalid`, `not_found`), the change sequence it took, and small typed details (from and to state; labels added and removed; decision id). **Never** the token (the Cheat Sheet excludes "access tokens", [Data to exclude](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#data-to-exclude)), and **never** decision text: the row must outlive the decision's personal data (section 2). No foreign key to `messages`, so rows survive retention. OWASP LLM06 asks exactly for this: "Log and monitor the activity of LLM extensions and downstream systems" ([LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)).

Failures that never reach the DO (`401`, `403`, binding `429`) belong to Workers Logs (feature 13), not the DO, since they are not inbox activity and the DO would have to be woken just to log them.

### Reads: aggregate, do not log per request

- **Volume:** read is 600 per 60 s per principal (ADR 0006), so a busy principal could write ~864,000 rows a day into one inbox DO. Rows written cost "$1.00 / million rows" beyond 50 million a month included ([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)); storage is capped at 10 GB per object ([limits](https://developers.cloudflare.com/durable-objects/platform/limits/)). Per-request rows would grow without bound and compete with mail for the object's space.
- **Recommend two bounded tables:**
  - `read_counters(principal_id, day, kind)` with a count: lists, searches, change polls, per UTC day.
  - `message_reads(message_id, principal_id)` with first and last read time and a count, written when a principal fetches a message body, attachment or raw MIME. Bounded by messages × principals, deleted with the message. This is the access record a data-protection request needs ("who read this mail?").
- Each is still one upsert (one row written) per read; the saving is in storage, not writes. If the write cost matters, update `message_reads.last_read_at` at most every few minutes, like `credentials.last_used_at` ([`src/authenticate.ts` L97-L106](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/authenticate.ts#L97-L106)). Per-request detail goes to Workers Logs.
- These are step 7's endpoints; this note only says what the DO needs.

### Retention and Banquinha (list only; design is step 10)

- `activity` rows: kept longer than mail (they hold no content), for a config period set in step 6/10; NIST SP 800-92 Rev. 1 (still an initial public draft from 2023) only asks that "records are stored for the required period of time" ([ipd](https://csrc.nist.gov/pubs/sp/800/92/r1/ipd)), and the Cheat Sheet says logs "must not be kept beyond" the retention period ([Disposal of logs](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#disposal-of-logs)). Deleting the inbox purges them with everything else.
- `decisions`, `message_labels`, `message_reads`: deleted with their message.
- What step 8 needs from Banquinha's side: the `needs_human` count in `getInboxStatus` (section 1). A `listActivity(inbox, cursor)` provisioning RPC (metadata only: who, when, operation, outcome, message id) is the obvious shape for step 10, but not needed to build the actions.

---

## 5. Act budgets

- **First gate: the binding**, in the Worker before the DO call, keyed by principal (`charge(env.AGENT_ACT_LIMIT, principal)`; `charge` is at [`src/agent-api.ts` L95-L99](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/agent-api.ts#L95-L99), and `AGENT_ACT_LIMIT` is bound but unused, [`src/env.ts` L46-L48](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/env.ts#L46-L48)). It is approximate: "Counts are eventually consistent … Requests can exceed your configured limit", and "Other Cloudflare locations maintain separate counts" ([Accuracy](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#accuracy), [Locality](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#locality)). For one strict limit the docs say "implement a rate limiter with Durable Objects" ([Strict limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#strict-limits)). Replays are charged to the binding (it runs before we know it is a replay); that costs nothing real.
- **Weighted requests are supported:** "The `delta` sets how much the call counts toward the limit, and defaults to `1`", must be a positive integer, and "a call that returns `success: false` does not add to the count" ([Weighted requests](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#weighted-requests); typed in `@cloudflare/workers-types` 5.20261201.1 `index.d.ts` L16411-L16419). Every v1 act touches one message, so `delta: 1`. If bulk acts come later, `delta` = number of messages.
- **Exact daily budget in v1: yes, cheaply.** The research index already carries "exact daily act budgets in the inbox DO" into the Agent API unit. It is one row per (principal, UTC day) in a table the act transaction already touches:
  1. idempotency lookup → replay returns here, **not charged**;
  2. `SELECT used FROM act_budget WHERE principal_id = ? AND day = ?` → over the limit: `429 daily_budget_exhausted`, `Retry-After` = seconds to the next UTC midnight ([RFC 9110 §10.2.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3)), an `activity` row, nothing else;
  3. validate (message delivered, version) → `404`/`409`, not charged;
  4. apply, `INSERT … ON CONFLICT DO UPDATE SET used = used + 1`, store the idempotency row, write `activity`: one transaction.
- **Only applied acts are charged.** Failed attempts are bounded by the binding (120 per minute) and visible in `activity`.
- **Default:** a config value per inbox (for example 2,000 acts per principal per inbox per day); a decision for the user. Budget per (principal, inbox), not per principal across inboxes: the DO only sees its own inbox, and a cross-inbox exact count would need a per-principal DO (rejected in [identity note §3](identity-and-provisioning-contract.md#where-strict-limits-belong)).
- The two `429`s carry a machine-readable reason (`rate_limited` vs `daily_budget_exhausted`) and the right `Retry-After`; the current wrapper sets `Retry-After: 60` only when it is absent ([`src/agent-api.ts` L216-L220](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/agent-api.ts#L216-L220)), so the budget error must set its own.

---

## 6. Visibility of agent changes to polling agents

- **Without it**, an agent polling by delivery sequence never learns that another agent processed a message it saw earlier, unless it re-reads that message. With several agents per inbox and no claims, that is the duplicate-work case.
- **Prior art:** IMAP CONDSTORE gives each message a mod-sequence "updated by the server whenever a metadata item is modified" and lets clients fetch "only … messages that have a mod-sequence bigger than" a value ([RFC 7162 §3.1](https://www.rfc-editor.org/rfc/rfc7162.html#section-3.1), [§3.1.4.1](https://www.rfc-editor.org/rfc/rfc7162.html#section-3.1.4.1)); QRESYNC adds `VANISHED` for expunges (§3.2.10). JMAP `/changes` returns created, updated and destroyed ids since a state, with `cannotCalculateChanges` when it cannot, and servers "SHOULD be able to calculate changes from any state string … within the last 30 days" ([RFC 8620 §5.2](https://www.rfc-editor.org/rfc/rfc8620.html#section-5.2)).
- **Recommend (v1):** keep new-mail notification on the delivery sequence (decided). Add an inbox-wide `change_counter` and set `messages.version` to the next value on every agent change (state, label, decision). The read API (step 7) then offers `changed_since=<version>` on the listing, ordered by version, with a partial index `WHERE version > 0`. That is CONDSTORE without `VANISHED`: a message deleted by retention simply stops appearing, and fetching it answers `404`. A redundant change (setting the state it already has, adding a label it has) does not bump the version, as RFC 7162 recommends (§3.1).
- **Why now and not later:** the version is needed anyway for preconditions (section 3), so the change feed costs only the index and the query; adding it after the first deploy would mean a migration on every inbox DO.

---

## 7. Schema and endpoint sketch

### DO additions to `1_init` (edited in place; no DO deployed yet, [`src/inbox-do.ts` L31-L37](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/inbox-do.ts#L31-L37))

```sql
-- On messages (new columns):
agent_state TEXT NOT NULL DEFAULT 'new'
  CHECK (agent_state IN ('new', 'processed', 'ignored', 'needs_human')
         AND (agent_state = 'new' OR state = 'delivered')),
version INTEGER NOT NULL DEFAULT 0,          -- change_counter value of the last agent change

CREATE INDEX messages_agent_state ON messages(agent_state, delivery_sequence) WHERE state = 'delivered';
CREATE INDEX messages_changed ON messages(version) WHERE version > 0;

CREATE TABLE change_counter (id INTEGER PRIMARY KEY CHECK (id = 1), last_value INTEGER NOT NULL);
INSERT INTO change_counter (id, last_value) VALUES (1, 0);

CREATE TABLE message_labels (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 64
    AND label GLOB '[a-z0-9]*' AND label NOT GLOB '*[^a-z0-9._:-]*'),
  added_by TEXT NOT NULL,                     -- principal id
  added_key_id TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, label)
) WITHOUT ROWID;
CREATE INDEX message_labels_label ON message_labels(label, message_id);

CREATE TABLE decisions (
  id TEXT PRIMARY KEY,                        -- UUIDv7
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  change_seq INTEGER NOT NULL,
  summary TEXT NOT NULL CHECK (length(CAST(summary AS BLOB)) BETWEEN 1 AND 4096),
  data TEXT CHECK (data IS NULL OR (json_valid(data) AND json_type(data) = 'object'
                                    AND length(CAST(data AS BLOB)) <= 16384)),
  supersedes TEXT REFERENCES decisions(id),
  -- What this decision changed, as JSON {state?, labels_added?, labels_removed?}.
  applied TEXT NOT NULL CHECK (json_valid(applied))
);
CREATE INDEX decisions_message ON decisions(message_id, recorded_at);
CREATE TRIGGER decisions_append_only BEFORE UPDATE ON decisions
  BEGIN SELECT RAISE(ABORT, 'decisions are append-only'); END;

CREATE TABLE idempotency_keys (
  principal_id TEXT NOT NULL,
  idem_key TEXT NOT NULL CHECK (length(idem_key) BETWEEN 1 AND 255),
  fingerprint TEXT NOT NULL,                  -- hex SHA-256 of operation, target, decoded body
  status INTEGER NOT NULL CHECK (status BETWEEN 200 AND 299),
  response TEXT NOT NULL,                     -- the stored JSON body
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (principal_id, idem_key)
) WITHOUT ROWID;
CREATE INDEX idempotency_keys_expiry ON idempotency_keys(expires_at);

CREATE TABLE act_budget (
  principal_id TEXT NOT NULL,
  day INTEGER NOT NULL,                       -- floor(ms / 86_400_000), UTC
  used INTEGER NOT NULL CHECK (used >= 0),
  PRIMARY KEY (principal_id, day)
) WITHOUT ROWID;

CREATE TABLE activity (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  principal_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  request_id TEXT,
  operation TEXT NOT NULL CHECK (operation IN ('set_state', 'labels', 'record_decision')),
  message_id TEXT,                            -- no FK: outlives the message
  outcome TEXT NOT NULL CHECK (outcome IN
    ('ok', 'replayed', 'version_mismatch', 'budget_exhausted', 'invalid', 'not_found')),
  change_seq INTEGER,
  details TEXT CHECK (details IS NULL OR json_valid(details))   -- typed, never free text
);
CREATE INDEX activity_at ON activity(at, id);

CREATE TABLE read_counters (
  principal_id TEXT NOT NULL, day INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('list', 'search', 'changes', 'decisions')),
  count INTEGER NOT NULL,
  PRIMARY KEY (principal_id, day, kind)
) WITHOUT ROWID;

CREATE TABLE message_reads (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL,
  first_read_at INTEGER NOT NULL, last_read_at INTEGER NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (message_id, principal_id)
) WITHOUT ROWID;
```

Notes:
- A trigger can keep a `needs_human` count on `delivered_usage`-style lines for `getInboxStatus`, or a `COUNT(*)` over `messages_agent_state` is enough (it is indexed).
- A release resets nothing: a quarantined message is always `new` (the `CHECK`), and its version stays 0 until an agent changes it.
- **Unconfirmed** (local test): `ON DELETE CASCADE` relies on foreign keys being enforced in DO SQLite; the existing `attachments` table already assumes it ([`src/inbox-do.ts` L107](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/inbox-do.ts#L107)), so one test covers both.

### DO RPC methods

`setState`, `changeLabels`, `recordDecision`, each `(actor: { principalId, keyId, requestId }, idempotencyKey, messageId, input, budget) → { status, body, replayed }`, each one `sql.withTransaction` running the steps of section 5. The actor comes from the Worker, which took it from the credential; the DO trusts its caller as it does for provisioning RPCs. Each returns the HTTP status to use, so HTTP and MCP map outcomes the same way.

### HTTP endpoints (Effect `HttpApi`, an `actions` group behind `Authorization`)

| Endpoint | Body | Success | Scope |
| --- | --- | --- | --- |
| `POST /v1/inboxes/{inboxId}/messages/{messageId}/state` | `{ state, expected_version? }` | `200 { message: { id, agent_state, version, labels } }` | act |
| `POST /v1/inboxes/{inboxId}/messages/{messageId}/labels` | `{ add?: string[], remove?: string[] }` (≤ 20 each, at least one non-empty) | `200 { message: … }` | act |
| `POST /v1/inboxes/{inboxId}/messages/{messageId}/decisions` | `{ summary, data?, supersedes?, state?, labels?: { add?, remove? }, expected_version? }` | `201 { decision, message }` | act |
| `GET /v1/inboxes/{inboxId}/messages/{messageId}/decisions` | — | `200 { decisions: […] }` (paged with step 7's cursor style) | read |

All `POST`s declare `headers: Schema.Struct({ "idempotency-key": … })`. Errors are `Schema.Error` classes with `httpApiStatus`, as `TooManyRequests` already is ([`src/agent-api.ts` L39-L41](https://github.com/Quick-Release/bnq-agent-inbox/blob/48f60bb7f9667ecd850067b7a08c99b002342ff9/src/agent-api.ts#L39-L41)):

| Status | Code | When |
| --- | --- | --- |
| `200` / `201` | — | Applied, or replayed (`Idempotency-Replayed: true`) |
| `400` | `idempotency_key_required`, `invalid_request` | Missing or malformed key; body fails the schema (label charset, sizes, `data` not an object) |
| `403` | `insufficient_scope` | The principal has a read grant on the inbox but no act grant ([RFC 6750 §3.1](https://www.rfc-editor.org/rfc/rfc6750.html#section-3.1): "The resource server SHOULD respond with the HTTP 403 (Forbidden) status code"). Not a probe leak: the principal can already see the inbox |
| `404` | `not_found` | No grant on the inbox (same answer as unknown, ADR 0006); unknown, quarantined or retention-deleted message; inbox being deleted. `supersedes` naming a decision on another message is a `400` |
| `409` | `version_mismatch` | `expected_version` differs; body has the current `agent_state`, `version`, latest decision id |
| `422` | `idempotency_key_reused` | Same key, different fingerprint (draft-09 §2.7) |
| `429` | `rate_limited` / `daily_budget_exhausted` | Binding (`Retry-After: 60`) / DO budget (`Retry-After` to UTC midnight) |

Paused inboxes accept acts (glossary: paused "refuses new mail; agents still read and act").

---

## Open for a spike (needs Cloudflare)

1. **Cost of an act on a deployed DO:** CPU time and rows written for `recordDecision` with state, two labels, the idempotency row, the budget upsert, `activity` and a 50-key sweep; compare with the rows-written estimate.
2. **Cost of read accounting:** rows written per read with the `message_reads` upsert, with and without the "every few minutes" throttle.
3. **Binding `delta`** if bulk acts are ever added: that a `delta > 1` call is refused once the count is at the limit and is not added when refused (docs say so; spike 0005 only exercised `delta` 1).

## Open for a local test (no Cloudflare)

4. DO SQLite (workerd in `vitest-pool-workers`): foreign keys and `ON DELETE CASCADE` enforced; `WITHOUT ROWID`; `json_valid`/`json_type` inside `CHECK`; `RAISE(ABORT)` in a `BEFORE UPDATE` trigger; `DELETE … WHERE (a, b) IN (SELECT … LIMIT 50)`.
5. Fingerprint stability: two bodies differing only in key order and whitespace produce the same fingerprint after Effect schema decoding; a different `supersedes` or label order does not (or does, if label sets are sorted first: pick one and test it).
6. Concurrency: two `recordDecision` calls on one DO with the same key, started together, produce one decision and one replay; two with different keys and the same `expected_version` produce one `201` and one `409`.
7. The `Idempotency-Key` header through `HttpApiEndpoint` `headers` (lower-case name) and the wrapper's `Retry-After` handling for the budget `429`.

## Decisions for the user

1. **Soft-delete in v1:** drop it (recommended; `ignored` covers hiding, retention covers removal), or keep a restorable `hidden` flag hidden by default from listings.
2. **`needs_human`:** a count in `getInboxStatus` (recommended), a metadata list RPC for Banquinha, or nothing until the operator path.
3. **Daily act budget default** per (principal, inbox): a number (for example 2,000), and whether it is per inbox config set by Banquinha or a global config value.
4. **Read accounting:** per-message first/last read per principal plus daily counters (recommended), counters only, or per-request rows.
5. **Retention of `activity` rows** (with step 6): a fixed period independent of mail retention, or the same as mail.
6. **Preconditions:** optional `expected_version` (recommended) or mandatory on state changes (`428`-style refusal when absent).
7. **Idempotency key format:** accept a bare token as well as the draft's sf-string (recommended), or the draft's form only.
8. **Decision size limits:** `summary` 4 KiB and `data` 16 KiB, or other numbers.

## Proposed ADR and feature changes (not edited here)

- **ADR 0006:** add to the scope table that act requires an idempotency key; read-only grants on act endpoints answer `403 insufficient_scope`, no grant `404`; the daily act budget lives in the inbox DO per (principal, inbox) and replays are not charged.
- **ADR 0002:** the inbox DO also holds idempotency keys, act budgets, read counters and `message_reads`; decisions and labels are deleted with their message, `activity` rows are not.
- **ADR 0007:** labels are agent-written, restricted to `[a-z0-9._:-]{1,64}`, carry provenance, and system facts are never labels; decisions are cleaned on read; Banquinha never sees decision text.
- **New ADR (agent actions and decisions):** the state enum and free transitions; archive, soft-delete and `seen` dropped; append-only decisions with `supersedes`; idempotency semantics (scope, 24 h, success-only storage, `422`); optional per-message version with `409`; change sequence for `changed_since`.
- **GLOSSARY.md:** **Message state** (an agent's disposition: new, processed, ignored, needs human), distinct from **Delivered**/**Quarantined**; **Decision**; **Agent label**; **Idempotency key**; **Version** (or **Change sequence**), distinct from **Delivery sequence**.
- **Feature 07:** replace "archive or soft-delete" with the outcome of decision 1; answer both open questions (decision shape, `needs_human`).
- **Feature 06 / `agent-read-api.md`:** list filter `agent_state`, `label`; `changed_since`; return `agent_state`, `version`, labels with provenance and decisions as `"source": "agent"`.
- **Feature 10 / `mcp-interface.md`:** the idempotency key and `expected_version` are tool arguments; tool annotations: state and label tools `idempotentHint: true` (given the key), none `destructiveHint`.
- **Feature 13:** `activity`, `read_counters` and `message_reads` are the inbox activity audit; Workers Logs carries `401`/`403`/binding-`429`.
- **`src/env.ts` / config:** `AGENT_ACTION_LIMITS` (daily budget, idempotency retention, label and decision limits).
