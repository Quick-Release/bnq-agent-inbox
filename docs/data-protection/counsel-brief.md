# Brief: data-protection positions to decide before go-live, for counsel after

> **Since 2026-12-09:** the co-founders research and decide each position
> before launch on the go-live map
> ([#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84): research
> #105–#110 for sections A–G, grillings #112–#114); counsel reviews them
> after launch. The DPA and the Art. 30 records, outside this brief, are
> #111, #115 and #116.

The question list for the co-founders before the first client
organization's mail is stored, and for the lawyer or DPO who reviews
Banquinha's agent-inbox service after launch. Each question below is one
**working position** from
[ADR 0010](../adr/0010-data-protection-retention-and-erasure.md), stated as
built in the [processing facts sheet](processing-facts-sheet.md). Please read
the facts sheet first: it describes what the service does today, not what we
would like it to do. The research behind it, with sources, is
[data-protection.md](../research/data-protection.md).

**How to answer.** For each question: **confirm**, **change** (say to what),
or **needs more facts** (say which). A "change" to a role, period or wording
goes back into the design before go-live; the last line of each question says
what it would touch. Tracked in
[Lawyer/DPO review of the points ADR 0010 marks](https://github.com/Quick-Release/bnq-agent-inbox/issues/87).

**Out of this brief, asked separately:** the text of the Art. 28 DPA in
Banquinha's terms and Quick-Release's Art. 30 records. Both are drafted from
the facts sheet once these answers are in.

## A. Roles and parties

**A1. Roles.** Each organization (Banquinha's client) is the **controller**
of the mail in its inboxes, its agents' decisions and the access records: it
chooses the purpose, who reads and how long mail is kept. Quick-Release is
its **processor**. Cloudflare, Inc. is Quick-Release's **sub-processor**.
Considered and rejected: joint controllership (Art. 26) and Quick-Release as
sole controller.
Do you confirm this allocation?
_If changed:_ the DPA's structure, who answers data subjects, the facts
sheet's Roles table.

**A2. Banquinha as a legal entity.** Is Banquinha the same legal entity as
Quick-Release? If it is separate, our position is that Banquinha is the
processor and Quick-Release its sub-processor. Which entity signs with the
organizations?
_If changed:_ the contract chain and which Art. 30 records exist.

**A3. Quick-Release as controller of its own service data.** Quick-Release
is controller only of operational logs, the failed-authentication IP block
list (60 seconds, in memory) and abuse handling. What is the lawful basis
for these (we assume legitimate interest, Art. 6(1)(f), for security)?
_If changed:_ the controller Art. 30 record; possibly a balancing test.

**A4. Agents and their LLM providers.** An agent the organization creates
and grants is the organization's own recipient. If the agent sends mail to
an LLM provider, that is the organization's processing, not ours. Do you
confirm that we are not responsible for it, and should the DPA say so?
_If changed:_ DPA wording; possibly limits on agent access.

## B. Retention periods

**B1. Mail retention chosen by the organization.** Each inbox has a
retention period: 90 days by default, from 7 days to 2 years, never
unlimited. Mail is deleted whatever its state, including mail waiting for a
human. The DPA says an agent inbox is a work queue, not the organization's
legal archive. Are these bounds acceptable? Does the work-queue clause
protect us adequately when an organization routes, for example, invoices
(CIVA art. 52.º: 10 years) to an inbox?
_If changed:_ config values `retentionLimits.mailRetentionDays.*` and the DPA
clause.

**B2. Service-wide periods.** Please confirm each number in the facts sheet's
table "Periods set by our config":

| What | Period |
| --- | --- |
| Quarantined content (body, attachments) before it becomes a header-only stub | 30 days |
| Act audit (who did what to which message; ids and label names, no content) | 1 year |
| Read counters | 90 days |
| Control audit (acting user id, role, method, target) | 1 year |
| Acting user's id in sender-allowlist changes | 1 year, then replaced |
| Deleted principals' and ended credentials' names, labels and token hashes | 1 year, then anonymised |
| Dead letters and orphaned raw mail | 14 days |
| Erasure ledger (ids only) | 60 days |

In particular: should the control audit be kept longer under **Lei 58/2019
art. 21.º n.º 3** (data needed to prove compliance kept until the limitation
period of the corresponding rights runs out)?
_If changed:_ one config value per row, and the facts sheet (a test keeps the
two in step).

**B3. Address local parts kept forever.** An inbox address's local part (the
part before `@bnq.pt`) is kept as a tombstone forever, so the address is
never given to another inbox and mail meant for one organization never
reaches another. A local part can be a person's name. Is keeping it forever
justified, or must it be anonymised after a period (accepting the risk of
reuse)?
_If changed:_ the address model (ADR 0001, ADR 0005).

**B4. Allowlist history keeps the entries.** The sender allowlist's change
history keeps the allowed addresses and domains as long as the inbox exists;
erasure by sender does not remove them. Is that acceptable?
_If changed:_ erasure would also have to rewrite allowlist history.

## C. Erasure and access

**C1. What erasure promises.** Erasure removes a message and everything
derived from it from live storage when the call returns, and from
Cloudflare's point-in-time recovery copies of D1 and Durable Objects within
30 days, which cannot be turned off. Is "removed at once from live storage,
from recovery copies within 30 days" an acceptable meaning of erasure under
Art. 17, as long as the DPA says so?
_If changed:_ the DPA wording; there is no technical way to shorten the
30 days on Cloudflare.

**C2. What erasure cannot reach.** Mentions of a person inside other
messages or agent decisions cannot be found reliably and are not promised.
Dead letters and orphaned raw mail age out within 14 days. Workers Logs (7
days) and Email Routing analytics (31 days) cannot be deleted. Is disclosing
these limits enough?
_If changed:_ more search, or shorter periods.

**C3. Label names as content.** Agents choose label names
(`[a-z0-9._:-]{1,64}`) and could write a person's name in one. On erasure we
clear the label names in that message's audit rows. Is that enough?
_If changed:_ also clear label names elsewhere.

**C4. Access requests.** The organization finds a sender's messages itself
(metadata only). Raw copies of named messages come from an operator through
a runbook (an expiring token, `.eml` files). There is no self-service export
yet. Is this enough to assist with Art. 15 and Art. 20 under Art. 28(3)(e)?
_If changed:_ self-service export moves into scope before go-live.

**C5. Art. 19 notice.** Erasure returns each erased message's readers (which
agent principal read it, first and last time), so the organization can tell
recipients. Is that what Art. 19 needs from us?

## D. Residency and transfers

**D1. EU storage, processing anywhere.** Every store we choose is created in
Cloudflare's EU jurisdiction. Processing (the SMTP edge, the Worker, logs) can
happen outside the EEA, under Cloudflare's DPA: the SCCs, and its EU–US Data
Privacy Framework certification with the SCCs as fallback. We do not buy
Regional Services or the Customer Metadata Boundary (Enterprise; Regional
Services does not cover Email Routing anyway). Is this transfer basis and
its wording acceptable? How should the pending appeal C-703/25 P against the
DPF adequacy decision be handled in the terms?
_If changed:_ possibly an Enterprise plan or a different mail edge, a large
change.

**D2. Workers Logs stored globally.** Cloudflare's Workers Logs are the one
store not bound to the EU: global, up to 7 days, no delete. See E1.

## E. The platform's own logs (the log position)

**E1. What Cloudflare's invocation logs keep.** For every mail and every API
request, Cloudflare's own invocation logs record the **client IP**, the
**envelope sender and recipient**. They are kept 7 days, stored globally and cannot be deleted. Our own log events
carry no addresses, IPs, subjects, bodies or search text, but the platform
attaches the envelope addresses to them. Our position: these are
Quick-Release's operational data (security and operations), kept 7 days and
disclosed.

The request's **query string**, which holds an agent's search text (`q`)
and a sender filter (`from=`), is **not logged**
([Log minimisation](https://github.com/Quick-Release/bnq-agent-inbox/issues/86),
ADR 0011; built in #130, a setting at no cost to alerts), and Traces are
pinned off. The client IP
and envelope addresses stay: Cloudflare offers no way to drop them short of
turning invocation logs off, which would blind two of our alerts.

Is keeping the client IP and envelope addresses for 7 days, disclosed,
acceptable?
_If not:_ after launch, we can move the agent API into a separate Worker
without invocation logs. That removes the client IP from Workers Logs
only: zone HTTP analytics and Security Events keep it 31 days, and the
envelope addresses stay in the `email()` logs. Not a change before go-live
([#114](https://github.com/Quick-Release/bnq-agent-inbox/issues/114), E1).

**E2. Other platform stores we cannot turn off.** On our plan Cloudflare
also keeps, and none of it can be configured:

- **Email Routing analytics** (31 days): per-message events with sender,
  recipient, **subject**, message id and SPF/DKIM/DMARC results;
- **zone HTTP analytics** (31 days): the client IP and path of sampled agent
  API requests;
- **Security Events** (31 days): the IP, path and query of any request a
  security rule acted on or flagged;
- **Workers Issues occurrences** (7 days): request details of failed
  invocations.

The facts sheet lists only the first today
([research note](https://github.com/Quick-Release/bnq-agent-inbox/blob/research/cloudflare-log-retention/docs/research/cloudflare-own-logs.md)).
Is disclosing these enough?

## F. Contract promises

**F1. Breach notice.** We tell the organization within 48 hours of becoming
aware, so it can meet its 72-hour notice to the CNPD. Cloudflare promises us
only "without undue delay". Is 48 hours the right promise?

**F2. Sub-processor changes.** Organizations give a general authorisation.
We pass on Cloudflare's notice of a new sub-processor within 2 days and give
organizations 7 days to object, inside the 10 days Cloudflare gives us. Is
that flow acceptable, and what happens to an organization that objects?

**F3. End of the service.** One inbox's deletion is confirmed by `purgedAt`
within 2 days. An organization-level purge (all inboxes, principals and
audits at once) is promised in the DPA and built before the first
organization leaves. Is a promise without the feature acceptable at
go-live?
_If changed:_ the organization purge moves into scope before go-live.

**F4. No encryption key of our own.** Cloudflare encrypts at rest; we hold
no application-level key (it would not shorten recovery copies or keep data
out of logs). Is that an adequate Art. 32 measure, stated as such?

## G. Anything else

**G1.** Is anything missing for go-live: a DPIA (Art. 35) for agents reading
third parties' mail, information to senders who never chose this service
(Art. 14 falls on the organization, but should the DPA require it?), or a
registration with the CNPD?
