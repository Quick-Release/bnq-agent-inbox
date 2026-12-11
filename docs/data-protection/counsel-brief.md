# Brief: data-protection positions to decide before go-live, for counsel after

> **Since 2026-12-09:** the co-founders research and decide each position
> before launch on the go-live map
> ([#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84): research
> #105–#110 for sections A–G, grillings #112–#114); counsel reviews them
> after launch. The DPA and the Art. 30 records, outside this brief, are
> #111, #115 and #116. Sections D and E below state the positions as
> decided and the questions left for counsel.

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

_Decided (#112 A, 2026-12-09); the questions below are kept as first
asked:_ one company, the one trading as GETQUICK under its registered name
(the **Provider**), signs, runs the service and holds the Cloudflare
account; "Quick-Release" below means the Provider. The roles in A1 stand,
with a standing rule in ADR 0010. A3 rests on Art. 6(1)(f) with a written
balancing test, and A4 goes into the DPA.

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

### A5. Information about the Provider's own service data

**Open for counsel after launch** ([#180](https://github.com/Quick-Release/bnq-agent-inbox/issues/180)).
How should Art. 13/14 information reach the people affected by the
Provider's own processing in the [controller record](art30-controller-record.md#4-processing-tratamentos)?

- **T01:** callers of the agent API, whose IP can be blocked after failed
  authentication;
- **T04:** people named in an abuse report;
- **T05:** people whose name an organization chose as an address local part,
  kept as a tombstone after termination;
- **T06:** the organization's users and people named in the control audit,
  kept after termination.

**Current position:** the Provider has no privacy notice of its own for the
service, and Art. 14(5)(b) has not been assessed. The [DPA](../handover/dpa.md)'s
S6(f) tells the organization about T05 and T06; the
[organization notice](../handover/organization-notice.md#your-agent-inbox),
read with that DPA, also tells it that address local parts are kept for
good. These disclosures are to the organization; how the information reaches
the people above is unresolved. The
[balancing test](legitimate-interest-assessment.md#data-subjects-rights)
leaves this point open. This question records the gap, without making a new
undertaking to data subjects.

_If changed:_ the Provider's information wording and how it reaches those
people; the balancing test and the controller record.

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

**Decided** by the co-founders on 2026-12-09
([Decide transfers and the log position](https://github.com/Quick-Release/bnq-agent-inbox/issues/114),
from research #108 and #109). We go live as planned; no design change is
forced. Counsel reviews after launch.

**D1. EU storage, processing anywhere.** Every store we choose is created in
Cloudflare's EU jurisdiction. Processing (the SMTP edge, the Worker, logs) can
happen outside the EEA. All wording says **"stored in the EU; may be
processed outside the EEA, including in the USA"**; nothing may imply that
data never leaves the EU.

- **Basis:** the DPA names the EU–US Data Privacy Framework first (Cloudflare,
  Inc.'s certification, Art. 45), with Cloudflare's automatic fallback to the
  SCCs (Module Three; Module Two for the Provider's own data).
- **Our own fallback-and-watch clause:** if the DPF decision is suspended or
  annulled, or Cloudflare's certification lapses, we tell every organization
  without undue delay and at the latest within **10 working days** of our
  becoming aware, saying which basis now applies. The organization may then
  suspend the transfers or terminate without penalty (as in SCC Clause 16),
  with return on request and deletion within 30 days, as for a sub-processor
  objection.
- **Transfer impact assessment (SCC Clause 14):** not written now; written
  only when the SCCs become the actual basis.
- **The watch:** a monthly "DPF check" issue covers what can't be polled: the
  appeal C-703/25 P, the Commission's answer to the EDPB's *Trump v.
  Slaughter* letter of 31 July 2026, the DPF review due around October 2027,
  and Cloudflare, Inc.'s entry on the DPF List (re-certification due
  2027-09-15). Template: `docs/handover/dpf-notice.md`.
- **Not bought:** Regional Services, the Data Localization Suite and the
  Customer Metadata Boundary (Enterprise). None removes the transfer, and
  Regional Services doesn't cover Email Routing.

**D2. Workers Logs stored worldwide.** Accepted and disclosed: 7 days,
stored anywhere in the world, no delete. We don't send logs to an EU store
of our own, and we don't ask Cloudflare about the Customer Metadata Boundary:
it needs Enterprise, and under it Workers Logs are not available outside the
US region.

**For counsel:**

- **D-Q1.** Do the transfer basis and its wording hold?
- **D-Q2** (new, #114). Is our fallback wording enough: notice within 10
  working days if the DPF falls, and the suspend-or-terminate right?
- **D-Q3** (new, #114). If Cloudflare, Inc.'s processing falls under
  Art. 3(2) GDPR (2021/914 recital 7), do the SCCs still fit as the
  fallback?

_If changed:_ possibly an Enterprise plan or a different mail edge, a large
change.

## E. The platform's own logs (the log position)

**Decided** by the co-founders on 2026-12-09 (#114, after
[Log minimisation](https://github.com/Quick-Release/bnq-agent-inbox/issues/86)).
Counsel reviews after launch.

**E1. Invocation logs: the organization's data.** For every mail and every
agent API request, Cloudflare's invocation logs record the **client IP**
and the **envelope sender and recipient**, kept 7 days, stored worldwide, no
delete. Our own log events carry no addresses, IPs, subjects, bodies or
search text, but the platform attaches the envelope addresses to them.

- **Role:** these logs are **the organization's data**. The Provider
  processes them as its processor, under its DPA instruction to run and
  secure the service (Art. 32), as Cloudflare treats "Customer Logs". The
  Provider doesn't control them: no Provider privacy notice and no Art. 21
  objection route. The necessity argument rests on the organization's
  informed choice of processor, so they are disclosed **before** it signs
  (the organization notice). The balancing test for the Provider's own
  service data excludes them and says why.
- **Minimised:** the query string, which holds an agent's search text (`q`)
  and sender filter (`from=`), is **not logged** in Workers Logs on any
  stage, and Traces are pinned off (ADR 0011; built in #130). Head sampling stays at 1: it is
  not a privacy lever.
- **Kept:** the client IP and envelope addresses. Cloudflare offers no way to
  drop them short of turning invocation logs off, which would blind two of
  our alerts.
- **Fallback, only if counsel objects:** move the agent API into a separate
  Worker without invocation logs. It removes the client IP from Workers Logs
  only: zone HTTP analytics and Security Events keep it 31 days, and the
  envelope addresses stay in the `email()` logs. So it is not a change
  before go-live.

**E2. Other platform stores we can't turn off: disclosed.** All are named in
the [facts sheet](processing-facts-sheet.md#the-platforms-own-copies) and
the organization notice:

- **Email Routing analytics** (31 days): per-message events with sender,
  recipient, **subject**, message id and SPF/DKIM/DMARC results. Disclosure
  is enough for subject lines: the notice warns that a subject can hold
  special category data, and the DPIA input pack flags it;
- **zone HTTP analytics** (31 days): the client IP, path, user agent and
  country of sampled agent API requests (the query string likely too);
- **Security Events** (31 days): the IP, path and query of any request a
  security rule acted on or flagged. We don't try to keep it empty;
- **Workers Issues occurrences** (7 days): request details of failed
  invocations;
- **Network Data:** Cloudflare's own use, as a controller under its own
  terms, of the traffic data passing through its network (security and
  network operation).

**For counsel:**

- **E-Q1.** Is the client IP and the envelope addresses, kept 7 days as the
  organization's data under its instruction and disclosed before signing,
  acceptable? (_If not:_ the separate agent-API Worker above.)
- **E-Q2** (new, #114). Is the service a "publicly available electronic communications
  service" under ePrivacy Art. 6 (traffic data)?
- **E-Q3** (new, #114). Is the service within NIS2's scope? We haven't checked; we think
  it is likely outside it, and the
  [balancing test](legitimate-interest-assessment.md#nis2) records that.
- **E-Q4.** Is disclosing the stores in E2 enough?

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
_Decided (#112 F3):_ no coded purge for go-live; the
[offboarding runbook](../runbooks/offboarding.md) returns and deletes within
30 days of termination, with a written confirmation.

**F4. No encryption key of our own.** Cloudflare encrypts at rest; we hold
no application-level key (it would not shorten recovery copies or keep data
out of logs). Is that an adequate Art. 32 measure, stated as such?

## G. Anything else

**G1.** Is anything missing for go-live: a DPIA (Art. 35) for agents reading
third parties' mail, information to senders who never chose this service
(Art. 14 falls on the organization, but should the DPA require it?), or a
registration with the CNPD?
