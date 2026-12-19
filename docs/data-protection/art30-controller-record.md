# Art. 30(1) record: the Provider as controller

The **Provider**'s record of the processing it controls itself in running
the agent-inbox service (GDPR Art. 30(1)). Its companion is the
[processor record](art30-processor-record.md), which covers everything done
for organizations.

**Form.** The sections follow the CNPD's controller template
(`templatedocrgpd_resp_v1.xlsx`, v1.0, 2019-01-15), one section per sheet.
The template is optional. Its blue columns are mandatory and its green ones
optional.

**Scope.** Only the processing the agent-inbox service gives rise to. The
company's other processing (Banquinha's own customer accounts, billing,
staff) is recorded outside this repository.

**Generic copy.** This file names no organization or person. The records
these activities produce (contact lists, signed DPAs, the breach log) are
kept privately with the signed DPAs, never in this repository. This record
is shown to the CNPD on request (Art. 30(4)).

**Status.** Decided by the co-founders before launch; counsel reviews after
launch ([go-live map](https://github.com/Quick-Release/bnq-agent-inbox/issues/84)).
Sources: the [processing facts sheet](processing-facts-sheet.md),
[Decide roles, contract promises and what else go-live needs](https://github.com/Quick-Release/bnq-agent-inbox/issues/112),
[Decide retention, erasure and access](https://github.com/Quick-Release/bnq-agent-inbox/issues/113),
[Decide transfers and the log position](https://github.com/Quick-Release/bnq-agent-inbox/issues/114)
and [Decide the breach-notice runbook](https://github.com/Quick-Release/bnq-agent-inbox/issues/119).
The Art. 6(1)(f) basis of T01, T04, T05 and T06 is reasoned in the
[balancing test](legitimate-interest-assessment.md).

**Fields that wait for the DPA.** Fields marked **⟨DPA⟩** depend on
[The Art. 28 DPA the pilot signs](https://github.com/Quick-Release/bnq-agent-inbox/issues/115),
which is still open.

## Change history (histórico de alterações)

| Date | Version | Recorded by | Sections changed |
| --- | --- | --- | --- |
| 2026-12-09 | 1.0 | Co-founders | All |
| 2026-12-10 | 1.1 | Co-founders | Sources (balancing test linked), 4 (T05 and T06 added, as DPA Clause S6(f) decided), 5, 6 |
| 2026-12-10 | 1.2 | Co-founders | 6 (M04 links the breach-notice runbook) |
| 2026-12-16 | 1.3 | Co-founders | 4 (feed items and feed subscriptions excluded as processed for organizations, #203) |
| 2026-12-19 | 1.4 | Co-founders | 4 (agent deletion and its records excluded as processed for organizations, ADR 0018, #217) |

## 1. Controller (responsável)

| Field | Value |
| --- | --- |
| Name | The company trading as GETQUICK, under its registered name (the **Provider**) |
| NIPC, address, e-mail, phone | In the filled copy. Contact e-mail is a GETQUICK address outside `bnq.pt` |
| Data protection officer | **None designated.** Art. 37(1) assessment: the Provider is not a public body; its core activities are not regular and systematic monitoring of data subjects on a large scale, nor large-scale processing of Art. 9 or Art. 10 data. Mail that may hold such data is processed for organizations, as processor, at the sender's choice, and is never monitored or profiled. Revisit when the service reaches large-scale, regular monitoring. No filing with the CNPD is required (only a designated DPO's contacts would be filed, Art. 37(7)). |

## 2. Representative (se representante)

Not applicable. The Provider is established in the EU (Art. 27).

## 3. Joint controllers (se corresponsável)

None.

## 4. Processing (tratamentos)

| # | Purpose | Data (category: data, retention) | Data subjects | Lawful basis |
| --- | --- | --- | --- | --- |
| T01 | **Security of the agent API**: block a client IP after repeated failed authentication | Traffic data: client IP address and a failure count, **60 seconds**, in the Worker isolate's memory only, never written to storage | Callers of the agent API (the organizations' agent operators, or anyone presenting a bad token) | Art. 6(1)(f), service security. [Balancing test, T01](legitimate-interest-assessment.md#t01-the-failed-authentication-ip-block) (decision A3 in [Decide roles, contract promises and what else go-live needs](https://github.com/Quick-Release/bnq-agent-inbox/issues/112)) |
| T02 | **Contract and contact management**: the contact points each organization gives in its DPA's Annex I (DPA contact, breach contact) and the signed DPAs | Identification and contact: name, position, e-mail, phone; the signature. Contacts: while the DPA applies (replaced when the organization changes them). Signed DPAs: **the DPA's term plus 5 years** | The organizations' representatives and contact persons | Art. 6(1)(f): performing the DPA with the organization and reaching it about a breach |
| T03 | **Incident and breach records**: the breach log of every incident assessed, and the second-track notice to the CNPD for a breach of the Provider's own data | What happened, detected and established times, decision and reason, who was notified, when and with what, follow-ups. Personal data only as needed to describe the incident (contact persons notified, an affected IP or account). **The term of the DPA the entry concerns plus 5 years**; an entry about the Provider's own data alone, 5 years after the incident is closed | As the incident concerns: contact persons, data subjects of T01 and T02 | Art. 6(1)(c): Art. 33(5) for the Provider's own data. Art. 6(1)(f) for incidents affecting organizations' data, to show the notices were given |
| T04 | **Abuse handling**: reports of misuse of the service sent to the Provider, and their follow-up | Identification and contact: the reporter's name and contact; the report and anything it contains, **1 year** from the report | People who report misuse, and people the report names | Art. 6(1)(f): stopping misuse of the service. [Balancing test, T04](legitimate-interest-assessment.md#t04-abuse-reports) |
| T05 | **Misdelivery prevention**: the address tombstones of a terminated organization's deleted inboxes, kept as the Provider's own data (DPA Clause S6(f)) | The local part of each deleted inbox's address, **kept for good** (the inbox row that stays with it is under DPA Clause S6(e)) | People whose name an organization chose as a local part | Art. 6(1)(f): an address is never given to anyone else, so mail meant for one organization never reaches another. [Balancing test, T05](legitimate-interest-assessment.md#t05-address-tombstones-after-termination) |
| T06 | **Demonstrating compliance**: the control audit of a terminated organization's instructions, kept as the Provider's own data (DPA Clause S6(f)) | The acting user's id, role and impersonation flag, request ids, method, target and details such as a local part, a principal's name or a feed URL (without its query string), **365 days** from each instruction | The organization's users who gave instructions; people named as a principal or a local part | Art. 6(1)(f): showing that the Provider acted only on documented instructions (DPA Clause 7.6(a)). [Balancing test, T06](legitimate-interest-assessment.md#t06-the-control-audit-after-termination) |

None of the template's other data categories (billing, family, financial,
location, browsing, profiles) and no Art. 9 or Art. 10 data are processed
as controller.

**Excluded, and why.** These are processed for organizations and belong in
the [processor record](art30-processor-record.md):

- **Cloudflare's logs and analytics** (Workers Logs with the client IP and
  envelope addresses, Workers Issues, Email Routing analytics, zone HTTP
  analytics, Security Events). They are the organization's data, processed
  under its instruction to run and secure the service (decision E1 in
  [Decide transfers and the log position](https://github.com/Quick-Release/bnq-agent-inbox/issues/114)).
  The Provider has no privacy notice and no Art. 21 route for them.
- **Feed items and feed subscriptions** (the feed URLs an organization's
  inboxes follow, and the entries fetched from them). They are the
  organization's data, processed on its instruction to follow those feeds
  (P6 in the processor record), kept as its mail is, and stored on the same
  Cloudflare services. Feed hosts receive no personal data from the Provider.
  After termination, the control-audit rows of feed adds and removes (which
  hold the feed URL without its query string) are part of T06.
- **Agent deletion** ([ADR 0018](../adr/0018-agent-deletion-scope.md)):
  messages an organization's agents delete, held until erased 24 hours
  later so that the organization can restore them through `restoreMessages`,
  and the erasure ledger entries that name the deleting agent principal.
  They are processed on the organization's instruction (it grants the
  `delete` scope), as P2 and P4 in the processor record. After termination,
  the control-audit rows of those erasures and of `restoreMessages` calls
  are part of T06.
- **The control audit, address tombstones** and the acting user's id in
  allowlist changes, **while the organization's agreement runs.** After
  termination, the tombstones and the control audit rows still within their
  period are the Provider's own data (DPA Clause S6(f)): T05 and T06 above.

The [balancing test](legitimate-interest-assessment.md#excluded-the-invocation-logs)
states the same exclusion of Cloudflare's logs and why.

## 5. Recipients and international transfers (destinatários e transf intern)

| # | Recipient | Country | Data | Recipient category | Transfer basis | Processing |
| --- | --- | --- | --- | --- | --- | --- |
| C001 | Cloudflare, Inc. | United States, and wherever its network processes the request | Client IP (T01); tombstones and control audit rows in D1 (T05, T06) | Processor outside the EU (Cloudflare DPA v6.4) | DPF (Art. 45), with automatic fallback to the SCCs, Module Two (Art. 46(2)(c)) | T01, T05, T06 |
| C002 | The tools that hold the private store of signed DPAs, contacts, the breach log and abuse reports | ⟨DPA⟩ | T02, T03, T04 | Processor | ⟨DPA⟩ | T02, T03, T04 |
| C003 | CNPD | Portugal | Breach notice content | Supervisory authority | — | T03 |
| C004 | The affected organizations | EU | Breach notice content about their own data | Controllers (the notice's addressees) | — | T03 |

## 6. Security measures (medidas de segurança)

| # | Type | Concrete measures | Retention | Processing |
| --- | --- | --- | --- | --- |
| M01 | Data minimisation | The IP block list lives in isolate memory only, for 60 seconds, and is never logged by our code (ADR 0011) | 60 seconds | T01 |
| M02 | Separation from the public repository | Signed DPAs, contact lists, the breach log and abuse reports are kept privately, never in this public repository; only the runbook and templates are in it | — | T02, T03, T04 |
| M03 | Logical access control | Access to the private store limited to the two co-founders ⟨DPA⟩ | — | T02, T03, T04 |
| M04 | Incident response | The [breach-notice runbook](../runbooks/breach-notice.md): two tracks, the CNPD within 72 hours for the Provider's own data unless unlikely to result in a risk, people affected told if the risk is high (Arts. 33–34) | — | T03 |
| M05 | Shared measures | The service's measures in the processor record's [section 6](art30-processor-record.md#6-security-measures-medidas-de-segurança) apply to T01, T05 and T06, among them access to the Cloudflare account limited to the co-founders (DPA Annex II) | — | T01, T05, T06 |
| M06 | Deletion on schedule | Control audit rows are deleted by the scheduled run 365 days after each instruction | 365 days | T06 |
