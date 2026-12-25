# Processing facts sheet

The facts the **Provider** (GETQUICK, under its registered name; see the
glossary) writes its documents from: the [Art. 28 DPA](../handover/dpa.md)'s
annexes, the two **Art. 30 records** ([as processor](art30-processor-record.md)
for organizations, and [as controller](art30-controller-record.md) of its own
service data), the organization notice and the
[DPIA input pack](../handover/dpia-input-pack.md). It states what
the service does as built, not what we would like it to do. Decisions behind it:
[ADR 0010](../adr/0010-data-protection-retention-and-erasure.md) (data
protection), [ADR 0011](../adr/0011-observability-logs-and-alerts.md) (logs),
[ADR 0007](../adr/0007-sender-policy-and-untrusted-content.md) (quarantine);
the research is [data-protection.md](../research/data-protection.md).

**Not legal advice.** Every point marked **(decided; counsel reviews after
launch)** is a position the co-founders decided before go-live on the go-live
map ([#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84)):
[roles and promises](https://github.com/Quick-Release/bnq-agent-inbox/issues/112),
[retention, erasure and access](https://github.com/Quick-Release/bnq-agent-inbox/issues/113),
[transfers and the log position](https://github.com/Quick-Release/bnq-agent-inbox/issues/114)
and [the breach-notice runbook](https://github.com/Quick-Release/bnq-agent-inbox/issues/119),
all 2026-12-09. A lawyer or DPO reviews them after launch; the questions are
in the [counsel brief](counsel-brief.md).

**Kept true by a test.** `test/processing-facts-sheet.test.ts` checks every
period in the first table below against the config value it names, fails if
the config gains a time value this sheet lacks (unless the test lists it as
not a retention period), and fails if the sheet mentions a duration that is
in neither table. It compares durations by length only, so a sentence that
gives one row's period to another thing is not caught; the code constants in
the second table are not checked against the code. Change a period in the config
and this sheet must change with it.

## Roles

**(decided; counsel reviews after launch)**

| Party | Role |
| --- | --- |
| Each **organization** (in Banquinha) | Controller of the mail and feed items in its inboxes, of the decisions its agents write, and of the access records. It chooses the purpose (the inbox's `purpose` field), who reads (grants to agent principals) and how long mail is kept (the inbox's retention period). |
| **The Provider** (GETQUICK, under its registered name) | One company: it signs the DPA with each organization, runs the service and holds the Cloudflare account. Processor for each organization, including for Cloudflare's logs of the service (see [The platform's own copies](#the-platforms-own-copies)). Controller only of its own service data: the failed-authentication IP block and abuse reports (Art. 6(1)(f), with a written [balancing test](legitimate-interest-assessment.md)), contract contacts and the breach log, and, after an organization's termination, its address tombstones and control audit (DPA Clause S6(f)) ([controller record](art30-controller-record.md)). "Quick-Release" is only the GitHub organization's name and is no party; Banquinha is a product of the same company. |
| **Cloudflare, Inc.** | The Provider's sub-processor (Cloudflare DPA v6.4 §2.3–2.4). |
| Cloudflare's own sub-processors | Further sub-processors. Its published list names, for the Developer Platform, Google LLC and Oracle America besides its affiliates (as read for data-protection.md; check the current list). |
| Agents (principals the organization creates and grants) | The organization's own recipients: granting an agent access is the organization's documented instruction to disclose mail to it. An LLM provider an agent uses is the organization's processor or a controller in its own right, never the Provider's sub-processor. |

**Standing rule** ([ADR 0010](../adr/0010-data-protection-retention-and-erasure.md)):
the Provider never uses mail content for purposes of its own (no analytics,
training or cross-organization signals), and never runs, selects or pays for
an LLM that reads mail. Breaking it needs a new ADR and a sub-processor
notice first. The one exception is the Provider's own mail, below.

## Data subjects

- **Senders** of mail to an inbox address, and anyone named in a message's
  headers, body or attachments.
- **People named in feed items**: the author of each entry of a feed an
  inbox follows, and anyone the entry names. This is content its publisher
  made public; it is fetched only because the organization subscribed the
  inbox to that feed.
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
Data may be processed outside the EEA, including in the USA (the SMTP edge,
the Worker, logs); see [Transfers](#transfers).

| Where | What, as personal data |
| --- | --- |
| Raw mail in R2 (`<inbox>/<message>/raw.eml`, `att/<n>`) | The whole message as received, its decoded attachments, and object metadata holding the envelope sender and recipient. |
| Each message's row in its inbox Durable Object | Envelope sender and recipient; `From`, `To`, `Cc`, `Reply-To`, `Subject`, `Date`, `Message-ID`, `In-Reply-To`, `References`, `List-Id`; the author's address; the body text (up to 1 MiB); the authentication record, which holds the **sending server's IP address**. A full-text index over the subject, body, author and attachment names (delivered mail only). |
| Each feed item's row in its inbox Durable Object, and its parsed entry in R2 (`<inbox>/<message>/`) | The entry's title (as the subject), author name, publisher's date, text (from its content or summary, up to 1 MiB), item link, and enclosures as metadata only (URL, declared type and size; never downloaded); the subscription id and feed URL it came from. Indexed for search like delivered mail. No address, no IP and no authentication record. The inbox also keeps, per subscription, a hash of each entry's identity it has seen, and a count of items delivered per UTC day. An entry held back by an item cap or a full inbox is kept the same way (R2 and a row naming it) but not shown to agents until a later fetch delivers it; at most `feedLimits.heldItemsPerSubscription` (200) wait per subscription, and one is deleted when it is dropped past that limit or its subscription is forgotten. |
| Quarantined mail | The same. After expiry it becomes a **stub**: body, attachments and R2 objects are deleted; headers, addresses, the verdict and the sending IP stay. |
| Agents' work on a message | Labels (agent-chosen names), decisions (agent-written summary and data, which may quote the mail), message state, `message_access` (which principal read the body or an attachment, first and last time). |
| Inbox records | Act audit (time, principal, key id, operation, message id, outcome, label names added or removed, decision ids); read counters (UTC day, principal, operation, count); sender allowlist (addresses or domains) and its change history (the entries, the acting user's id); stored act responses for idempotent retries. |
| Control plane (D1) | Inboxes (purpose, retention period); addresses (local parts, kept as tombstones); principals (name, description); credentials (key id, SHA-256 of the token, label, last use); grants; the control audit (acting user id, role, impersonation flag, request ids, method, target and details such as the local part or a principal's name); dead letters (the queued pointer, which holds the envelope sender and recipient); the erasure ledger (ids only, with the deleting agent principal's id for an agent deletion); feed subscriptions (inbox, feed URL, status, fetch times and last error, the feed's `ETag` and `Last-Modified`, the URL it moved to, and the acting user who added it); the control audit of their adds and removes holds the feed URL without its query string. |
| Logs and platform analytics | See [The platform's own copies](#the-platforms-own-copies). Our own log events carry no addresses, client IPs, subjects, bodies, search text or tokens (ADR 0011, pinned by `test/log-events.test.ts`). Feed events carry inbox and subscription ids; the few that name a URL (a move, a refused redirect) give it without its query string, fragment or user name, and none carries an item's title, author or text. |

**Attended inboxes** (ADR 0019) add, in the inbox's Durable Object: each
answer (text, recipient, the user's id, times), who handled a message and
when, and later an agent's draft. In D1: the addresses of the people told that
mail waits. In a separate EU bucket: proof of privacy requests (message id,
dates, type, result, contact). Owners and admins of the organization read that
inbox's mail in Banquinha; every read is in the control audit. A message that
waits for a person is not deleted by any period below until someone answers or
closes it, and stays at least 30 days after that. Answers go out through
Cloudflare Email Sending, which keeps records of its own (last table below).
The alerts carry a count, the inbox address and a link; the person's own mail
provider receives them.

**The assistant** ([ADR 0020](../adr/0020-assistant-for-attended-inboxes.md)) can
be switched on only for the Provider's own `suporte@` and `pedidos@`, where the
Provider is the controller; `privacidade@` never has one. **On for both
since 2026-12-25, 20:24 UTC;** an operator switched it on after the public privacy
pages said so, and can switch it off at any time. It gives the
subject and text of new mail from verified senders to two Workers AI models of
Cloudflare, Inc., without the sender's address and without attachments, and
stores a draft answer or marks the message as needing none. A person sends every
answer. Mail that may be a privacy request gets neither. The draft is kept with
its message. Cloudflare says it keeps no inputs or outputs of these calls and
trains no model on them, with exceptions for legal duties (read 2026-12-25). It
promises no processing in the EU. Our logs hold counts only.

**Not processed:** On every other inbox, Banquinha never sees delivered mail content (ADR 0007);
`findMessages` returns metadata only. Agents remove mail only by **agent
deletion**, where the organization granted the `delete` scope (below).
There is no Analytics Engine dataset. There is no application-level
encryption key; Cloudflare encrypts at rest.

## Periods set by our config

Each period is a config value; the column names it.
`retention-limits.ts` holds `retentionLimits`; `ingestion-limits.ts` holds
`ingestionLimits`; `identity-limits.ts` holds `agentActionLimits` and
`identityLimits`. `feed-limits.ts` (`feedLimits`) holds fetch intervals and
caps but no retention period. The numbers are **(decided; counsel reviews after
launch)**; the last column gives the reason decided for each
([#113](https://github.com/Quick-Release/bnq-agent-inbox/issues/113)).

| What | Period | Counted from | Config value | Enforced by | Why this period |
| --- | --- | --- | --- | --- | --- |
| Delivered mail, feed items and stubs, default | 90 days | Delivery (a release counts as delivery); stubs from arrival | `retentionLimits.mailRetentionDays.default` | Scheduled run, each inbox's maintenance call | The organization's choice within the bounds below. An inbox is a work queue, not an archive: invoices and tax documents (CIVA art. 52.º) are archived by the organization elsewhere |
| Shortest period an organization may choose | 7 days | As above | `retentionLimits.mailRetentionDays.min` | `createInbox` and `updateInbox` refuse less with `invalid_input` | Bound on the organization's choice; unchanged by #113 |
| Longest period an organization may choose | 730 days (2 years) | As above | `retentionLimits.mailRetentionDays.max` | `createInbox` and `updateInbox` refuse more with `invalid_input` | Bound on the organization's choice: never unlimited; unchanged by #113 |
| Quarantined content (body, attachments, raw mail) | 30 days | Arrival | `ingestionLimits.quarantineExpirySeconds` | Scheduled run stubs it (ADR 0007) | Time for a person to review and release; then a header stub |
| Act audit rows | 365 days | Each act | `retentionLimits.servicePeriodsDays.actAudit` | Scheduled run, maintenance call | Which agent did what to a message, for incidents and disputes |
| Read counters | 90 days | Their UTC day | `retentionLimits.servicePeriodsDays.readCounters` | Scheduled run, maintenance call | Usage and abuse view |
| Acting user id in sender-policy changes (the change itself stays while the inbox lives) | 365 days | The change | `retentionLimits.servicePeriodsDays.policyChangeActingUser` | Scheduled run replaces it with `removed` | As the control audit |
| Control audit rows | 365 days | Each call | `retentionLimits.servicePeriodsDays.controlAudit` | Scheduled run, control-plane job | Answer a question about a change, investigate an incident (Art. 5(2)). Lei 58/2019 art. 21.º n.º 3 is not relied on; it is counsel's first question, before the first pruning (about 2027-12) |
| Dead letters | 14 days | Arrival in the dead-letter queue | `retentionLimits.servicePeriodsDays.deadLetters` | Scheduled run, control-plane job; also deleted with their inbox, and one arriving after its inbox was deleted is not stored | Time to repair a failed ingestion |
| Name, description, label and token hash of deleted principals and ended credentials | 365 days | The principal's deletion; the credential's revocation or expiry, whichever is first | `retentionLimits.servicePeriodsDays.endedPrincipalsAndCredentials` | Scheduled run anonymises them; the rows stay | Attribute audit rows while the audit lives |
| Orphaned raw mail (accepted but never stored by its inbox) | 14 days | Arrival | `retentionLimits.servicePeriodsDays.orphanedRawMail` | Scheduled run, control-plane job | Time to repair a failed ingestion |
| Removed feed subscriptions (feed URL, acting user who added it) | 1 day | The removal | `retentionLimits.servicePeriodsDays.removedFeedSubscriptions` | Scheduled run, control-plane job; also deleted with their inbox | Only answers a late retry of the add, so it is not added back |
| R2 backstop: any mail object | 760 days | Upload | `retentionLimits.storageBackstopDays` | The mail bucket's one lifecycle rule (`mailBackstopRule`) | Backstop only: the longest retention period plus quarantine |
| Erasure ledger entries | 60 days | The erasure or purge | `retentionLimits.erasureLedgerDays` | Scheduled run, control-plane job | The recovery lag with a margin, so every restore can re-apply it |
| Messages an agent deleted, until erased (pending deletion; restorable by an owner or admin) | 24 hours | The agent's deletion | `retentionLimits.pendingDeletionHours` | Scheduled run, maintenance call, erases them as an erasure by id and writes the erasure ledger (ADR 0018) | Time to undo a buggy or injected agent's deletions |
| Deleted inbox not purged: alert | 6 hours | `deleteInbox` | `retentionLimits.purgeOverdueHours` | Scheduled run logs `inbox.deletion-overdue` at error level, which reaches the alert address | Catch a stuck purge well inside the purge promise |
| Stored act responses (idempotent retries) | 1 day | The act | `agentActionLimits.idempotencyRetentionSeconds` | Swept on later acts and by the scheduled run | Answer a retried act exactly as the first time |
| Agent credential lifetime, default | 90 days | Issue | `identityLimits.credentialLifetimeDays.default` | Expired tokens are refused; then the 365-day anonymisation above | Limit a leaked token's life (ADR 0006) |
| Agent credential lifetime, longest | 365 days | Issue | `identityLimits.credentialLifetimeDays.max` | `issueCredential` refuses longer | As above |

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
- **Feed items are kept like delivered mail.** They follow the inbox's
  retention period from their delivery, and are processed on the
  organization's instruction (its subscription of the inbox to the feed).
  Removing a subscription stops fetching; items already delivered stay until
  their retention period ends. A removed subscription is kept 1 day (above),
  then the inbox forgets its seen-entry hashes and daily counts. A live
  subscription keeps its seen-entry hashes, so an erased item is not
  delivered again.
- **Fetching a feed tells its host nothing about the organization.** Requests
  carry a generic `User-Agent` and no cookies, credentials or organization
  identifiers; they leave from Cloudflare's network. Feed items need no new
  sub-processor: they are stored and processed on the same Cloudflare
  services as mail.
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
  never handed to another inbox (ADR 0001, ADR 0005): misdelivery
  prevention, which protects the data subjects. A local part can be a
  person's name, so the organization notice advises role names (`faturas`,
  `suporte`), not people's names. **(decided; counsel reviews after launch:
  a keyed hash is a counsel question, and existing tombstones can be hashed
  in place later)**

## Periods not set by our config

Platform behaviour, code constants and contract promises. The platform rows
come from Cloudflare's documentation as read for data-protection.md, spike
0007 and the [log research](https://github.com/Quick-Release/bnq-agent-inbox/issues/85);
the promises are **(decided; counsel reviews after launch)** and are the
DPA's.

| What | Period | Source |
| --- | --- | --- |
| D1 and Durable Object point-in-time recovery copies (the recovery lag) | 30 days | Cloudflare (D1 Time Travel, Durable Object PITR on Workers Paid; always on) |
| Proof of privacy requests on attended inboxes (no mail text), in its own locked bucket | 10 years | `privacyProofDays` in `stages.ts`; the bucket's lock and lifecycle rules (ADR 0019) |
| Workers Logs, including invocation logs | 7 days | Cloudflare; stored globally, no delete |
| Email Routing analytics | 31 days | Cloudflare; cannot be turned off or shortened |
| Email Sending analytics: sender, recipient and subject of answers and alerts on attended inboxes | 31 days | Cloudflare; cannot be turned off or shortened (read 2026-12-25) |
| Email Sending previews: the full content of sent mail | about 7 days | Cloudflare; on by default for a new sending domain and can be turned off per domain (read 2026-12-25). Off for `banquinha.pt` since 2026-12-25, 19:08 UTC; mail sent before that keeps its preview until it expires. Check it for every attended domain |
| Zone HTTP analytics (sampled agent API requests) | 31 days | Cloudflare; cannot be turned off on our plan |
| Security Events (requests a security rule acted on or flagged) | 31 days | Cloudflare; cannot be turned off on our plan |
| Workers Issues occurrences | 7 days | Cloudflare; cannot be turned off on our plan |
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
| Breach notice to the organization (promise) | 48 hours | From the Provider becoming aware of a personal data breach; ADR 0010, DPA Clause 9 |
| Organization's notice to the CNPD | 72 hours | GDPR Art. 33(1), for context |
| Sub-processor change passed on to organizations (promise) | 2 days | From Cloudflare's notice date; ADR 0010, DPA S4 |
| Organizations' window to object (promise) | 7 days from our notice, ending no later than Cloudflare's notice + 9 days | ADR 0010, DPA S4 |
| Cloudflare's notice of a new sub-processor | 30 days | Cloudflare DPA §4.3; the new sub-processor's earliest start |
| Our window to object to Cloudflare | 10 days | Cloudflare DPA §4.4, from its notice; the remedy is terminating the affected service |
| Deletion or return after termination (promise) | 30 days | DPA; [offboarding runbook](../runbooks/offboarding.md) |

## Sub-processors

**(decided; counsel reviews after launch)**

- Cloudflare, Inc., with a link to its published sub-processor list for its
  services. Organizations give a general authorisation.
- Changes flow down actively. A scheduled GitHub Action watches Cloudflare's
  feed and both list pages and opens an issue per change with the notice
  pre-filled (#138, ADR 0010, `docs/handover/subprocessor-notice.md`);
  sending it stays a person's duty.
- **The deadline rule.** Every date counts from **Cloudflare's notice
  date** (the feed item's `pubDate`; for a change seen only on a list page,
  the time we detected it, flagged as such), never from when we noticed:

  | Date | Rule |
  | --- | --- |
  | Pass on to every organization | notice + 2 days |
  | Organizations object by (`objectBy`) | min(the day we send + 7 days, notice + 9 days) |
  | Our objection to Cloudflare | notice + 10 days |
  | The new sub-processor's earliest start | notice + 30 days |

  So we always keep one day to raise an objection with Cloudflare, and late
  detection shortens only the organizations' window; the issue warns when
  it happens. The notice also goes at least 14 days before the new
  sub-processor starts (DPA S4(a)). If an objection isn't resolved before
  then, the Provider doesn't use the new sub-processor for that
  organization's data: it pauses the organization's inboxes and removes its
  agents' access, and unless the objection is withdrawn the agreement ends
  without penalty, its mail is returned if it asks, and its data is deleted
  before the new sub-processor starts (DPA S4(c), S6).
- **What is sent:** additions and replacements (a new sub-processor, or a
  new task or location for an existing one, on either page), with no
  judgement on whether we use the service. A removal is recorded on an
  issue and not sent.

## Transfers

**(decided; counsel reviews after launch)**

- **Stored in the EU; may be processed outside the EEA, including in the
  USA.** Stored data stays in the EU jurisdiction (above). Processing can
  happen outside the EEA: the SMTP edge (Email Routing has no regional
  option), the Worker, and Workers Logs, which are stored worldwide. No
  wording may imply that data never leaves the EU.
- The basis is Cloudflare's DPA: first Cloudflare, Inc.'s certification
  under the EU–US Data Privacy Framework (Art. 45), with Cloudflare's
  automatic fallback to the EU Standard Contractual Clauses (Module Three;
  Module Two for the Provider's own data) if it lapses (Cloudflare DPA §6).
  A transfer impact assessment (SCC Clause 14) is written only once the SCCs
  become the actual basis. Watch the appeal C-703/25 P against the DPF
  adequacy decision. The DPF events are
  checked by hand on a monthly issue the watch opens (#139); if the DPF
  stops covering Cloudflare, Inc., every organization is told within 10
  working days with the basis that then applies
  (`docs/handover/dpf-notice.md`, DPA S5(c)), and may suspend the
  transfers or terminate without penalty.
- Not used: Regional Services, Customer Metadata Boundary (Enterprise
  add-ons). Neither removes the transfer, Regional Services doesn't cover
  Email Routing, and under the Metadata Boundary Workers Logs are not
  available outside the US region.

## Erasure and the recovery lag

- **What erasure means:** gone from live storage when the call returns; gone
  from Cloudflare's recovery copies within 30 days (the recovery lag above).
  R2 has no versioning, so an R2 delete is final as far as Cloudflare's
  documentation goes. Recovery copies are kept **beyond use**: never read or
  queried, used only for a restore, and every restore re-applies the erasure
  ledger first. **(decided; counsel reviews after launch)**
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
- **Feed items:** `eraseMessages` by message ids erases them like mail.
  `findMessages` and erasure by sender match mail only: a feed item has no
  sender address, and its author is a name the publisher wrote, which could
  match the wrong person.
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
  `findMessages` cannot see it); label names on other messages; Cloudflare's
  logs and analytics (see below). This is disclosed, not promised: the
  organization's agents' search finds mentions in mail text, and labels
  name categories, never people.
- **The erasure ledger** records the erased message ids (never an address; a
  by-sender erasure stores the ids it resolved to) and the allowlist-history
  entries it replaced (as change id and position pairs) after the inbox's
  transaction commits. If that write fails the call answers `unavailable`
  and Banquinha repeats it; the inbox keeps the unrecorded ids and pairs
  until the ledger has them. The ledger is kept 60 days, longer than the recovery lag,
  and is re-applied after any restore:
  [point-in-time restore runbook](../runbooks/point-in-time-restore.md).
- **Agent deletion** (ADR 0018). Where the organization granted an agent
  principal the `delete` scope (only with `read` and `act`), that agent may
  delete a message it finished with (message state `processed` or
  `ignored`), one id per call. The message leaves every agent view at once
  and is **pending deletion**: its row stays, marked with the deleting
  principal and the time, still counted in the storage quota and listed by
  `findMessages` as `pending_deletion`. An owner or admin can undo it with
  `restoreMessages` until it is erased. The scheduled run erases it once
  it has been pending for the period in the table above, by the same step
  as an erasure by ids (readers captured, act-audit label names cleared,
  R2 content removed), and records it in the erasure ledger with the
  deleting principal's id, and in the control audit as `eraseAgentDeletions`
  with no acting user and its readers as a count. No reader list is
  returned: no data-subject request is involved. Retention still deletes a
  pending message whose retention period ends first.
- **Access requests:** `findMessages` tells the organization what is held.
  Decision text comes from the organization's own agent (`list_decisions`).
  Raw copies of named messages come from an operator within 5 working
  days: [access-copy runbook](../runbooks/access-copy.md). Self-service
  export waits for the operator path (#4).

## Deletion at the end

- **One inbox:** `deleteInbox` refuses new mail at once, tombstones the
  address and removes the inbox's grants and feed subscriptions (nothing is
  fetched for it again). The deletion Workflow then waits
  for in-flight mail, deletes the inbox's R2 prefix, purges its Durable
  Object, and in one D1 batch deletes its dead letters and reconciliation
  records, clears its purpose (stored as `''`; `getInbox` shows none), sets
  `purged_at` and writes an `inbox` ledger entry. A second R2 sweep follows a
  day later. `getInbox` returns `purgedAt` once the purge finished, so the
  organization has its confirmation. A purge still missing after the alert
  period above raises an error-level event; the promise is 2 days.
- **Durable Object data is removed.** The purge empties the inbox's Durable
  Object with `deleteAll()`: the messages' rows (feed items included), the
  act audit, read counters, the allowlist and its history, and the feed
  records (seen-entry hashes, daily counts). An earlier version's purge was
  discarded on the platform (#58). The live deletion check on the test stage
  (#70, 2026-12-09) then passed: after the purge, the object refuses as never
  provisioned, and the inbox's R2 prefix, dead letters and reconciliation
  rows are gone. Point-in-time recovery copies remain for their 30 days
  (below).
- **What stays after an inbox is deleted:** the inbox row (ids, status,
  times, retention period, empty purpose), the address tombstone with its
  local part, control-audit rows about the inbox (their own period), the
  ledger entry (its own period), and the platform copies below.
- **A whole organization leaving:** by runbook, not code
  ([offboarding](../runbooks/offboarding.md)). Within 30 days of
  termination its mail is returned if it asks (the raw `.eml` files), each
  inbox is deleted with `deleteInbox`, its principals, credentials and
  grants are deleted by hand, and it gets a written confirmation. Recovery
  copies expire 30 days later.

## Breach notice

**(decided; counsel reviews after launch)** The Provider tells each
affected organization of a **personal data breach** without undue delay and
at the latest within 48 hours of becoming aware of it, leaving the
organization time for its own 72-hour notice to the CNPD. The first notice
carries DPA Clause 9.2's minimum content and the rest follows in phases.
Cloudflare promises notice "without undue delay" with no hour count
(Cloudflare DPA §3.1(e)). Cloudflare's notice counts as a *detected*
security incident when it reaches us; our 48 hours start when the breach is
*established* (reasonable certainty that personal data was compromised), and
anything still unclear 24 hours after detection is treated as a breach.
Cloudflare's own incident time is recorded but doesn't start our clock
([#119](https://github.com/Quick-Release/bnq-agent-inbox/issues/119);
[the runbook](../runbooks/breach-notice.md#the-clock)).

## The platform's own copies

Copies Cloudflare keeps that our code cannot delete, disclosed rather than
removed. **(decided; counsel reviews after launch)** The organization notice
must disclose all of them before the organization signs, because the log
position rests on its informed choice of processor; the notice discloses
the logs, the four stores, Network Data and the subject line (#141).

- **Workers Logs (7 days, stored globally, no delete).** Our own events carry
  ids, counts and reasons only. The platform attaches each invocation's event
  to every console line of that invocation, so our lines from `email()`
  (`email.accepted`) carry the envelope sender and recipient beside our
  fields (checked live in #70). The **invocation logs** the platform writes
  for every request record, per spike 0007 and ADR 0011, the **client IP**,
  the **envelope sender and recipient** of each mail. The request URL's
  query string, which holds the agent API's search text **`q`** and the
  `from=` sender filter, is not logged in Workers Logs or Traces: the query
  string is redacted on every stage, and Traces are pinned off (ADR 0011, #130). This is the
  **log position**: the invocation logs (client IP, envelope addresses) are
  **the organization's data**, processed by the Provider as its processor
  under its instruction to run and secure the service (Art. 32), kept 7 days,
  stored worldwide, no delete, and disclosed. The Provider doesn't control
  them, so there is no Provider privacy notice or Art. 21 route for them.
  They would stay unless invocation logs are turned off, which would blind
  two alerts.
- **Email Routing analytics (31 days):** per-message events with sender,
  recipient, **subject**, message id and the SPF/DKIM/DMARC results. A
  subject line can hold special category data; the DPIA input pack flags
  it.
- **Zone HTTP analytics (31 days):** the client IP, path, user agent and
  country of sampled agent API requests (the query string likely too).
- **Security Events (31 days):** the IP, path and query string of any
  request a security rule acted on or flagged. We don't try to keep it
  empty.
- **Workers Issues occurrences (7 days):** request details of failed
  invocations.
- **Network Data:** separately, Cloudflare uses traffic data through its
  network as a controller for its own purposes (security, network
  operation), under its own terms, not ours.
- **Point-in-time recovery copies of D1 and Durable Objects (30 days).**
- **Unconsumed queue messages** (envelope addresses, up to the queue's
  retention) and **Workflow instance state** (ids and counts only).

## Decided, and what counsel reviews

The co-founders decided every position above on 2026-12-09 (#112–#114,
#119): the roles, the retention numbers and their reasons, the transfer and
residency wording, the log position (client IP and envelope addresses kept
7 days as the organization's data; the query string kept out of Workers
Logs and Traces), the
48-hour breach notice, and the sub-processor notice and objection flow. A
lawyer or DPO reviews them after launch, starting with the questions in the
[counsel brief](counsel-brief.md). The live deletion check (#70) passed on
2026-12-09, so the DPA may say that inbox deletion removes Durable Object
data.
