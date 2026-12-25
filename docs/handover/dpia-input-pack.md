# DPIA input pack: agent inboxes on bnq.pt

The facts an organization needs for its own data protection impact
assessment (DPIA, Art. 35 GDPR) of the agent inboxes the Provider runs for
it. Decided on the go-live map
([#112](https://github.com/Quick-Release/bnq-agent-inbox/issues/112) G: the
DPIA is the organization's duty, we give a generic input pack with the DPA
and write no reference DPIA;
[#114](https://github.com/Quick-Release/bnq-agent-inbox/issues/114): the pack
flags subject lines in Email Routing analytics) and written in
[#143](https://github.com/Quick-Release/bnq-agent-inbox/issues/143). The
organization receives it with the [organization notice](organization-notice.md)
and the [DPA](dpa.md), whose Annex III promises it.

It is built from the
[processing facts sheet](../data-protection/processing-facts-sheet.md), with
DPA Annexes II and III, and, for how mail moves, the organization notice,
[ADR 0005](../adr/0005-ingestion-idempotency-and-limits.md) and
[ADR 0007](../adr/0007-sender-policy-and-untrusted-content.md). This English text is the source; the
organization receives it in European Portuguese as well
([`dpia-input-pack.pt.md`](dpia-input-pack.pt.md)).
`test/dpia-input-pack.test.ts` checks that every period it names is one the
facts sheet states, that it gives every period our config sets, that the two
languages carry the same numbers and sections, and that the notice, the DPA
and the facts sheet link it. When the facts sheet changes, this pack changes
with it. Not legal advice; counsel reviews it after launch.

---

## About this pack

**You do the DPIA.** As controller of the mail in your inboxes, you decide
whether a DPIA is needed and you carry it out. We think it most likely is:
the CNPD's list of processing that requires one, Regulamento n.º 1/2018
(item 9) (published as Regulamento n.º 798/2018, Diário da República, 2.ª
série, 2018-11-30), names the processing of data under Art. 9(1) or Art. 10
GDPR, or of highly personal data, using new technologies or a new use of
existing ones. Mail can hold any kind of data, correspondence is highly
personal, and software agents reading it is a new use of technology. Check
item 3 of the same list as well: special-category or highly personal data
collected indirectly, where informing the people concerned under Art. 14
GDPR is impossible or would take disproportionate effort (Art. 14(5)(b)),
which can be the case for people named in mail others send you.

**This pack is not a DPIA.** It is input to yours: a description of the
processing that GETQUICK (the Provider, your processor) runs for you on
Cloudflare, as built. It does not assess whether the processing is necessary
and proportionate for your purpose, or the risks to the people concerned;
those are your judgements. It also cannot describe what only you know:

- the purpose of each inbox, and your lawful basis for it;
- what your agents do with the mail, and whether any decision about a
  person is made by an agent alone (Art. 22 GDPR);
- the services your agents pass mail to, such as the provider of the AI model
  they use, which are your processors or controllers in their own right,
  never ours;
- the retention period you choose for each inbox;
- who on your side can create agents, change the allowlist and act on
  requests from the people concerned;
- how you inform senders and the people named in mail (we give you
  [wording to adapt](privacy-notice-template.md));
- the views of your data protection officer, if you have one, and of the
  people concerned or their representatives (Art. 35(2) and (9)).

We answer your questions about the processing (DPA Annex III). The facts
below are those of the service as built on the date you receive this pack;
ask us for the current version when you review your DPIA.

## What the processing is

Mail sent to an address at `bnq.pt` that you create through Banquinha is
received by Cloudflare Email Routing and handed to the service. The service
checks the mail's authentication and the inbox's sender policy, stores it,
and gives it to the software agents you create and grant access to, through
an API they call over HTTPS. Mail from senders not on the inbox's allowlist
is kept aside in quarantine and never shown to agents. Agents read, search,
label and record decisions on messages. They cannot send mail: the service
only receives. They delete mail only on an inbox where you granted an agent
the `delete` scope, and then only a message marked processed or ignored;
it is erased 24 hours later, and you can restore it until then. Mail is
deleted when the inbox's retention period ends, when you erase it, when
such an agent deletes it, or when the inbox is deleted.

## Data subjects

- **Senders** of mail to an inbox address, and **anyone named** in a
  message's headers, body or attachments. They include people who never
  chose this service and may not know an agent reads their mail.
- **Your Banquinha users**, whose user id, role and impersonation flag are
  recorded when they call the provisioning methods (creating or changing
  inboxes, agents, credentials and grants, finding and erasing mail) or
  change an inbox's sender policy.
- **People whose name you write** into fields you control: an inbox's
  purpose, an address's local part, an agent's name or description, a
  credential's label.

## The data

Everything the service stores is stored in the EU jurisdiction.

| Where | What, as personal data |
| --- | --- |
| Raw mail (Cloudflare R2) | The whole message as received, its decoded attachments, and the envelope sender and recipient. |
| Each message's record (the inbox's own store) | Envelope sender and recipient; the `From`, `To`, `Cc`, `Reply-To`, `Subject`, `Date`, `Message-ID`, `In-Reply-To`, `References` and `List-Id` headers; the author's address; the body text; the authentication result, which holds the **sending server's IP address**; a full-text search index over subject, body, author and attachment names. |
| Quarantined mail | The same. After its quarantine period it becomes a **stub**: body, attachments and raw mail are deleted; headers, addresses, the verdict and the sending IP stay. |
| Your agents' work | Labels (names agents choose), decisions (summaries and data agents write, which may quote the mail), message states, and which agent read which message body or attachment, first and last time. |
| Inbox records | The audit of agents' actions (time, agent, operation, message id, outcome, label names, decision ids); daily read counters; the sender allowlist (addresses or domains) and its change history with the acting user; stored replies for retried actions. |
| Service records (Cloudflare D1) | Inboxes (purpose, retention period); address local parts, kept as tombstones; agents (name, description); credentials (key id, a hash of the token, label, last use); grants; the control audit of your users' instructions; failed deliveries awaiting repair, which hold the envelope sender and recipient; the erasure ledger (ids only). |
| Cloudflare's logs and analytics | See [Cloudflare's own copies](#cloudflares-own-copies) below. |

The service's own log events carry ids, counts and reasons only: no
addresses, client IP addresses, subjects, bodies, search text or tokens.
Banquinha never sees delivered mail content, except on attended inboxes, where
your own owners and admins read and answer it there; its tools for requests from the
people concerned return metadata only. GETQUICK never uses mail content for
purposes of its own: no analytics, no training, no signals across
organizations, and no AI model that reads mail.

### Special categories, and the subject line

**Mail can contain any kind of data**, including special categories (Art. 9
GDPR: health, for example) and data on criminal convictions and offences
(Art. 10), at the sender's choice. The service does not look for such data
or treat it differently. Do not use an inbox mainly for special categories
of data without a DPIA that covers it.

**Flag: subject lines in Email Routing analytics.** Cloudflare's Email
Routing analytics keep, for 31 days, an event for each message with its
sender, recipient, **subject**, message id and authentication results. A
subject line can itself be special category data (Art. 9 GDPR), or data on
offences (Art. 10): "Results of your HIV test", "Sick note for March". These
events cannot be turned off, shortened or deleted, by you or by us, and an
erasure does not reach them. Cover this in your DPIA: for example, ask your
senders to keep such details out of subjects, and weigh it when you choose
what an inbox is for.

## How data flows

1. **The sender's mail server to Cloudflare.** Mail arrives over SMTP at
   Cloudflare's mail edge, which can be anywhere in the world (Email Routing
   has no regional option); it is encrypted with TLS when the sending server
   supports it. Cloudflare records the message in its Email Routing
   analytics.
2. **Cloudflare to the service.** Email Routing hands the message to the
   service's code (a Cloudflare Worker), which can run outside the EEA. It
   refuses mail for unknown, paused or deleted addresses and mail that is
   too large, stores the raw message in R2 in the EU, and queues a pointer
   to it. While an operator holds mail during an incident, it refuses mail
   with a temporary `421` reply before storing anything, so senders retry
   later and nothing is lost.
3. **The queue to the inbox.** The inbox's own store, in the EU, parses the
   message, records it, indexes it for search and applies the sender policy:
   mail from a sender on the allowlist is delivered; the rest is
   quarantined. Deliveries that keep failing wait as failed deliveries for
   repair.
4. **The inbox to your agents.** Your agents call the service's API over
   HTTPS with their own credentials and read only the inboxes they are
   granted. What they do with the mail next, and which services they pass
   it to, is yours to describe.
5. **Banquinha to the service.** Your Banquinha users create inboxes, agents,
   credentials and grants, set the sender policy (adding a sender to the
   allowlist releases that sender's quarantined mail), and find and erase a
   person's mail, through an internal Cloudflare
   connection, not over the public internet. Banquinha receives metadata
   only.
6. **Logs.** Cloudflare logs each request and each mail as described below.
7. **Deletion.** A scheduled run every 15 minutes deletes what has reached
   its period; erasure and inbox deletion remove mail on request.

## How long data is kept

The service enforces these periods with a scheduled run every 15 minutes. A
backlog drains over several runs, so a period is the earliest time data
goes, not an exact moment. A shortened retention period applies to mail
already stored, from the next run.

| Data | Kept | Counted from |
| --- | --- | --- |
| Delivered mail and everything derived from it (attachments, labels, decisions, reads, search index) | The inbox's retention period, which you choose: 90 days if you set none, at least 7 days, at most 730 days (2 years) | Delivery (a release from quarantine counts as delivery) |
| Quarantined content (body, attachments, raw mail) | 30 days, then a stub until the retention period ends | Arrival |
| Audit of agents' actions | 365 days | Each action |
| Daily read counters | 90 days | Their day |
| Acting user in allowlist changes | 365 days, then replaced with `removed` | The change |
| Allowlist change history | While the inbox exists; an erasure by sender replaces that exact address in it | The change |
| Control audit of your users' instructions, with its details (an address's local part, an agent's name), which are not anonymised with the agent | 365 days | Each call |
| Failed deliveries | 14 days | Arrival |
| Raw mail accepted but never stored by its inbox | 14 days | Arrival |
| Name, description, label and token hash of deleted agents and ended credentials | 365 days, then anonymised | Deletion, revocation or expiry |
| Agent credentials | 90 days by default, at most 365 days, then refused | Issue |
| Stored replies for retried actions | 1 day | The action |
| A message an agent with the `delete` scope deleted (hidden from agents, restorable by an owner or admin) | 24 hours, then erased like an erasure by id | The deletion |
| Erasure ledger (ids only) | 60 days | The erasure or purge |
| Any stored mail file (a backstop rule on the store) | 760 days | Upload |
| Address local parts | Forever, as tombstones, so an address is never given to another inbox | Creation |

The service also raises an alert if a deleted inbox is not purged within
6 hours; the promise is 2 days. Mail kept for your own legal duties, such as
invoices under article 52.º of the Código do IVA, belongs in your own
archive: an inbox is a work queue, not an archive.

Cloudflare keeps the copies below for its own periods.

### Cloudflare's own copies

Copies Cloudflare keeps that our code cannot delete. They are your data,
processed on your instruction to run and secure the service (Art. 32 GDPR),
and expire on their own.

| Copy | What it holds | Kept |
| --- | --- | --- |
| Workers Logs, including invocation logs | For each request and each mail: the client IP address of your agents, the envelope sender and recipient. Query strings (search text) are not logged. | 7 days, stored anywhere in the world, cannot be deleted early |
| Email Routing analytics | For each message: sender, recipient, **subject**, message id, authentication results | 31 days; cannot be turned off or shortened |
| Zone HTTP analytics | The client IP, path, user agent and country of sampled agent requests (likely the query string too) | 31 days; cannot be turned off on our plan |
| Security Events | The IP, path and query string of any request a security rule acted on or flagged | 31 days; cannot be turned off on our plan |
| Workers Issues | Request details of failed invocations | 7 days; cannot be turned off on our plan |
| Recovery copies of the databases and inbox stores | Everything in them, kept beyond use: never read, used only for a restore, after which every erasure is applied again | 30 days |
| Unconsumed queue messages | Envelope addresses | 4 days by default, 14 days at most |

Separately, Cloudflare uses the traffic data passing through its network
(**Network Data**) as a controller for its own purposes, such as protecting
its network, under its own terms, not ours.

## Recipients

- **Your agents**, the principals you create and grant access to an inbox.
  Granting access is your instruction to disclose that inbox's mail to them;
  they are your own recipients. The services they pass mail to are yours to
  name.
- **GETQUICK**, the Provider, your processor under the DPA. Its staff (the
  two co-founders) read content only on your documented instruction (an
  access copy, the return of your mail) or to restore the service.
- **Cloudflare, Inc.**, GETQUICK's sub-processor, which hosts and runs the
  whole service, and Cloudflare's own sub-processors (its published list
  names, for the Developer Platform, Google LLC and Oracle America besides
  its affiliates). Changes to the list are passed on to you within 2 days of
  Cloudflare's notice, and you may object (DPA S4).
- **Banquinha**, a product of the same company, through which your users
  give instructions. It receives metadata only, never delivered mail content.
- **No one else.** The service sends no mail and passes mail to no other
  service.

## Transfers

The mail and records the service keeps are stored in the EU; they may be
processed outside the EEA, including in the USA: at Cloudflare's mail edge,
in the service's code and in Workers Logs, which are stored worldwide. The
transfer rests first on Cloudflare, Inc.'s certification under the EU–US
Data Privacy Framework (Art. 45 GDPR) and, if that lapses, on the EU
Standard Contractual Clauses, which Cloudflare's DPA applies automatically.
If the Data Privacy Framework stops covering Cloudflare, Inc., we tell you
within 10 working days, and you may suspend the transfers or terminate (DPA
S5). An appeal against the framework's adequacy decision is pending before
the EU Court of Justice (C-703/25 P).

## Security measures as built

The full list is in Annex III of the [DPA](dpa.md).
The measures that bear most on the risks to the people concerned:

- **Who can read mail.** Only the agents you grant read an inbox, each with
  its own expiring credential (at most two live at a time, revocable at
  once), and every read of a body or attachment is recorded. A grant names
  one inbox and its scopes (`read`, `act`, and `delete` only with both);
  none reaches quarantined mail or
  the sender policy. Repeated failed authentication from an IP address is
  blocked. One organization's agents never see another's mail.
- **Who can reach your agents.** In the default policy mode, new mail is
  quarantined unless its author is on the inbox's allowlist. A domain entry trusts everyone who can send
  from that domain. An inbox's quarantine holds at most 500 messages or
  100 MiB; past that, the oldest quarantined messages lose their content
  early. Agents still read untrusted text: mail from an allowed sender can
  carry instructions aimed at them, and your agents must treat mail as data.
- **Your users.** Banquinha authenticates them; the service checks their
  role for every change, allows the tools for requests from the people
  concerned to owners and admins only, and refuses changes made while
  Banquinha support is signed in as a user.
- **Storage and transmission.** EU storage; Cloudflare encrypts data at rest
  with AES-256, with keys Cloudflare manages, which protects physical media,
  not reads through GETQUICK's account or code. HTTPS for agents; TLS for
  mail when the sending server supports it; credentials stored as a SHA-256
  hash.
- **Logging and minimisation.** Our own log events carry no addresses,
  subjects, bodies, search text or tokens, and a test enforces it; query
  strings are not logged and tracing is off.
- **Resilience and restore.** Each inbox has its own store; mail is accepted
  only once; failed deliveries are kept for repair; 30 days of recovery
  copies, with a rehearsed restore that applies every erasure again first.
- **Governance.** The infrastructure is declared in code, every change passes
  an automated test suite and runs on a separate test environment first,
  decisions are recorded in writing, and a breach-notice runbook tells you
  of a personal data breach without undue delay and at the latest within
  48 hours, leaving you time for your own 72 hours to the CNPD. GETQUICK
  holds no certification; Cloudflare holds ISO/IEC 27001, 27701 and 27018
  and a SOC 2 Type II report, whose scope does not name Email Routing,
  Workflows or Workers Logs.

## Rights of the people concerned

- **Access.** Your owners and admins find a sender's messages in an inbox
  through Banquinha: metadata, labels, the agents that read each one and the
  number of decisions, never the content. Decision text comes from your own
  agents. We send raw copies of named messages within 5 working days of your
  written request.
- **Erasure.** Your owners and admins erase messages themselves, by message
  or by sender. Erased mail leaves live storage at once and recovery copies
  within 30 days; each erased message's readers are returned for Art. 19
  GDPR.
- **What erasure does not reach**, disclosed for your assessment: mentions of
  the person in other messages, decisions or label names; the sender in the
  current allowlist (you remove it separately); the control audit's details;
  failed deliveries and raw
  mail never stored (up to 14 days); Cloudflare's logs and analytics above,
  the subject line included. Use labels that name categories, never people,
  and role names for addresses (`faturas`, `suporte`), not people's names.
- **Objection, restriction and the rest** are yours to handle; we forward
  any request we receive to your contact person and do not answer it.

## Points to cover in your assessment

Facts from above that a DPIA of this processing will likely need to weigh;
the weighing is yours.

- The subject line in Email Routing analytics (31 days, not deletable).
- Special categories and data on offences arriving unasked.
- People named in mail who do not know an agent reads it.
- What your agents do and which AI model providers they pass mail to.
- Processing outside the EEA, and Cloudflare's logs stored worldwide.
- Untrusted text reaching agents from allowed senders.
- Erasure's limits, and local parts kept forever as tombstones.
- The retention period you choose for each inbox.
