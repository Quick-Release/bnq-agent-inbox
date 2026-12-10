# Processing facts sheet

For the lawyer or DPO who writes Banquinha's **Art. 28 DPA annex** and
Quick-Release's two **Art. 30 records** (as processor for organizations, and as
controller of its own service data). It states what the service does as built,
not what we would like it to do. Decisions behind it:
[ADR 0010](../adr/0010-data-protection-retention-and-erasure.md) (data
protection), [ADR 0011](../adr/0011-observability-logs-and-alerts.md) (logs),
[ADR 0007](../adr/0007-sender-policy-and-untrusted-content.md) (quarantine);
the research is [data-protection.md](../research/data-protection.md).

**Not legal advice.** Every point marked **(working position: lawyer/DPO to
confirm)** is our proposal, not a settled position. The co-founders decide
each one before go-live on the go-live map
([#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84)); a lawyer
or DPO reviews them after launch (go-live list in
[docs/research/README.md](../research/README.md#before-go-live)).

**Kept true by a test.** `test/processing-facts-sheet.test.ts` checks every
period in the first table below against the config value it names, fails if
the config gains a time value this sheet lacks (unless the test lists it as
not a retention period), and fails if the sheet mentions a duration that is
in neither table. It compares durations by length only, so a sentence that
gives one row's period to another thing is not caught; the code constants in
the second table are not checked against the code. Change a period in the config
and this sheet must change with it.

## Roles

**(working position: lawyer/DPO to confirm)**

| Party | Role |
| --- | --- |
| Each **organization** (in Banquinha) | Controller of the mail in its inboxes, of the decisions its agents write, and of the access records. It chooses the purpose (the inbox's `purpose` field), who reads (grants to agent principals) and how long mail is kept (the inbox's retention period). |
| **Quick-Release** | Processor for each organization. Controller only of its own service data: operational logs, the failed-authentication IP block list, abuse handling. If Banquinha turns out to be a separate legal entity, Banquinha is the processor and Quick-Release its sub-processor. |
| **Cloudflare, Inc.** | Quick-Release's sub-processor (Cloudflare DPA v6.4 §2.3–2.4). |
| Cloudflare's own sub-processors | Further sub-processors. Its published list names, for the Developer Platform, Google LLC and Oracle America besides its affiliates (as read for data-protection.md; check the current list). |
| Agents (principals the organization creates and grants) | The organization's own recipients. What an agent does with mail (for example sending it to an LLM provider) is the organization's processing, not ours. |

## Data subjects

- **Senders** of mail to an inbox address, and anyone named in a message's
  headers, body or attachments.
- **The organization's Banquinha users**, whose user id, role and
  impersonation flag are recorded when they call the provisioning methods
  (control audit) or change an inbox's sender policy.
- People whose name an organization writes into free text it controls: an
  inbox's purpose, an inbox's address (local part), a principal's name or
  description, a credential's label.

## Data

Everything is stored in the EU jurisdiction: D1, R2, Queues and the deletion
Workflow are created with `jurisdiction: "eu"` in `alchemy.run.ts`, and each
inbox Durable Object is created in the EU jurisdiction by the code
(`inboxStub` in `src/inbox-do.ts`) and checks it runs there.
Processing (the SMTP edge, the Worker, logs) can happen anywhere; see
[Transfers](#transfers).

| Where | What, as personal data |
| --- | --- |
| Raw mail in R2 (`<inbox>/<message>/raw.eml`, `att/<n>`) | The whole message as received, its decoded attachments, and object metadata holding the envelope sender and recipient. |
| Each message's row in its inbox Durable Object | Envelope sender and recipient; `From`, `To`, `Cc`, `Reply-To`, `Subject`, `Date`, `Message-ID`, `In-Reply-To`, `References`, `List-Id`; the author's address; the body text (up to 1 MiB); the authentication record, which holds the **sending server's IP address**. A full-text index over the subject, body, author and attachment names (delivered mail only). |
| Quarantined mail | The same. After expiry it becomes a **stub**: body, attachments and R2 objects are deleted; headers, addresses, the verdict and the sending IP stay. |
| Agents' work on a message | Labels (agent-chosen names), decisions (agent-written summary and data, which may quote the mail), message state, `message_access` (which principal read the body or an attachment, first and last time). |
| Inbox records | Act audit (time, principal, key id, operation, message id, outcome, label names added or removed, decision ids); read counters (UTC day, principal, operation, count); sender allowlist (addresses or domains) and its change history (the entries, the acting user's id); stored act responses for idempotent retries. |
| Control plane (D1) | Inboxes (purpose, retention period); addresses (local parts, kept as tombstones); principals (name, description); credentials (key id, SHA-256 of the token, label, last use); grants; the control audit (acting user id, role, impersonation flag, request ids, method, target and details such as the local part or a principal's name); dead letters (the queued pointer, which holds the envelope sender and recipient); the erasure ledger (ids only). |
| Logs and platform analytics | See [The platform's own copies](#the-platforms-own-copies). Our own log events carry no addresses, client IPs, subjects, bodies, search text or tokens (ADR 0011, pinned by `test/log-events.test.ts`). |

**Not processed:** Banquinha never sees delivered mail content (ADR 0007);
`findMessages` returns metadata only. Agents cannot delete mail (ADR 0009).
There is no Analytics Engine dataset. There is no application-level
encryption key; Cloudflare encrypts at rest.

## Periods set by our config

Each period is a config value; the column names it.
`retention-limits.ts` holds `retentionLimits`; `ingestion-limits.ts` holds
`ingestionLimits`; `identity-limits.ts` holds `agentActionLimits` and
`identityLimits`. The numbers are **(working position: lawyer/DPO to
confirm)**.

| What | Period | Counted from | Config value | Enforced by |
| --- | --- | --- | --- | --- |
| Delivered mail and its stubs, default | 90 days | Delivery (a release counts as delivery); stubs from arrival | `retentionLimits.mailRetentionDays.default` | Scheduled run, each inbox's maintenance call |
| Shortest period an organization may choose | 7 days | As above | `retentionLimits.mailRetentionDays.min` | `createInbox` and `updateInbox` refuse less with `invalid_input` |
| Longest period an organization may choose | 730 days (2 years) | As above | `retentionLimits.mailRetentionDays.max` | `createInbox` and `updateInbox` refuse more with `invalid_input` |
| Quarantined content (body, attachments, raw mail) | 30 days | Arrival | `ingestionLimits.quarantineExpirySeconds` | Scheduled run stubs it (ADR 0007) |
| Act audit rows | 365 days | Each act | `retentionLimits.servicePeriodsDays.actAudit` | Scheduled run, maintenance call |
| Read counters | 90 days | Their UTC day | `retentionLimits.servicePeriodsDays.readCounters` | Scheduled run, maintenance call |
| Acting user id in sender-policy changes (the change itself stays while the inbox lives) | 365 days | The change | `retentionLimits.servicePeriodsDays.policyChangeActingUser` | Scheduled run replaces it with `removed` |
| Control audit rows | 365 days | Each call | `retentionLimits.servicePeriodsDays.controlAudit` | Scheduled run, control-plane job |
| Dead letters | 14 days | Arrival in the dead-letter queue | `retentionLimits.servicePeriodsDays.deadLetters` | Scheduled run, control-plane job; also deleted with their inbox, and one arriving after its inbox was deleted is not stored |
| Name, description, label and token hash of deleted principals and ended credentials | 365 days | The principal's deletion; the credential's revocation or expiry, whichever is first | `retentionLimits.servicePeriodsDays.endedPrincipalsAndCredentials` | Scheduled run anonymises them; the rows stay |
| Orphaned raw mail (accepted but never stored by its inbox) | 14 days | Arrival | `retentionLimits.servicePeriodsDays.orphanedRawMail` | Scheduled run, control-plane job |
| R2 backstop: any mail object | 760 days | Upload | `retentionLimits.storageBackstopDays` | The mail bucket's one lifecycle rule (`mailBackstopRule`) |
| Erasure ledger entries | 60 days | The erasure or purge | `retentionLimits.erasureLedgerDays` | Scheduled run, control-plane job |
| Deleted inbox not purged: alert | 6 hours | `deleteInbox` | `retentionLimits.purgeOverdueHours` | Scheduled run logs `inbox.deletion-overdue` at error level, which reaches the alert address |
| Stored act responses (idempotent retries) | 1 day | The act | `agentActionLimits.idempotencyRetentionSeconds` | Swept on later acts and by the scheduled run |
| Agent credential lifetime, default | 90 days | Issue | `identityLimits.credentialLifetimeDays.default` | Expired tokens are refused; then the 365-day anonymisation above |
| Agent credential lifetime, longest | 365 days | Issue | `identityLimits.credentialLifetimeDays.max` | `issueCredential` refuses longer |

How the scheduled run works (it runs every 15 minutes): for each active or
paused inbox, one transaction stubs expired quarantine, deletes at most
`retentionLimits.messagesPerRun` (200) of the oldest expired messages, and
prunes the inbox's records, at most `retentionLimits.rowsPerRun` (1,000) per
table. A backlog drains over several runs, so a period is a floor on how soon
data goes, not an exact moment. A shortened period applies to mail already
stored, from the next run.

Facts the implementation added that matter for the DPA:

- **Quarantined content is kept its full quarantine period whatever the
  inbox's retention period.** Retention deletes delivered mail and stubs,
  not quarantined messages that still hold their body. With a 7-day period,
  a quarantined message keeps its body for the quarantine period, is then
  stubbed, and the stub goes at the next run (it is already older than
  7 days). A message released from quarantine counts as delivered on
  release, so it can live the quarantine period plus the retention period;
  the R2 backstop is sized for that (730 + 30 days).
- **An inbox's quarantine holds at most 500 messages or 100 MiB**
  (`ingestionLimits.quarantineBudget`). Past that, the oldest
  non-releasable quarantined messages are evicted (reduced to a quarantine
  stub) to make room; if evicting them all would not make room, none is
  evicted and the new message is kept as a stub (ADR 0007). So unwanted mail
  can lose its content before its quarantine period ends.
- **Retention deletes mail whatever its message state**, `needs_human` included.
- **Everything derived from a message goes with it**: attachments, labels,
  decisions, `message_access`, the search index row, stored act responses
  quoting it. Its R2 objects go through the inbox's cleanup alarm shortly
  after, not in the same transaction. The act audit rows about it stay for
  their own period (they hold its id, not its content).
- **Anonymisation keeps the rows.** A deleted principal's name is stored as
  the empty string `''` (the column is `NOT NULL`, and no principal can be
  given an empty name) and its description is cleared. An ended
  credential's label is cleared and its token hash becomes 32 zero bytes,
  which no token hashes to. A sender-policy change's acting user becomes the
  literal `removed`. Ids stay, so audits still resolve.
- **The control audit's details are not anonymised with the principal.**
  `createPrincipal` and `deletePrincipal` record the principal's name in
  their audit row, and inbox methods record the address's local part; those
  rows stay their full control-audit period.
- **The allowlist change history keeps the entries** (addresses or domains)
  as long as the inbox lives, except that an erasure by sender replaces that
  exact address with `<erased>`; only the acting user's id is removed after
  the period above.
- **Address local parts are kept forever** as tombstones, so an address is
  never handed to another inbox (ADR 0001, ADR 0005). A local part can be a
  person's name. **(working position: lawyer/DPO to confirm)**

## Periods not set by our config

Platform behaviour, code constants and contract promises. The platform rows
come from Cloudflare's documentation as read for data-protection.md and
spike 0007; the promises are **(working position: lawyer/DPO to confirm)**.

| What | Period | Source |
| --- | --- | --- |
| D1 and Durable Object point-in-time recovery copies (the recovery lag) | 30 days | Cloudflare (D1 Time Travel, Durable Object PITR on Workers Paid; always on) |
| Workers Logs, including invocation logs | 7 days | Cloudflare; stored globally, no delete |
| Email Routing analytics | 31 days | Cloudflare; not configurable |
| Unconsumed queue messages | 4 days by default, 14 days at most | Cloudflare Queues; the stack sets no retention, so the default applies |
| Deletion Workflow instance state (inbox id, object counts) | 7 days | Cloudflare Workflows default on Workers Paid (not verified on our account) |
| Incomplete R2 multipart uploads | 7 days | Cloudflare's default bucket rule |
| Purge finished after `deleteInbox` (promise) | 2 days | ADR 0005, ADR 0010; the alert above fires long before |
| Wait for in-flight mail before a purge | 20 minutes | Code constant in `src/inbox-deletion.ts` |
| Second R2 sweep after a purge, for late writes | 1 day | Code constant in `src/inbox-deletion.ts` |
| Scheduled run interval | 15 minutes | Cron in `alchemy.run.ts` |
| Reconciliation records (R2 keys, ids only) | 7 days plus 1 hour | Code constants in `src/reconcile.ts`; records of orphaned mail stay until the orphan step deletes the mail |
| Search snapshots (delivery sequences only) | 1 hour | Code constant in `src/inbox-do.ts` |
| Daily act budget rows (principal, day, count) | 1 day after their day | Code in `src/inbox-acts.ts`; swept by each act and by the scheduled run's maintenance call |
| Failed-authentication IP block | 60 seconds | Code constant in `src/agent-gate.ts`; isolate memory only |
| Half-created inbox abandoned | 1 day | Code constant in `src/scheduled.ts` |
| Breach notice to the organization (promise) | 48 hours | ADR 0010 |
| Organization's notice to the CNPD | 72 hours | GDPR Art. 33(1), for context |
| Sub-processor change passed on to organizations (promise) | 2 days | ADR 0010 |
| Organizations' window to object (promise) | 7 days | ADR 0010 |
| Cloudflare's notice of a new sub-processor | 30 days | Cloudflare DPA §4.3 |
| Our window to object to Cloudflare | 10 days | Cloudflare DPA §4.4; the remedy is terminating the affected service |

## Sub-processors

**(working position: lawyer/DPO to confirm)**

- Cloudflare, Inc., with a link to its published sub-processor list for its
  services. Organizations give a general authorisation.
- Changes flow down actively: we watch Cloudflare's list (it has an RSS
  feed), pass a change on to organizations within 2 days of Cloudflare's
  notice, and give them 7 days to object, so an objection reaches us inside
  the 10 days Cloudflare allows us. A scheduled GitHub Action watches the
  feed and both list pages and opens an issue per change with the notice
  pre-filled (#138, ADR 0010, `docs/handover/subprocessor-notice.md`);
  sending it stays a person's duty.

## Transfers

**(working position: lawyer/DPO to confirm)**

- Stored data stays in the EU jurisdiction (above). Processing can happen
  outside the EEA: the SMTP edge (Email Routing has no regional option), the
  Worker, and Workers Logs, which are stored globally.
- The basis is Cloudflare's DPA: the EU Standard Contractual Clauses, and
  Cloudflare's certification under the EU–US Data Privacy Framework, with
  the SCCs as the fallback if the certification lapses (DPA §6). Watch the
  appeal C-703/25 P against the DPF adequacy decision. The DPF events are
  checked by hand on a monthly issue the watch opens (#139); if the DPF
  stops covering Cloudflare, Inc., every organization is told within 10
  working days with the basis that then applies
  (`docs/handover/dpf-notice.md`, DPA S5(c)).
- Not used: Regional Services, Customer Metadata Boundary (Enterprise
  add-ons).

## Erasure and the recovery lag

- **What erasure means:** gone from live storage when the call returns; gone
  from Cloudflare's recovery copies within 30 days (the recovery lag above).
  R2 has no versioning, so an R2 delete is final as far as Cloudflare's
  documentation goes. **(working position: lawyer/DPO to confirm)**
- **The organization does it itself** through two provisioning methods:
  `findMessages` (one sender's messages in an inbox, matched case-insensitively
  against the envelope sender and the `From:` author; metadata only: ids,
  times, delivered, quarantined or stub, size, attachment count, message state,
  current labels, the agent principals that read it with their first and last
  read, and its number of decisions; no subject, body, address or decision
  text) and `eraseMessages` (by message ids, or every
  message from one sender, at most 500 per call, paged with `more`).
- **Who may call them:** owners and admins only, and never while
  impersonating. `findMessages` changes nothing but has its own access class,
  `restricted_read`, which is gated like a write because it serves
  data-subject requests. Every call writes a control-audit row holding
  counts, never the sender's address.
- **What erasure removes:** the message and everything derived from it (as
  for retention), on delivered, quarantined and stub messages; the label
  names in those messages' act-audit rows (set to empty lists; the rows
  stay). It returns each erased message's readers (`message_access`:
  principal, first and last read) for Art. 19, captured before they are
  deleted.
- **What erasure does not reach:** mentions of the person in other messages
  or decisions; the sender's address in the current allowlist (the
  organization removes it, as a separate choice; an erasure by sender
  replaces it with `<erased>` in the allowlist's change history, matched
  exactly, case ignored, so a `+tag` address or a domain entry stays);
  dead letters (up to their 14 days); orphaned raw mail (up to its 14 days;
  `findMessages` cannot see it); Workers Logs and Email Routing analytics
  (see below).
- **The erasure ledger** records the erased message ids (never an address; a
  by-sender erasure stores the ids it resolved to) and the allowlist-history
  entries it replaced (as change id and position pairs) after the inbox's
  transaction commits. If that write fails the call answers `unavailable`
  and Banquinha repeats it; the inbox keeps the unrecorded ids and pairs
  until the ledger has them. The ledger is kept 60 days, longer than the recovery lag,
  and is re-applied after any restore:
  [point-in-time restore runbook](../runbooks/point-in-time-restore.md).
- **Access requests:** `findMessages` tells the organization what is held.
  Decision text comes from the organization's own agent (`list_decisions`).
  Raw copies of named messages come from an operator:
  [access-copy runbook](../runbooks/access-copy.md). Self-service export
  waits for the operator path (#4).

## Deletion at the end

- **One inbox:** `deleteInbox` refuses new mail at once, tombstones the
  address and removes the inbox's grants. The deletion Workflow then waits
  for in-flight mail, deletes the inbox's R2 prefix, purges its Durable
  Object, and in one D1 batch deletes its dead letters and reconciliation
  records, clears its purpose (stored as `''`; `getInbox` shows none), sets
  `purged_at` and writes an `inbox` ledger entry. A second R2 sweep follows a
  day later. `getInbox` returns `purgedAt` once the purge finished, so the
  organization has its confirmation. A purge still missing after the alert
  period above raises an error-level event; the promise is 2 days.
- **Durable Object data is removed.** The purge empties the inbox's Durable
  Object with `deleteAll()`: the messages' rows, the act audit, read
  counters, the allowlist and its history. An earlier version's purge was
  discarded on the platform (#58). The live deletion check on the test stage
  (#70, 2026-12-09) then passed: after the purge, the object refuses as never
  provisioned, and the inbox's R2 prefix, dead letters and reconciliation
  rows are gone. Point-in-time recovery copies remain for their 30 days
  (below).
- **What stays after an inbox is deleted:** the inbox row (ids, status,
  times, retention period, empty purpose), the address tombstone with its
  local part, control-audit rows about the inbox (their own period), the
  ledger entry (its own period), and the platform copies below.
- **A whole organization leaving:** no organization-level purge exists yet.
  ADR 0010 promises it in the DPA and it gets built before the first
  organization leaves. Until then an organization's inboxes are deleted one
  by one; its principals, credentials and control audit follow their periods
  above.

## Breach notice

**(working position: lawyer/DPO to confirm)** Quick-Release tells the
organization of a personal-data breach without undue delay and within
48 hours of becoming aware of it, leaving the organization time for its own
72-hour notice to the CNPD. Cloudflare promises notice "without undue delay"
with no hour count (DPA §3.1(e)).

## The platform's own copies

Copies Cloudflare keeps that our code cannot delete, disclosed rather than
removed. **(working position: lawyer/DPO to confirm)**

- **Workers Logs (7 days, stored globally, no delete).** Our own events carry
  ids, counts and reasons only. The platform attaches each invocation's event
  to every console line of that invocation, so our lines from `email()`
  (`email.accepted`) carry the envelope sender and recipient beside our
  fields (checked live in #70). The **invocation logs** the platform writes
  for every request record, per spike 0007 and ADR 0011, the **client IP**,
  the **envelope sender and recipient** of each mail. The request URL's
  query string, which holds the agent API's search text **`q`** and the
  `from=` sender filter, is never logged: the query string is redacted on
  every stage, and Traces are pinned off (ADR 0011, #130). This is the
  **log position**: we treat the client IP and envelope addresses as
  Quick-Release's operational data, kept 7 days and disclosed; they would
  stay unless invocation logs are turned off.
- **Email Routing analytics (31 days):** per-message events with sender,
  recipient, subject and message id.
- **Point-in-time recovery copies of D1 and Durable Objects (30 days).**
- **Unconsumed queue messages** (envelope addresses, up to the queue's
  retention) and **Workflow instance state** (ids and counts only).

## Before go-live

The co-founders decide every working position above before go-live, and a lawyer or DPO reviews them after launch: the roles, the
retention numbers, the transfer and residency wording, the log position
(client IP, envelope addresses and `q` kept 7 days), the 48-hour breach
notice, and the sub-processor notice and objection flow. The live deletion
check (#70) passed on 2026-12-09, so the DPA may say that inbox deletion
removes Durable Object data.
