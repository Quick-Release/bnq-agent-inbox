# Research: data protection (step 6, feature 12)

> **Not legal advice.** This note sets the law and Cloudflare's terms beside
> what the code does, so a lawyer or DPO can confirm or correct it. Points
> marked **(lawyer/DPO)** need that confirmation before go-live.

- **Question:** research step 6. Settle the data-protection decision for
  feature 12 before any real mail is stored on `bnq.pt`: roles, retention,
  erasure and access, residency, and what must be true before go-live. It
  also settles what spec [#36](https://github.com/Quick-Release/bnq-agent-inbox/issues/36)
  left to this step: the act audit's retention, how long mail and
  attachments are kept, deletion and export, and the residency of Workers
  Logs and Analytics Engine. Already decided and not reopened here: the
  storage split and EU jurisdictions ([ADR 0002](../adr/0002-storage-split-d1-do-r2.md)),
  credentials stored as hashes ([ADR 0006](../adr/0006-agent-identity-and-credentials.md)),
  quarantine expiry after 30 days and stubs ([ADR 0007](../adr/0007-sender-policy-and-untrusted-content.md)),
  append-only decisions that are deleted with their message
  ([ADR 0009](../adr/0009-shared-message-state-and-decision-history.md)), and
  the whole-inbox deletion Workflow (ADR 0005).
- **Date researched:** 2026-12-08
- **Method:** reading only. Nothing was run on Cloudflare and no code was
  changed.
  - This repository at [`2f39074`](https://github.com/Quick-Release/bnq-agent-inbox/tree/2f39074596e9ad492c866ff13d6fa77b72a03fc9)
    (`main`): `src/inbox-do.ts`, `src/inbox-acts.ts`, `src/ingest.ts`,
    `src/control.ts`, `src/inbox-deletion.ts`, `src/scheduled.ts`,
    `src/log.ts`, `src/agent-gate.ts`, `src/reconcile.ts`,
    `src/mail-storage.ts`, `src/provisioning.ts`, `migrations/control/*.sql`,
    `alchemy.run.ts`. In this note, `file:line` refers to that commit.
  - **GDPR**, Regulation (EU) 2016/679, consolidated English text from the
    EU Publications Office (the same document EUR-Lex serves; EUR-Lex itself
    answered every request with an empty `202` bot challenge):
    `http://publications.europa.eu/resource/celex/32016R0679`. Cited below as
    [GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj) with article and
    paragraph.
  - **EU–US Data Privacy Framework**, Commission Implementing Decision (EU)
    2023/1795, from the same source (`…/celex/32023D1795`); the appeal notice
    in Case C-703/25 P, OJ C/2025/6610 (`…/resource/oj/C_202506610`).
  - **EDPB**, PDFs from edpb.europa.eu: [Guidelines 07/2020 on controller and processor](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)
    (version 2.0, adopted 7 July 2021); [Guidelines 01/2022 on the right of access](https://www.edpb.europa.eu/system/files/documents/2023-04/edpb_guidelines_202201_data_subject_rights_access_v2_en.pdf)
    (version 2.0); [Guidelines 05/2021 on Article 3 and Chapter V](https://www.edpb.europa.eu/system/files/documents/2023-02/edpb_guidelines_05-2021_interplay_between_the_application_of_art3-chapter_v_of_the_gdpr_v2_en_0.pdf)
    (version 2.0, adopted 14 February 2023).
  - **Portugal:** [Lei n.º 58/2019](https://files.diariodarepublica.pt/1s/2019/08/15100/0000300040.pdf)
    (Diário da República, 1.ª série, n.º 151, 8 August 2019, original
    text); the CNPD page on [records of processing](https://www.cnpd.pt/organizacoes/outras-obrigacoes/registo-de-atividades-de-tratamento/);
    [Código do IVA, art. 52.º](https://info.portaldasfinancas.gov.pt/pt/informacao_fiscal/codigos_tributarios/civa_rep/Pages/iva52.aspx)
    (Portal das Finanças, wording in force since 1 July 2025).
  - **Cloudflare terms:** [Customer DPA](https://www.cloudflare.com/cloudflare-customer-dpa/)
    version 6.4, effective 3 April 2026; [sub-processors for Cloudflare services](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/)
    (last updated 1 October 2025).
  - **Cloudflare docs** on developers.cloudflare.com, unversioned, fetched
    2026-12-08: [DO data location](https://developers.cloudflare.com/durable-objects/reference/data-location/),
    [DO SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/),
    [DO data security](https://developers.cloudflare.com/durable-objects/reference/data-security/),
    [D1 data location](https://developers.cloudflare.com/d1/configuration/data-location/),
    [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/),
    [R2 data location](https://developers.cloudflare.com/r2/reference/data-location/),
    [R2 object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/),
    [R2 S3 API compatibility](https://developers.cloudflare.com/r2/api/s3/api/),
    [Queues data location](https://developers.cloudflare.com/queues/configuration/data-location/),
    [Queues limits](https://developers.cloudflare.com/queues/platform/limits/),
    [Configure Queues](https://developers.cloudflare.com/queues/configuration/configure-queues/),
    [Workflows data location](https://developers.cloudflare.com/workflows/reference/data-location/),
    [Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/),
    [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/),
    [Analytics Engine limits](https://developers.cloudflare.com/analytics/analytics-engine/limits/),
    [Email Routing analytics](https://developers.cloudflare.com/email-routing/get-started/email-routing-analytics/),
    [Data Localization Suite](https://developers.cloudflare.com/data-localization/),
    [Regional Services](https://developers.cloudflare.com/data-localization/regional-services/),
    [Customer Metadata Boundary](https://developers.cloudflare.com/data-localization/metadata-boundary/),
    [DLS product compatibility](https://developers.cloudflare.com/data-localization/compatibility/).
- **Not fetched:** EUR-Lex directly (bot challenge; the Publications Office
  copy above is the same official text). The DPF participant list
  (dataprivacyframework.gov returned only its title; Cloudflare's
  certification is taken from DPA §6.4). The EDPB Recommendations 01/2020 on
  supplementary measures were located but not read, since the DPF
  adequacy decision covers Cloudflare's US processing (§4). The judgment in
  T-553/23 itself (the appeal notice confirms its date and outcome).
- **Builds on:** [agent-actions-and-decisions.md](agent-actions-and-decisions.md)
  §4 (act audit, read accounting), [agent-read-api.md](agent-read-api.md)
  (retention gap in the feed), [identity-and-provisioning-contract.md](identity-and-provisioning-contract.md)
  §8 (control-plane audit), [threat-model-mail-security.md](threat-model-mail-security.md).

## Summary: what this implies

1. **Every inbox's mail is kept forever today.** No code deletes a delivered
   message, an attachment, a quarantine stub, an act-audit row, a read
   counter, a policy change, a dead letter or a control-plane audit row
   (§1). The feed already reports retention gaps (`retention_floor`,
   `src/inbox-do.ts:162-171`), but nothing removes mail yet. Storage
   limitation ([GDPR Art. 5(1)(e)](https://eur-lex.europa.eu/eli/reg/2016/679/oj))
   and recital 39 ("time limits should be established by the controller for
   erasure or for a periodic review") make a retention job a go-live
   requirement, not a nice-to-have.
2. **Roles (lawyer/DPO):** each Banquinha **organization** is the
   controller of the mail in its inboxes; Quick-Release is its processor;
   Cloudflare is Quick-Release's sub-processor. That is how the EDPB treats a
   standardised cloud service that "stores the data solely on behalf of its
   customers" ([07/2020](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)
   §30 example), and Cloudflare's DPA allows a customer that is itself a
   processor (§2.3–2.4). Quick-Release is likely a controller in its own
   right for the data it needs to run and secure the service (operational
   logs, the failed-authentication IP block list, abuse handling): the
   EDPB's e-mail example (07/2020 §27) treats a mail provider as controller
   of "traffic and billing data" but not of message content. Third-party
   senders are data subjects, not parties.
3. **So the organization should set retention**, within bounds the service
   enforces. "For how long shall they be processed?" is an essential means
   reserved to the controller (07/2020 §40). Recommended: a per-inbox mail
   retention chosen at `createInbox`, with a service default (90 days) and a
   service maximum (2 years); attachments, labels, decisions, message access
   records and FTS rows go with their message (most already do through
   cascades and triggers).
4. **Retention of the rest is service-wide**, set in Quick-Release's DPA
   annex: act audit 1 year, read counters 90 days, control-plane audit 1
   year, dead letters 14 days, quarantine stubs with mail retention (ADR 0007
   already says so). Banquinha's organizations sometimes have long legal
   archive duties (invoices: 10 calendar years under
   [CIVA art. 52.º n.º 1](https://info.portaldasfinancas.gov.pt/pt/informacao_fiscal/codigos_tributarios/civa_rep/Pages/iva52.aspx));
   recommended: an agent inbox is a work queue, not that archive, and the
   DPA says so.
5. **Erasure means: gone from the live stores at once, from Cloudflare's
   recovery copies within 30 days.** D1 Time Travel and DO point-in-time
   recovery keep 30 days on Workers Paid and cannot be turned off; R2 has no
   versioning. The EDPB accepts backups that lag the live system if the
   controller is transparent about it and keeps a log of deletions
   ([01/2022](https://www.edpb.europa.eu/system/files/documents/2023-04/edpb_guidelines_202201_data_subject_rights_access_v2_en.pdf)
   §110). Recommended: an **erasure ledger** (ids only) that is re-applied
   after any restore, and a 30-day statement in the DPA.
6. **There is no message-level erasure or export path.** Agents cannot
   delete (ADR 0009) and Banquinha sees no delivered mail (ADR 0007), so an
   organization cannot answer an access or erasure request about one sender
   (Art. 15, 17, one month under Art. 12(3)) without us. Recommended: two
   provisioning RPCs, metadata-only lookup by sender and erasure by message
   id or sender, both audited; a full export can wait for the operator path
   (#4).
7. **Inbox deletion misses four things** (§3.3): `dead_letters` rows with
   sender addresses, the inbox `purpose` text, Cloudflare-side copies (logs,
   PITR, Email Routing analytics) and a confirmation to the organization.
8. **Residency: EU storage with worldwide processing is acceptable without
   Regional Services (lawyer/DPO).** Cloudflare's DPA anticipates processing
   outside the EEA and covers it with the SCCs and the EU–US Data Privacy
   Framework (§6), whose adequacy decision stands (the General Court upheld
   it on 3 September 2025; an appeal, C-703/25 P, is pending). Regional
   Services is an Enterprise add-on, and the compatibility table marks it
   not applicable to Email Routing, so even Enterprise would not keep SMTP
   reception in the EU.
9. **Workers Logs are the weak spot.** Without a Customer Metadata Boundary
   (Enterprise) they "may be stored in Cloudflare's core data centers
   globally", kept up to 7 days, with no delete. Our logs carry recipient
   addresses (`email.*`), whole dead-letter bodies with sender addresses
   (`dlq.recorded`), and the invocation logs record request URLs, which
   carry `from=`, `message_id=` and the search text `q=`. Recommended:
   minimise the custom logs and turn invocation logs off (or drop the query
   string). Analytics Engine is not used (no binding).
10. **Before go-live:** the DPA and sub-processor terms, both Art. 30 records,
    retention jobs with an R2 lifecycle backstop, the deletion gaps fixed,
    log minimisation, the erasure ledger and lookup/erase RPCs, and privacy
    wording for organizations. Regional Services, Metadata Boundary,
    self-service export and an application-level encryption key can wait.

## 1. Inventory: where personal data is stored or logged

"Personal data" is any information relating to an identifiable person
([GDPR Art. 4(1)](https://eur-lex.europa.eu/eli/reg/2016/679/oj)), so the
inventory counts e-mail addresses, IP addresses, names in headers, and
pseudonymous ids that Banquinha can link to a person (acting user ids).

### Inbox Durable Object (SQLite, EU jurisdiction)

| Data | What it holds | Lifetime today | What deletes it |
| --- | --- | --- | --- |
| `messages` (`src/inbox-do.ts:83-126`) | Envelope from/to, From/To/Cc/Reply-To, Subject, Message-ID, References, body text up to 1 MiB, author mailbox, `auth_record` with the sender's **IP** (`remoteIp`, `src/inbox-do.ts:584-593`) | **Forever** (delivered); quarantined: body until stubbed | Only the inbox purge (`deleteAll`, `src/inbox-do.ts:956-964`). No retention job; no `DELETE FROM messages` anywhere in `src/` |
| Quarantine stubs (`src/inbox-do.ts:655-669`) | The row minus body and attachments: addresses, headers, verdict, sender IP | **Forever** | Inbox purge only. ADR 0007 says stubs follow mail retention, which does not exist yet |
| Quarantined bodies and attachments | As above | 30 days (config), then stubbed (`src/inbox-do.ts:1020-1043`, `src/scheduled.ts:28-37`) | Stubbing; R2 content by the DO alarm (`src/inbox-do.ts:1135-1177`) |
| `attachments` (`src/inbox-do.ts:145-157`) | Filename, type, size, SHA-256, R2 key | With the message | `ON DELETE CASCADE`; stubbing deletes rows (`:663`) |
| `messages_fts` (`src/inbox-do.ts:227-230`) | Cleaned subject, body, author address and name, filenames | With the delivered message | Trigger `unindex_removed_message` (`:242-245`) |
| `search_snapshots` (`:235-240`) | Delivery sequences only | 1 hour (`RELEVANCE_SNAPSHOT_SECONDS`, `:537`) | Swept lazily, 20 per new search (`:1560-1564`) |
| `sender_policy`, `sender_allowlist` (`:246-251`) | Allowlisted **addresses** or domains | Until changed | Policy RPCs; inbox purge |
| `sender_policy_changes` (`:75-82`) | Organization id, **acting user id**, request id, the entries added or removed (addresses) | **Forever** | Inbox purge only |
| `message_labels` (`src/inbox-acts.ts:99-108`) | Agent label names, who added them | With the message | Cascade |
| `decisions` (`src/inbox-acts.ts:114-129`) | Agent-written summary (≤ 4 KiB) and data (≤ 16 KiB); may quote the mail | With the message (ADR 0009) | Cascade; `UPDATE` blocked by trigger |
| `act_audit` (`src/inbox-acts.ts:81-95`) | Time, principal id, key id, operation, message id, outcome, typed details (state from/to, **label names** added/removed, decision ids) | **Forever** ("its own period is not set yet", `:78-80`) | Inbox purge only |
| `idempotency_keys` (`src/inbox-acts.ts:54-69`) | Fingerprint, the stored act **response** (can quote a decision) | 24 h nominal | Swept lazily, 50 per **later act** (`:204-211`, `:218`); a quiet inbox keeps expired rows (and their responses) until its message is deleted (`erase_replay_content`, `:66-69`) |
| `act_budget` (`:71-77`) | Principal id, UTC day, count | ~2 days | Same lazy sweep |
| `read_counters` (`src/inbox-do.ts:254-260`) | UTC day, principal id, operation, count | **Forever** | Inbox purge only |
| `message_access` (`:263-270`) | First/last body or attachment access per principal | With the message | Cascade |
| `quarantine_cleanup` (`:217-223`) | R2 prefixes (ids only) | Until R2 delete succeeds | Alarm |

### R2 (`mail` bucket, EU jurisdiction)

| Data | What it holds | Lifetime today | What deletes it |
| --- | --- | --- | --- |
| `<inbox>/<message>/raw.eml` | The whole raw MIME; custom metadata with **envelope from and to** (`src/mail-storage.ts:7-8`, `src/ingest.ts:84-87`) | **Forever** for delivered mail | Inbox purge (`src/inbox-deletion.ts:59`, `:73`); quarantine stubbing; in-flight mail for a deleted inbox (`src/ingest.ts:114-118`) |
| `<inbox>/<message>/att/<n>` | Decoded attachments | Same | Same |
| Orphaned raw mail | Raw objects the consumer never stored after 3 re-enqueues (`src/reconcile.ts:20`, `:58-62`) | **Forever** (logged once, never deleted) | Inbox purge only |

No lifecycle rule is configured on the bucket (`alchemy.run.ts:68`); new
buckets get only the default rule that expires multipart uploads after 7 days
([R2 object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)).

### D1 (`control`, EU jurisdiction)

| Table | Personal data | Lifetime today | What deletes it |
| --- | --- | --- | --- |
| `inboxes` (`migrations/control/0001_init.sql:4`) | `purpose`, organization-written free text (`:10`) | **Forever**, also after deletion | Nothing (row kept for the tombstone) |
| `addresses` (`0001_init.sql:38`) | Local part, which can be a person's name | Forever by design (tombstone, ADR 0001/0005) | Never |
| `dead_letters` (`0001_init.sql:46`, `src/control.ts:406-411`) | The whole queue message: **envelope from and to**, local part, R2 key | **Forever** | Nothing, not even inbox deletion |
| `reconciliation_attempts` (`0003`) | R2 keys (ids) | ~7 days + 1 h | `pruneReconciliationAttempts` (`src/control.ts:380-384`, `src/reconcile.ts:81`); inbox purge (`src/control.ts:311`) |
| `control_audit` (`0004`) | Organization id, **acting user id** and role, request/trace ids, details: local parts (`src/provisioning.ts:299`), principal names (`:627`, `:685`) | **Forever** | Nothing |
| `principals` (`0005:6`) | Name, description (organization-written) | **Forever**; deleted principals keep the row "for the audit" | Nothing |
| `credentials` (`0005:23`) | Key id, SHA-256 of the token, label, `last_used_at` | **Forever** (revoked or expired rows stay) | Nothing |
| `grants` (`0006:8`) | Principal–inbox pairs | Until revoked | `revokeGrant`; principal or inbox deletion (`src/control.ts:269`) |

### Queues, Workflows, Worker memory

| Data | What it holds | Lifetime | Source |
| --- | --- | --- | --- |
| `ingest` queue and its DLQ (EU) | `IngestMessage`: inbox id, local part, R2 key, **envelope from and to**, size, time (`src/env.ts:4-8`, `src/ingest.ts:66-74`) | Until consumed; unconsumed messages up to the retention period, 4 days by default, 14 at most ([Configure Queues](https://developers.cloudflare.com/queues/configuration/configure-queues/), [limits](https://developers.cloudflare.com/queues/platform/limits/)). `alchemy.run.ts:69-73` sets none. What happens to acknowledged messages is not documented | Queues |
| Deletion Workflow (EU) | Params: inbox id; step outputs: object counts | 7 days by default on Workers Paid, up to 30 ([Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/)) | `src/inbox-deletion.ts:16-23` |
| Failed-auth IP block list | Client **IP** → blocked-until, at most 10,000 per isolate | 60 s per entry, isolate memory only | `src/agent-gate.ts:43-71` |
| Rate Limiting bindings | Keys: principal id, inbox id, client **IP** | Counter windows of 60 s; Cloudflare's storage of keys is not documented | `src/agent-gate.ts:100`, `src/ingest.ts:52` |

### Logs and analytics

`log()` writes one JSON line per event to `console.log` (`src/log.ts:1-2`), and
the Worker has Workers Logs **and invocation logs** on
(`alchemy.run.ts:114`).

| Event | Personal data in it |
| --- | --- |
| `email.rejected`, `email.deferred`, `email.accepted` (`src/ingest.ts:37`, `:47`, `:54`, `:59`, `:91`, `:97`, `:105`) | `to`: the full **recipient address**, with any `+tag`; for an unknown address, whatever the sender typed |
| `dlq.recorded` (`src/ingest.ts:208`) | The whole queue message: **envelope from** (a third party's address) and to |
| `consume.*`, `reconcile.*`, `quarantine.*`, `inbox.*`, `quota.*` | Ids, sizes, timings; `error: String(error)` can carry whatever an error message holds |
| `agent_auth_failed` (`src/agent-gate.ts:98`), `mcp_error` (`src/agent-mcp.ts:174`) | Reason or error name only |
| `control_audit_failed`, `provisioning_failed` (`src/provisioning.ts:210`, `:240`) | Method and error text |
| **Invocation logs** (platform) | "the request method and the request URL" for fetch handlers ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)). Our URLs carry inbox and message ids and the list filters `from=` (a sender address) and `message_id=`, and search text `q=` (`src/agent-api.ts:120-140`). Whether headers or client IPs are recorded is not documented (spike 0008). _Updated 2026-12-10:_ spike 0007 found the client IP and envelope sender and recipient recorded; the query string (`q`, `from=`) is no longer logged, because it is redacted on every stage, and Traces are pinned off ([#86](https://github.com/Quick-Release/bnq-agent-inbox/issues/86), ADR 0011) |

**Analytics Engine is not used:** no binding in `alchemy.run.ts`, no
`writeDataPoint` in `src/`. If it is added, data is kept three months
([limits](https://developers.cloudflare.com/analytics/analytics-engine/limits/));
the page says nothing on location.

**Outside our code, at Cloudflare:** Email Routing records per-message
events with "sender, recipient, subject, message ID", kept 31 days
([Email Routing analytics](https://developers.cloudflare.com/email-routing/get-started/email-routing-analytics/)).

_Updated 2026-12-10_ from the log research
([#85](https://github.com/Quick-Release/bnq-agent-inbox/issues/85),
`cloudflare-own-logs.md` on the branch `research/cloudflare-log-retention`,
"What this changes"):

- **Confirmed:** Workers Logs keep 7 days, stored worldwide without a
  Metadata Boundary, with no delete; Email Routing analytics keep
  31 days with sender, recipient, subject and message ID (the page moved
  to `email-service/observability/metrics-analytics/`).
- **Retention is the same on Free and Paid** and can only grow: Cloudflare
  plans longer options, none shorter.
- **Email Routing analytics also keep** the authentication results,
  `sessionId` and `errorDetail`, and can't be turned off or shortened (API
  schema).
- **Three more stores, none of which can be turned off on our plan:**

  | Store | What it holds | Kept |
  | --- | --- | --- |
  | Zone HTTP analytics | Client IP, path, user agent and country of each sampled agent API request (the query string likely too) | 31 days |
  | Security Events | IP, path and query string of any request a security rule acted on or flagged | 31 days |
  | Workers Issues occurrences | Request details of failed invocations | 7 days |

  They are disclosed as Workers Logs are: in the processing facts sheet,
  the organization notice and the processor's Art. 30 record
  ([#114](https://github.com/Quick-Release/bnq-agent-inbox/issues/114) E2).

### Gaps

1. **Kept forever:** delivered mail and its R2 objects, quarantine stubs,
   orphaned raw mail, `act_audit`, `read_counters`,
   `sender_policy_changes`, `dead_letters`, `control_audit`, deleted
   principals, old credentials, deleted inboxes' `purpose`.
2. **Missed by inbox deletion:** `dead_letters` (sender addresses), the
   `purpose` text, and the Cloudflare-side copies in §3.3.
3. **Lazy expiry:** expired idempotency responses (which can quote decision
   text) stay until the same inbox sees another act.
4. **Logs** carry addresses and search text (above). _Updated 2026-12-10:_
   search text no longer (the query string is redacted); the client IP and
   envelope addresses stay, 7 days, as the organization's data, disclosed
   (#86, #114 E1).

## 2. Roles (Q1)

### What the sources say

- A **controller** "determines the purposes and means of the processing"; a
  **processor** "processes personal data on behalf of the controller"
  ([GDPR Art. 4(7), 4(8)](https://eur-lex.europa.eu/eli/reg/2016/679/oj)).
- The test is factual, not contractual: "It is not possible either to become
  a controller or to escape controller obligations simply by shaping the
  contract" ([EDPB 07/2020](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)
  §28).
- A customer of a standardised, take-it-or-leave-it cloud storage service is
  still the controller; the provider is a processor "insofar as [it] does not
  process the personal data for its own purposes and stores the data solely
  on behalf of its customers and in accordance with instructions" (§30,
  example "standardised cloud storage service").
- Essential means are reserved to the controller: "which data shall be
  processed?", "for how long shall they be processed?", "who shall have
  access to them?" (§40). A controller using a standardised cloud service
  "must also make sure that their specific instructions on storage periods,
  deletion of data etc. are respected" (example "Cloud service provider"
  after §84).
- An e-mail provider "will normally be considered a controller in respect
  of the processing of personal data that is necessary for the operation of
  the service as such (e.g., traffic and billing data)", but not of the
  message content when it only transmits it (§27, example "Telecom
  operators").
- Art. 28(3) lists what the processor contract must contain (instructions,
  confidentiality, Art. 32 security, sub-processor conditions, assistance
  with data subject rights, deletion or return at the end, audits). Art.
  28(2) and 28(4): a sub-processor needs the controller's prior written
  authorisation, specific or general; under a general one, the processor
  must inform the controller of changes and allow objection. "It is …
  not sufficient for the processor to merely provide the controller with a
  generalized access to a list of the sub-processors" (07/2020 footnote 54).
- Each processor keeps its own record of processing (Art. 30(2)); the CNPD
  says an entity that is both controller and processor "deve manter dois
  registos diferenciados"
  ([CNPD](https://www.cnpd.pt/organizacoes/outras-obrigacoes/registo-de-atividades-de-tratamento/)).
- **Cloudflare's DPA** (v6.4): the customer "is the Controller (or a
  Processor processing Personal Data on behalf of a third-party
  Controller)", Cloudflare a processor or sub-processor (§2.3); a customer
  that is a processor warrants that its controller authorised Cloudflare's
  appointment (§2.4). General authorisation of sub-processors; new ones are
  added at least 30 days before they start; objections within 10 days, and
  the remedy is terminating the affected service (§4.3–4.4). The list is
  [published](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/)
  with an RSS feed; for the Developer Platform it names Google LLC and
  Oracle America besides Cloudflare's 18 affiliates.

### Applied here (recommendation, lawyer/DPO)

| Party | Role | Why |
| --- | --- | --- |
| **Organization** (Banquinha tenant) | Controller of the mail in its inboxes, of decisions its agents write, and of the access records | It decides the purpose (the inbox **purpose** is literally its field), who reads (grants), and should decide how long (retention) |
| **Quick-Release** (assumed to run both Banquinha and this service; if Banquinha is a separate legal entity, it is the processor and Quick-Release its sub-processor) | Processor for organizations | Stores and serves mail only on their instructions; no own use of content |
| Quick-Release | Controller of its own service data | Operational logs, the failed-auth IP block list, abuse and capacity handling (EDPB §27 "traffic … data"). Keep these minimal (§3.4) |
| **Cloudflare** | Quick-Release's sub-processor | DPA §2.3–2.4 |
| Cloudflare's sub-processors (Google, Oracle for the Developer Platform; affiliates) | Further sub-processors | Must be listed in, or referenced by, Quick-Release's terms with organizations |
| **Agents' operators** (whoever runs a principal) | The organization itself, or the organization's own processor or recipient | A grant is the organization's instruction to disclose. If an agent sends mail to an LLM provider, that is the organization's processing, not ours |
| **Third-party senders** and people named in mail | Data subjects | Their requests go to the organization (controller) |
| Banquinha **acting users** | Data subjects (in `control_audit`, `sender_policy_changes`) | Their organization is controller; we process for it |

What follows for the contracts:

1. Banquinha's terms need an **Art. 28 data processing agreement** with each
   organization: subject (agent inboxes), duration, nature and purpose,
   types of data (mail content and metadata of third parties, agent
   decisions, access records), categories of data subjects (senders,
   people named in mail, the organization's users), and the Art. 28(3)(a–h)
   clauses.
2. **Sub-processors:** list Cloudflare (with a link to its list) and take a
   general authorisation; flow Cloudflare's changes down **actively**
   (EDPB footnote 54): watch the RSS feed and notify organizations. Cloudflare
   gives at least 30 days' notice but only 10 days to object (DPA §4.4), so
   an organization's objection has to reach us within a few days of
   Cloudflare's notice; recommend notifying organizations within 2 days
   and giving them 7 to object.
3. **Deletion at the end** (Art. 28(3)(g)): the inbox deletion Workflow is
   the mechanism; the EDPB asks the processor to "confirm to the controller
   that the deletion has been completed within an agreed timescale" (07/2020
   §141) — today nothing tells Banquinha when the purge finished.
4. **Breach notice:** processor to controller "without undue delay" (Art.
   33(2)); Cloudflare promises the same, with no hour count (DPA §3.1(e)).
   The organization has 72 hours towards the CNPD (Art. 33(1)), so our
   promise should be concrete (for example 48 hours).

## 3. Retention, erasure and access (Q2, Q3)

### 3.1 Legal frame

- Storage limitation: kept "for no longer than is necessary for the purposes"
  ([GDPR Art. 5(1)(e)](https://eur-lex.europa.eu/eli/reg/2016/679/oj));
  recital 39: "time limits should be established by the controller for
  erasure or for a periodic review".
- Portugal, [Lei 58/2019 art. 21.º](https://files.diariodarepublica.pt/1s/2019/08/15100/0000300040.pdf):
  the retention period is the one fixed by law or regulation, "ou, na falta
  desta, o que se revele necessário para a prossecução da finalidade" (n.º
  1); data needed to prove compliance with contractual or other obligations
  may be kept until the limitation period of the corresponding rights runs
  out (n.º 3); when the purpose ends, the controller destroys or anonymises
  (n.º 4); where the law imposes a retention period, erasure under Art. 17
  can only be exercised after it (n.º 5).
- **No Portuguese rule found that fixes a retention period for received
  e-mail as such.** Sector rules attach to the content and bind the
  organization, for example invoices and supporting documents for 10
  calendar years ([CIVA art. 52.º n.º 1](https://info.portaldasfinancas.gov.pt/pt/informacao_fiscal/codigos_tributarios/civa_rep/Pages/iva52.aspx)).
  (lawyer/DPO) whether an organization that routes invoices to an agent
  inbox relies on it as its archive.
- A processor must, "at the choice of the controller", delete or return the
  data at the end of the service and delete copies (Art. 28(3)(g)), and must
  assist with data subject requests (Art. 28(3)(e)).

### 3.2 Recommended retention (each is a decision below)

| Data | Recommended | Set by | Why |
| --- | --- | --- | --- |
| Delivered mail, attachments (R2), FTS, labels, decisions, `message_access`, idempotency responses | Per inbox: default **90 days** from delivery, bounds **7 days to 2 years** | Organization at `createInbox`, changeable later (provisioning RPC) | Essential means belong to the controller (07/2020 §40); a work queue needs weeks, not years; a cap keeps "forever" out |
| Quarantined content | 30 days, as today (ADR 0007) | Service | Unchanged |
| Quarantine stubs | Same as the inbox's mail retention, from arrival | Follows the inbox | ADR 0007 already says so; stubs hold sender addresses and IPs |
| Orphaned raw mail | Delete after the reconciliation window (7 days) plus a margin, e.g. 14 days | Service | Never deliverable; today kept forever |
| `act_audit` | **1 year**, service-wide; purged with the inbox | Service (DPA annex) | Lets an organization trace who changed what well past mail retention; holds no free text, only ids and label names (ADR 0009) |
| `read_counters` | **90 days** | Service | Aggregates for abuse and capacity; old days have no use |
| `sender_policy_changes` | Keep while the inbox exists (it explains releases), but replace the actor id after 1 year | Service | Release points at it (ADR 0007) |
| `control_audit` | **1 year** (lawyer/DPO: longer under Lei 58/2019 art. 21.º n.º 3?) | Service | Records acting users' changes |
| Deleted principals, revoked/expired credentials | Purge name, description and hash 1 year after deletion or expiry (when no audit row needs the name any more) | Service | The row is kept only "for the audit" |
| Deleted inbox `purpose` | Clear at purge | Service | No purpose after deletion; the tombstone needs only the address |
| `dead_letters` | **14 days**; delete with the inbox | Service | Operational only; holds sender addresses |
| Idempotency keys | 24 h, as decided; add a bounded sweep outside acts (scheduled run or with the retention job) | Service | Closes the lazy-sweep gap |
| Workers Logs | 7 days (platform maximum; no delete) | Cloudflare | Minimise content instead (§3.4) |
| Queue messages | Platform default (4 days); acknowledged messages are not documented | Cloudflare | Contain envelope addresses; nothing to tune today |
| Workflow instances | 7 days default; ids only | Cloudflare | Nothing personal |
| Email Routing analytics | 31 days | Cloudflare | Not configurable; disclose |

**How to delete on schedule (recommended).** The `*/15` cron already fans
out to every live inbox (`src/scheduled.ts:28-37`); add a
`expireMessages(now, retention)` DO call next to `expireQuarantine`,
deleting a bounded batch of the oldest delivered messages per run in one
transaction (cascades and triggers do labels, decisions, access, FTS,
replay content and `retention_floor`), then deleting their R2 prefixes
through the same cleanup-record-plus-alarm path quarantine uses
(`src/inbox-do.ts:1135-1177`). Delete by `delivered_at` (or `received_at`)
age. Add **one R2 lifecycle rule as a backstop** at the service maximum
plus a margin (for example 2 years + 30 days): it works by age since upload
and per prefix, and removes objects "typically … within 24 hours" of expiry
([R2 object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)),
so it cannot carry per-inbox retention but catches anything the DO path
missed. The audit and counters age out the same way, in the same call.

### 3.3 Erasure (Art. 17, 19) and the deletion Workflow

**What the sources say.**

- Erasure "without undue delay" on the Art. 17(1) grounds, with exceptions
  in 17(3) (legal obligation, legal claims and others).
- The controller answers within one month, extendable by two (Art. 12(3)).
- Art. 19: the controller communicates erasure "to each recipient to whom
  the personal data have been disclosed, unless this proves impossible or
  involves disproportionate effort".
- Backups: "A decrease in data in the live system (e.g. erasure after the
  retention period … or following an erasure request) will in some cases
  only be overwritten in the back-up data at the time of the subsequent
  back-up"; the controller "needs to be transparent about this situation",
  helped by "a log of deletions in the live production system"
  ([EDPB 01/2022](https://www.edpb.europa.eu/system/files/documents/2023-04/edpb_guidelines_202201_data_subject_rights_access_v2_en.pdf)
  §110). Data already deleted under a retention policy "cannot be provided"
  (§37).
- **D1 Time Travel:** restore to any minute "within the last … 30 days on
  the Workers Paid plan"; "It is always on"; no way to turn it off is
  described ([D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)).
- **DO point-in-time recovery:** restore the whole SQLite database "to any
  point in time in the past 30 days"; `deleteAll()` "removes the entire
  contents" and is atomic ([SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)).
  Whether a bookmark from before `deleteAll()` can still be restored is not
  stated (spike 0008).
- **R2:** versioning operations are unimplemented and no soft-delete or
  recovery is described ([S3 API](https://developers.cloudflare.com/r2/api/s3/api/)),
  so a delete is final as far as the docs go.
- DO data is encrypted at rest with AES-256 under keys Cloudflare manages
  ([DO data security](https://developers.cloudflare.com/durable-objects/reference/data-security/)).

**What erasure means here (recommendation).**

1. **Message-level erasure** deletes the message row (cascades and triggers
   remove attachments, labels, decisions, access records, FTS row and replay
   content, ADR 0009 consequences), and its R2 prefix. That covers the
   sender's data *in* that message. Mentions of the same person inside other
   messages or decisions cannot be found reliably; an erasure by sender
   address finds what is indexed (author, envelope, FTS on the address).
2. **Append-only decisions are no obstacle:** they are append-only against
   agents (an `UPDATE` trigger), not against deletion; they go with the
   message. The act audit keeps the message id and label names, never
   content. (lawyer/DPO) whether label names are content: they are agent
   chosen (`[a-z0-9._:-]{1,64}`, ADR 0009) and could encode a name.
   Recommended: on message erasure, null the label lists in that message's
   audit details too.
3. **Recovery copies:** erased data stays restorable in D1 and DO for 30
   days. Say so in the DPA ("removed from live storage immediately; from the
   provider's recovery copies within 30 days"). Keep an **erasure ledger**
   in D1 (inbox id, message ids or the sender's hashed address, time;
   no content) and re-apply it after any point-in-time restore; never
   restore past an erasure without it. This is the EDPB's "log of deletions".
4. **Art. 19 recipients:** the agents that read the message are the
   organization's recipients. `message_access` (who read the body or
   attachments, first and last time) is exactly the list the organization
   needs; return it with the erasure result **before** the cascade deletes
   it.

**How `src/inbox-deletion.ts` measures up.** It marks the DO deleting,
waits 20 minutes for in-flight consumers, deletes the R2 prefix page by
page, purges the DO with `deleteAll()`, drops reconciliation rows and sets
`purged_at` with an audit row, and sweeps R2 again a day later
(`src/inbox-deletion.ts:48-76`). In-flight mail for a deleted inbox is
deleted by the consumer (`src/ingest.ts:114-118`). Concrete gaps:

1. **`dead_letters` rows survive** with envelope addresses
   (`src/control.ts:406-411`; `markInboxPurged` touches only
   `reconciliation_attempts`, `:304-316`). Delete them by R2 key prefix in
   the same batch.
2. **The inbox `purpose` survives** (`migrations/control/0001_init.sql:10`).
   Clear it in `markInboxPurged`.
3. **No confirmation to the organization** (EDPB 07/2020 §141). `purged_at`
   exists; expose it through `getInboxStatus` or the inbox listing with
   `includeDeleted`.
4. **Cloudflare-side copies** outlive the purge: D1 and DO recovery copies
   (30 days), Workers Logs (7 days), Email Routing analytics (31 days),
   Workflow instance state (7 days, ids only). Disclose; nothing to code.
   _Updated 2026-12-10_ (#85): Cloudflare-side copies now run to 31 days for
   zone HTTP analytics and Security Events as well as Email Routing, and
   Workers Issues occurrences keep request details 7 days.
5. **`control_audit`, `principals`, `credentials`** are organization-scoped,
   not inbox-scoped, so they are right to survive an inbox deletion; they
   need their own retention (§3.2) and an organization-level purge when an
   organization leaves Banquinha (Art. 28(3)(g)). No such purge exists.
6. A DO purge followed by a stray call re-creates nothing (the object needs
   `initialise()`), so that path is sound; R2's late sweep covers late
   writes.

### 3.4 Access requests (Art. 15) and the logs

- The data subject gets a copy and the Art. 15(1)(a)–(h) information,
  including "where possible, the envisaged period for which the personal
  data will be stored, or, if not possible, the criteria used to determine
  that period" (15(1)(d)) and safeguards for third-country transfers
  (15(2)).
- The search "has to be extended to also include personal data processed by
  the processor" (EDPB 01/2022 §125), and controller "(and any processors it
  uses)" should already have "appropriate ways to find and retrieve
  information regarding a data subject" (§126); short retention must not
  defeat access (§38).
- **Today an organization cannot do this alone:** Banquinha sees no mail
  (ADR 0007), agents can read but the organization would need an agent to
  page through every message, and quarantine is invisible to agents.
  Recommended for go-live: a provisioning RPC `findMessagesBySender(inbox,
  address)` returning metadata only (ids, dates, delivered or quarantined,
  subject length, attachment count), and an operator runbook to produce raw
  `.eml` copies on request; a self-service export waits for the operator
  path (#4).
- **Logs (recommendation):** stop logging full addresses. `email.*` events
  log the inbox id when the address matched, and for unknown addresses
  only `known: false` (or a keyed hash if abuse analysis needs grouping);
  `dlq.recorded` logs the R2 key and attempts, not the body. Invocation
  logs: either turn them off (`invocationLogs: false`; the custom events
  cover what operations need) or keep them and accept that search text and
  sender filters sit in Cloudflare's logs for up to 7 days. Workers Logs
  have no delete ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)),
  so an erasure request cannot reach them; short retention is the answer.

## 4. Residency (Q4)

### What the sources say

| Store | What the EU jurisdiction covers | Caveats |
| --- | --- | --- |
| Durable Objects | Objects "only run and store data within a region" | "A DurableObjectId will be logged outside of the specified jurisdiction for billing and debugging purposes"; Workers may access them "from anywhere in the world" ([DO data location](https://developers.cloudflare.com/durable-objects/reference/data-location/)) |
| D1 | Databases "only run and store data within a region"; read replicas stay in the jurisdiction | Queries can come from Workers anywhere ([D1 data location](https://developers.cloudflare.com/d1/configuration/data-location/)) |
| R2 | "guarantee objects in a bucket are stored within a specific jurisdiction" (storage only) | Cannot be changed after creation ([R2 data location](https://developers.cloudflare.com/r2/reference/data-location/)) |
| Queues | "only restricts where Queues stores and processes messages"; a DLQ must share the jurisdiction | Producers and consumers run anywhere ([Queues data location](https://developers.cloudflare.com/queues/configuration/data-location/)) |
| Workflows | Instances "only run and store data within a region" | "A Workflow's settings are stored outside of the specified jurisdiction"; step outputs and logs are not named ([Workflows data location](https://developers.cloudflare.com/workflows/reference/data-location/)) |
| Workers (our code) | Runs wherever the request lands | Restricting it needs **Regional Services**, "an Enterprise add-on", which covers "Running Cloudflare Workers scripts" ([Regional Services](https://developers.cloudflare.com/data-localization/regional-services/)) |
| Workers Logs | No jurisdiction | Follow the account's Customer Metadata Boundary if set; otherwise "may be stored in Cloudflare's core data centers globally"; 7 days at most ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)). With CMB, Workers logs and analytics are "not available outside US region … Use Logpush instead" ([compatibility](https://developers.cloudflare.com/data-localization/compatibility/), note 27) |
| Analytics Engine | Not used; no location stated | 3 months retention ([limits](https://developers.cloudflare.com/analytics/analytics-engine/limits/)) |
| Email Routing | Inbound SMTP is Cloudflare's | Regional Services: "not applicable"; Customer Metadata Boundary: compatible ([compatibility](https://developers.cloudflare.com/data-localization/compatibility/)) |

- The Data Localization Suite (Geo Key Manager, Customer Metadata Boundary,
  Regional Services) is an "Enterprise-only paid add-on"
  ([DLS](https://developers.cloudflare.com/data-localization/)). Without
  it, "by default no boundary is applied and logs may be stored in
  Cloudflare's core data centers globally"
  ([CMB](https://developers.cloudflare.com/data-localization/metadata-boundary/)).
- A **transfer** under Chapter V exists when an exporter subject to the GDPR
  makes data available to an importer in a third country (three cumulative
  criteria, [EDPB 05/2021](https://www.edpb.europa.eu/system/files/documents/2023-02/edpb_guidelines_05-2021_interplay_between_the_application_of_art3-chapter_v_of_the_gdpr_v2_en_0.pdf)
  executive summary). Transfers need an adequacy decision (Art. 45) or
  safeguards (Art. 46); even without a transfer, processing outside the EU
  carries risks to weigh under Art. 5, 24 and 32 (same summary).
- **Cloudflare's DPA:** "the parties anticipate that Cloudflare (and its
  sub-Processors) may process outside of the European Economic Area" (§6.1);
  the EU SCCs apply, Module Two where the customer is a controller and
  Module Three where it is a processor (§6.2(a)); "Cloudflare complies with
  the Data Privacy Framework", and DPF transfers are not restricted
  transfers, with the SCCs as fallback if the certification lapses (§6.4).
  The DPA makes no data-location commitment and does not mention the Data
  Localization Suite.
- **DPF adequacy:** the US "ensures an adequate level of protection for
  personal data transferred from the Union to organisations in the United
  States that are included in the 'Data Privacy Framework List'"
  ([Decision 2023/1795](https://eur-lex.europa.eu/eli/dec_impl/2023/1795/oj)
  Art. 1). The General Court dismissed the annulment action on 3 September
  2025 (T-553/23, ECLI:EU:T:2025:831); an appeal was brought on 31 October
  2025 (C-703/25 P, [OJ C/2025/6610](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=OJ%3AC_202506610)),
  pending as far as these sources show.

### Assessment (recommendation, lawyer/DPO)

- **EU storage, worldwide processing is acceptable for go-live without
  Regional Services.** Every store holding mail is EU-jurisdiction (ADR
  0002); the processing outside the EU (Worker execution, Email Routing's
  SMTP edge, logs, ids) is covered by Cloudflare's SCCs and DPF
  certification, which Quick-Release passes on to organizations through its
  DPA (Module Three on our side). This needs a transfer statement in the DPA
  and in each organization's privacy information (Art. 15(2)).
- **Regional Services would not make inbound mail EU-only anyway** (not
  applicable to Email Routing), costs an Enterprise contract, and would
  mostly move the Worker's processing. Consider it only if an organization
  contractually requires EU-only processing, and then also Customer Metadata
  Boundary (EU) for logs, with Logpush to an EU destination for reading them.
- **Workers Logs are the one store we choose that is not EU-bound.**
  Minimising their content (§3.4) is the cheap answer; CMB is the expensive
  one.
- **Watch C-703/25 P.** If the Court of Justice annuls the DPF decision,
  Cloudflare's DPA falls back to the SCCs (§6.4), and a transfer impact
  assessment becomes necessary (Recommendations 01/2020, not read here).

## 5. Before go-live, and what can wait (Q5)

**Must be true before real mail is stored on `bnq.pt`:**

1. **Contracts (lawyer/DPO):** Banquinha terms include an Art. 28 DPA with
   organizations naming Quick-Release as processor, Cloudflare as
   sub-processor (Cloudflare DPA §2.4 warranty satisfied), the transfer
   basis, retention defaults and bounds, the 30-day recovery-copy lag,
   breach notice time, and deletion at the end.
2. **Records:** Quick-Release keeps an Art. 30(2) processor record and a
   separate controller record for its own service data (CNPD: two records).
3. **Retention runs:** per-inbox mail retention with default and bounds, the
   R2 lifecycle backstop, and the service-wide periods for the audit,
   counters, dead letters, orphaned raw mail, control audit and deleted
   principals; the idempotency sweep outside acts.
4. **Deletion gaps fixed:** dead letters and `purpose` purged with the
   inbox; `purged_at` visible to Banquinha.
5. **Erasure and lookup:** the two provisioning RPCs (lookup by sender,
   erase by message or sender), the erasure ledger, and a runbook for
   access copies.
6. **Logs minimised** and the invocation-log decision taken.
7. **Spike 0008** answered (what the logs actually record; whether PITR
   undoes `deleteAll`; queue retention as deployed).

**Can wait:**

- Regional Services and Customer Metadata Boundary (Enterprise), unless a
  customer requires them.
- Self-service export for organizations (operator path, #4).
- An application-level encryption key (ADR 0008 is ready for one): Cloudflare
  already encrypts DO data at rest; a key of our own would not shorten the
  30-day recovery copies or stop logs, so it buys little for the cost.
- Organization-level offboarding purge (needed when the first organization
  leaves, not at launch); write it into the DPA now.
- Per-inbox audit retention (one service-wide period is enough).

## Open for a spike (needs Cloudflare)

Planned in [spike 0008](../spikes/0008-data-protection-checks.md) (needs a
go-ahead): what invocation logs record for an agent request and an `email()`
event (headers, client IP, `Authorization` redaction, query string); what
our custom events look like in Workers Logs; Email Routing analytics fields
for a test message; the deployed queues' retention; the deletion Workflow's
instance retention; whether a DO point-in-time bookmark from before
`deleteAll()` restores the data; D1 Time Travel's window on the control
database.

## Open for a local test (no Cloudflare)

1. A message delete in one DO transaction removes attachments, labels,
   decisions, access rows, FTS row and replay content, and raises
   `retention_floor` (the cascades exist; no test deletes a delivered
   message yet).
2. A batched `expireMessages` under the 2,000-row act volume stays within DO
   CPU limits.

## Decisions for the user

1. **Roles:** organization controller, Quick-Release processor, Cloudflare
   sub-processor, Quick-Release controller only of its own service data
   (recommended; it matches EDPB 07/2020 §27, §30 and Cloudflare's DPA §2.4);
   or Quick-Release as joint controller with organizations (Art. 26; needs
   an arrangement and makes us answer data subjects); or Quick-Release as
   sole controller (contradicts organizations deciding purpose and access).
2. **Who sets mail retention:** the organization per inbox, within service
   bounds (recommended; duration is an essential means, §40); one
   service-wide period; or per organization.
3. **Mail retention numbers:** default 90 days and bounds 7 days–2 years
   (recommended: a work queue, and a cap keeps "forever" out); or default 30
   days; or 1 year; or allow "unlimited" (not recommended under Art. 5(1)(e)).
4. **Act audit retention** (#36 deferred it): 1 year service-wide
   (recommended; outlives mail, holds no content); same as mail retention;
   or 2 years. Plus: null label names in the audit on a message-level
   erasure (recommended) or keep them.
5. **Read counters:** 90 days (recommended), 1 year, or same as mail.
6. **Control audit, policy-change actors, deleted principals and expired
   credentials:** 1 year, then delete or pseudonymise (recommended, subject
   to the lawyer's view on Lei 58/2019 art. 21.º n.º 3); or keep for the
   organization's lifetime and purge at offboarding.
7. **Dead letters and orphaned raw mail:** 14 days and purge with the inbox
   (recommended); or 30 days.
8. **Message-level erasure:** a provisioning RPC (Banquinha, acting user,
   audited) erasing by message id or sender address, returning the
   `message_access` readers for Art. 19 (recommended); an operator-only
   runbook for v1; or none (whole-inbox deletion only; leaves organizations
   unable to honour Art. 17 without deleting the inbox).
9. **Access requests:** metadata lookup by sender over provisioning plus an
   operator runbook for raw copies (recommended); a full export RPC now; or
   leave it to the organization's agents (they cannot see quarantine).
10. **Point-in-time recovery:** accept the 30-day lag, disclose it, keep an
    erasure ledger re-applied after restores (recommended); or never use
    PITR on inbox DOs (loses recovery from our own bugs).
11. **Residency:** EU storage with Cloudflare's SCC/DPF for processing, no
    Regional Services (recommended; RS would not cover Email Routing and
    needs Enterprise); or buy the Data Localization Suite now.
12. **Workers Logs:** minimise custom events and turn invocation logs off
    (recommended); keep invocation logs but stop putting addresses and
    search text in URLs (move `from`/`q` to a POST body or MCP only); or keep
    both as they are and disclose.
13. **R2 lifecycle backstop:** one bucket-wide rule at the service maximum
    plus 30 days (recommended); none (rely on the DO path); or rules per
    inbox prefix (1,000-rule limit, and per-inbox changes become Cloudflare
    API calls).
14. **Application-level encryption key:** not in v1 (recommended; little
    gain against the threats that matter here); or encrypt bodies and
    attachments with a Secrets Store key now.

## Proposed ADR and feature changes (not edited here)

- **New ADR (data protection):** roles; retention model (per-inbox mail
  retention with bounds, service-wide periods); erasure semantics (live
  stores now, recovery copies within 30 days, erasure ledger); residency
  position (SCC/DPF, no Regional Services); log minimisation.
- **ADR 0002:** replace "State this in the data-protection decision" with a
  pointer to the new ADR; Workers Logs residency answered (global unless
  CMB), Analytics Engine not used.
- **ADR 0005:** inbox deletion also deletes dead letters, clears `purpose`,
  and exposes `purged_at`.
- **ADR 0009:** the act audit's retention period (decision 4).
- **Feature 03:** log fields without addresses.
- **Feature 13 (step 10):** audit retention and reading build on decisions
  4–6; Workers Logs content.
- **GLOSSARY.md:** **Retention period** (how long an inbox keeps delivered
  mail), **Erasure** (message-level removal on a controller's request),
  **Erasure ledger**.
- **`src/env.ts` / config:** retention defaults and bounds, audit and
  counter periods.

## Sources

Legal: [GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj) (read from
`http://publications.europa.eu/resource/celex/32016R0679`), Art. 4, 5, 12,
15, 17, 19, 28, 30, 33, 44, 45 and recital 39 ·
[Decision (EU) 2023/1795](https://eur-lex.europa.eu/eli/dec_impl/2023/1795/oj)
· [OJ C/2025/6610](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=OJ%3AC_202506610)
(appeal C-703/25 P) · [EDPB 07/2020](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)
§27, §28, §30, §40, §140–142, footnote 54 ·
[EDPB 01/2022](https://www.edpb.europa.eu/system/files/documents/2023-04/edpb_guidelines_202201_data_subject_rights_access_v2_en.pdf)
§37, §38, §110 · [EDPB 05/2021](https://www.edpb.europa.eu/system/files/documents/2023-02/edpb_guidelines_05-2021_interplay_between_the_application_of_art3-chapter_v_of_the_gdpr_v2_en_0.pdf)
executive summary · [Lei 58/2019](https://files.diariodarepublica.pt/1s/2019/08/15100/0000300040.pdf)
art. 21.º · [CNPD, registo de atividades](https://www.cnpd.pt/organizacoes/outras-obrigacoes/registo-de-atividades-de-tratamento/)
· [CIVA art. 52.º](https://info.portaldasfinancas.gov.pt/pt/informacao_fiscal/codigos_tributarios/civa_rep/Pages/iva52.aspx).

Cloudflare terms: [Customer DPA v6.4](https://www.cloudflare.com/cloudflare-customer-dpa/)
§2.3–2.4, §3.1, §4.3–4.4, §5, §6, Annex 1 ·
[sub-processors](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/).

Cloudflare docs: listed under Method above.
