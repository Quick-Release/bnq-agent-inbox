# Art. 30(2) record: the Provider as processor

The **Provider**'s record of the processing it carries out for each
**organization** (GDPR Art. 30(2)), for the agent-inbox service. Its
companion is the [controller record](art30-controller-record.md). The CNPD
asks a company that is both controller and processor to keep two separate
records ("deve manter dois registos diferenciados").

**Form.** The sections follow the CNPD's processor template
(`templatedocrgpd_sub_v1.xlsx`, v1.0, 2019-01-15), one section per sheet. The
template is optional. Its blue columns are mandatory and its green ones
optional.

**Generic copy.** This public file is the generic record. It names no
organization. The **filled copy** adds one row per organization to section 3
and links that organization's signed DPA. It is kept privately with the
signed DPAs and the breach contact list, never in this repository. Both
copies are shown to the CNPD on request (Art. 30(4)).

**Status.** Decided by the co-founders before launch; counsel reviews after
launch ([go-live map](https://github.com/Quick-Release/bnq-agent-inbox/issues/84)).
Sources: the [processing facts sheet](processing-facts-sheet.md) and the
decisions in [Decide roles, contract promises and what else go-live needs](https://github.com/Quick-Release/bnq-agent-inbox/issues/112),
[Decide retention, erasure and access](https://github.com/Quick-Release/bnq-agent-inbox/issues/113),
[Decide transfers and the log position](https://github.com/Quick-Release/bnq-agent-inbox/issues/114)
and [Decide the breach-notice runbook](https://github.com/Quick-Release/bnq-agent-inbox/issues/119).
Where the facts sheet and those decisions differ, the decisions apply. The
facts sheet is brought in line in the go-live spec.

**Fields that wait for the DPA.** Fields marked **⟨DPA⟩** depend on the
annexes of [The Art. 28 DPA the pilot signs](https://github.com/Quick-Release/bnq-agent-inbox/issues/115),
which is still open. They are filled, or confirmed, when that DPA is decided.

## Change history (histórico de alterações)

| Date | Version | Recorded by | Sections changed |
| --- | --- | --- | --- |
| 2026-12-09 | 1.0 | Co-founders | All |
| 2026-12-10 | 1.1 | Co-founders | 6 (M10 links the breach-notice runbook) |
| 2026-12-11 | 1.2 | Co-founders | 4 (what survives deletion and in which role, as DPA S6(e) and S6(f) decided; controller record T05 and T06 linked, #179) |
| 2026-12-16 | 1.3 | Co-founders | 3, 4, 5 (feed subscriptions: P6, feed items and feed URLs as categories, their retention; no new recipient, #203) |
| 2026-12-19 | 1.4 | Co-founders | 4, 6 (agent deletion: agents granted `delete` delete finished messages, erased 24 hours later unless restored; P2, P3, P4, its retention, M01, M07; no new recipient, ADR 0018, #217) |
| 2026-12-25 | 1.5 | Co-founders | 6 (M12: the Provider's own mail may be read by a Workers AI model once switched on; nothing changes for other organizations, ADR 0020, #226) |

## 1. Processor (subcontratante)

| Field | Value |
| --- | --- |
| Name | The company trading as GETQUICK, under its registered name (the **Provider**) |
| NIPC, address, e-mail, phone | In the filled copy. Contact e-mail is a GETQUICK address outside `bnq.pt` ⟨DPA⟩ (the Annex I contact point) |
| Data protection officer | None designated. Assessment under Art. 37(1): in the [controller record](art30-controller-record.md#1-controller-responsável) |

## 2. Representative (se representante)

Not applicable. The Provider is established in the EU (Art. 27).

## 3. Controllers on whose behalf it acts (em nome de quem atua)

One row per organization, **in the filled copy only**. Each row holds:

| Column | Source |
| --- | --- |
| # | `E001`, `E002`, … |
| Type | Controller (responsável) |
| Name, address, e-mail, phone | The organization's Annex I entry ⟨DPA⟩ |
| Link to the contract | Path of the signed DPA in the private store ⟨DPA⟩ |
| Data protection officer | The organization's DPO from Annex I, if any ⟨DPA⟩ |
| Activity types | Mail-handling service: receiving, storing and making e-mail, and entries of the feeds the organization subscribes its inboxes to, available to the organization's agents; data storage |

The organization's breach contact (person, e-mail, phone) also comes from
Annex I. It is kept with the signed DPA, not in this record.

## 4. Processing carried out (tratamentos)

Every organization (each `E` row) receives the same six processing
activities. In the filled copy, the controller column lists every `E` row.

| # | Purpose (on behalf of the organization) |
| --- | --- |
| P1 | **Receive and store mail** sent to the organization's inbox addresses: accept it at the mail edge, check sender policy and DMARC, deliver or quarantine it, store the raw message and attachments, index delivered mail for search. |
| P2 | **Make mail available to the organization's agents**: list, search and read messages and attachments for principals the organization granted; record their labels, decisions and message state; record who read what (`message_access`), the act audit and read counters. Where the organization granted the `delete` scope, let an agent delete a message it finished with, hidden from agents at once and erased 24 hours later as in P4 ([ADR 0018](../adr/0018-agent-deletion-scope.md)). |
| P3 | **Carry out the organization's provisioning instructions** from its Banquinha users: inboxes, addresses, purpose, retention period, agent principals, credentials, grants, sender allowlist and its history, quarantine release, restoring messages its agents deleted; record each call in the control audit. |
| P4 | **Assist with data-subject requests**: find and erase one sender's messages, give readers for Art. 19, operator access copies within 5 working days, and the erasure ledger that re-applies an erasure after a point-in-time restore. The erasure of messages agents deleted (P2) takes the same path and is recorded in the same ledger, with the deleting agent principal. |
| P5 | **Run and secure the service** under the organization's instruction (Art. 32): the platform's invocation logs, analytics and error records, dead letters, and Cloudflare's point-in-time recovery copies. These are the organization's data, not the Provider's (decision E1 in [Decide transfers and the log position](https://github.com/Quick-Release/bnq-agent-inbox/issues/114)). |
| P6 | **Follow the feeds the organization subscribes its inboxes to** ([ADR 0016](../adr/0016-feed-items-as-a-second-message-source.md)): only its Banquinha users add or remove a feed subscription (a feed URL); fetch each feed on a schedule, store every entry that appears after the subscription was added as a **feed item** in the inbox, and make it available to the organization's agents as in P2. Feed items are kept, searched and erased by message id as mail is. |

**Categories of data** (the template's columns):

| Category | P1 | P2 | P3 | P4 | P5 | P6 |
| --- | --- | --- | --- | --- | --- | --- |
| Identity and identification | Names and addresses in headers and in mail text | The same, as read by agents | Banquinha user id, role and impersonation flag; principal names and descriptions; local parts (can be a person's name) | Sender address searched for (never stored in the audit) | Envelope sender and recipient | Author names and anyone named in a feed entry; the feed URL (can name a person, as a blog's host or path), with the Banquinha user who added it |
| Personal life, professional life, economic and financial | Whatever the sender writes: mail content is not chosen by the organization or the Provider | As P1 | Free text the organization writes (purpose, names, labels) | As P1, in access copies | Subject lines in Email Routing analytics | Whatever the publisher wrote in the entry (title, text, links, enclosure metadata): content it made public, not chosen by the Provider |
| Connection data | Sending server's IP address (authentication record) | — | — | — | Client IP of agent API calls; request times; message ids | Fetch times, the last error reason and the feed's `ETag` and `Last-Modified`; no IP of a person |
| Location, internet | — | — | — | — | — | — |
| Profiles | None. The Provider builds no profiles and never uses mail for purposes of its own (ADR 0010 standing rule) | — | — | — | — | None |
| **Art. 9(1)** | **Possible**: any special category a sender puts in a message or attachment | As P1 | — | As P1 | Possible in subject lines | **Possible**, as published by the feed's publisher |
| **Art. 10** | **Possible**: as above | As P1 | — | As P1 | — | **Possible**, as above |

Special category and criminal data are never sought or derived. They arrive
only at the sender's choice, or, in a feed item, as its publisher published
them in a feed the organization chose to follow. The safeguards are those in section 6, with
these in particular: access only through the organization's grants, a record
of every read, Banquinha never sees delivered content except on attended
inboxes (ADR 0019), storage in the EU,
and a retention period the organization chooses. The Annex II wording for
sensitive data (Clause 7.5) is ⟨DPA⟩.

**Categories of data subjects:** senders of mail to the organization's
inboxes and anyone named in a message (template column "Outros"); authors of
feed items and anyone a feed item names (P6; "Outros"); the
organization's Banquinha users (P3); people the organization names in free
text it writes (P3). Employees, clients, prospects and suppliers of the
organization appear among the senders and named people as the
organization's own use determines.

### Retention, and why

Art. 30(2) does not require periods, and the CNPD's processor template has
no column for them. They are kept here because the decisions give a reason
for each. The values and the config names are in the facts sheet's
[period tables](processing-facts-sheet.md#periods-set-by-our-config), which
win if this list drifts.

| Data | Period | Reason |
| --- | --- | --- |
| Delivered mail, feed items and stubs | The inbox's retention period: 90 days by default, 7 days to 2 years, chosen by the organization | The organization's instruction. An inbox is a work queue, not an archive: invoices and tax documents are archived by the organization elsewhere (CIVA art. 52.º) ⟨DPA⟩ work-queue clause |
| Quarantined content | 30 days, then a header stub | Time for a person to review and release |
| Act audit | 1 year | Which agent did what to a message, for incidents and disputes |
| Read counters | 90 days | Usage and abuse view |
| Acting user in allowlist changes | 1 year, then replaced | As the control audit |
| Control audit | 1 year | Answer a question about a change, investigate an incident (Art. 5(2)). Lei 58/2019 art. 21.º n.º 3 is not relied on; it is counsel's first question |
| Ended principals and credentials | 1 year, then anonymised | Attribute audit rows while the audit lives |
| Dead letters, orphaned raw mail | 14 days | Time to repair a failed ingestion |
| Removed feed subscriptions (feed URL, the user who added it) | 1 day, then deleted with the inbox's record of the entries it had seen | Only answers a late retry of the add, so it is not added back. A live subscription is kept until it is removed or its inbox is deleted |
| Messages an agent deleted (pending deletion) | 24 hours, then erased as in P4; an owner or admin can restore them (`restoreMessages`) until the erasure has run | Time to undo a buggy or injected agent's deletions. The organization chose to let that agent delete |
| Erasure ledger | 60 days | The 30-day recovery window with a margin |
| Address local parts | Kept forever as tombstones | Misdelivery prevention, which protects the data subjects. The organization notice advises role names |
| Point-in-time recovery copies | 30 days | Cloudflare; kept beyond use: never read or queried, used only for a restore, and every restore re-applies the erasure ledger first |
| Workers Logs, including invocation logs (client IP, envelope addresses) | 7 days, stored worldwide, no delete | Platform minimum; Cloudflare |
| Workers Issues occurrences | 7 days | Cloudflare |
| Email Routing analytics (sender, recipient, subject, message id) | 31 days | Cloudflare; cannot be turned off |
| Zone HTTP analytics, Security Events (client IP) | 31 days each | Cloudflare; cannot be turned off |

At the end of the contract the organization's data is returned on request (a
bulk export of the raw `.eml` files) and deleted within 30 days by the
offboarding runbook, with a written confirmation. Recovery copies expire
30 days later ([DPA](../handover/dpa.md), S6(c) and S6(d)). Under S6(e), the
platform copies expire on their own within the periods above; the erasure
ledger stays 60 days so that a restore removes the data again; and the inbox
records stay with ids, status, times and retention period only. The Provider
holds these on the organization's behalf as processor; S6(f) changes the
role only for the two records below.

Under S6(f), the address tombstones and control audit stop being processed
on the organization's behalf and are kept by the Provider as controller:
tombstones for good, to prevent address reuse and misdelivery; control-audit
rows for 365 days from each instruction, to demonstrate compliance. These
are recorded in the [controller record, T05 and T06](art30-controller-record.md#4-processing-tratamentos).

## 5. Recipients and international transfers (destinatários e transf intern)

| # | Recipient | Country | Data | Recipient category | Transfer basis | Processing |
| --- | --- | --- | --- | --- | --- | --- |
| C001 | Cloudflare, Inc. | United States, and wherever its network processes the request | All categories in section 4 | Sub-processor outside the EU (general authorisation; Cloudflare DPA v6.4) | EU–US Data Privacy Framework (Art. 45), with automatic fallback to the SCCs, Module Three (Art. 46(2)(c)). Not an Art. 49 derogation | P1–P6 |
| C002 | Cloudflare's own sub-processors for the services used (its published list names Google LLC and Oracle America besides its affiliates) | The countries on Cloudflare's list | As C001 | Further sub-processors | As C001, through Cloudflare's DPA | P1–P6 |

**Storage and processing.** Stored data stays in the EU jurisdiction (D1,
R2, Queues, the deletion Workflow and each inbox's Durable Object). Data may
be processed outside the EEA, including in the USA: the mail edge, the
Worker and Workers Logs. Nothing in this record may be read as saying that
data never leaves the EU.

**Fallback.** If the DPF decision is suspended or annulled, or Cloudflare's
certification lapses, every organization is told within 10 working days of
our becoming aware, with the basis that now applies, and may suspend the
transfers or terminate without penalty. A transfer impact assessment is
written only once the SCCs become the basis. The DPF events are watched with
Cloudflare's sub-processor list
([Watch Cloudflare's sub-processor list and pass changes on](https://github.com/Quick-Release/bnq-agent-inbox/issues/120)).

**Which names Annex IV lists** (Cloudflare, Inc. only, or also its own
sub-processors) is ⟨DPA⟩. Row C002 is kept until then.

**Feed hosts are not recipients.** Fetching a feed sends its host only a
request for the feed URL, from Cloudflare's network, with a generic
`User-Agent` and no cookies, credentials or organization identifiers. No
personal data goes to the host, and feeds add no sub-processor: feed items
are stored and processed on the same Cloudflare services as mail.

**Not recipients of the Provider.** The organization's agents, and any LLM
provider an agent uses, receive mail on the organization's own instruction.
They are the organization's recipients or processors, never the Provider's
sub-processors (decision A4). Banquinha is a product of the same company,
not a recipient: it never sees delivered content (ADR 0007), except on an
attended inbox (ADR 0019), where it shows the mail to the organization's own
owners and admins.

## 6. Security measures (medidas de segurança)

Stated as built. The Annex III wording is ⟨DPA⟩; these are its facts.

| # | Type | Concrete measures | Retention | Processing |
| --- | --- | --- | --- | --- |
| M01 | Logical access control | Agents use opaque random tokens of at least 256 bits; only a SHA-256 hash is stored. Every credential expires (90 days by default, 1 year at most). Grants per inbox and scope separate read from act; deleting needs a third scope, `delete`, granted only with both, and only finished messages can be deleted (ADR 0018). No agent scope can change sender policy, allowlists, quarantine or purpose (ADR 0006) | Ended credentials anonymised after 1 year | P2, P3 |
| M02 | Separation of untrusted content | Allowlist on by default with DMARC; quarantine for mail that fails it; agents never see quarantine; attacker-controlled fields marked untrusted (ADR 0007) | Quarantine 30 days | P1, P2 |
| M03 | Provisioning control | Only the organization's Banquinha users provision, through a service binding; data-subject methods for owners and admins only, never while impersonating; every call in the control audit (ADR 0004) | 1 year | P3, P4 |
| M04 | Event logging | Act audit and `message_access` per inbox; control audit in D1. Our own log events carry no addresses, client IPs, subjects, bodies, search text or tokens (ADR 0011, pinned by a test); the query string is never logged; Traces off | See section 4 | All |
| M05 | Encryption | Cloudflare-managed AES-256 at rest for D1, Durable Objects and R2; TLS in transit. This protects physical media, not reads through our account, a token or our Worker. No application-level key | — | All |
| M06 | Data location | D1, R2, Queues, the Workflow and Durable Objects created in the EU jurisdiction; each Durable Object checks it runs there | — | All |
| M07 | Retention and erasure | Scheduled run every 15 minutes enforces the periods; erasure by message or by sender, live at once; a message an agent deleted hidden at once and erased 24 hours later; erasure ledger re-applied after any point-in-time restore; inbox purge confirmed by `purgedAt` | Ledger 60 days | All |
| M08 | Backup and restore | Cloudflare point-in-time recovery for D1 and Durable Objects; a rehearsed [restore runbook](../runbooks/point-in-time-restore.md) | 30 days | All |
| M09 | Secrets and deployment | Secrets in Cloudflare Secrets Store, sourced from Sigillo, never in the repository (ADR 0008). CI checks but never deploys; operators deploy production from a clean `main` with a short-lived token; no DNS write in production tokens; deploy state encrypted in our account (ADR 0012) | — | All |
| M10 | Monitoring and incident response | Alert Monitors to an address outside `bnq.pt`, read every day; a [breach-notice runbook](../runbooks/breach-notice.md) with a 48-hour notice to each affected organization and a tabletop rehearsal before go-live ([Decide the breach-notice runbook](https://github.com/Quick-Release/bnq-agent-inbox/issues/119)) | Breach log: see the [controller record](art30-controller-record.md) | All |
| M11 | Physical security and infrastructure | Cloudflare's measures under its DPA (Annex 2) | — | All |
| M12 | Purpose limitation | Standing rule: the Provider never uses mail content for purposes of its own (no analytics, training or cross-organization signals) and never runs, selects or pays for an LLM that reads an organization's mail (ADR 0010). The one exception is the Provider's own public contact addresses, as controller, once switched on (ADR 0020) | — | All |
