# Balancing test: the Provider's own service data

The **Provider**'s written assessment of legitimate interest (GDPR
Art. 6(1)(f)) for the service data it controls itself in running the
agent-inbox service. The [controller Art. 30 record](art30-controller-record.md)
relies on it for T01, T04, T05 and T06; this file shows the reasoning behind
that column.

**Decided by** the co-founders before launch: Art. 6(1)(f) with a written
balancing test (decision A3 in
[Decide roles, contract promises and what else go-live needs](https://github.com/Quick-Release/bnq-agent-inbox/issues/112));
the invocation logs left out of it (decision E1 in
[Decide transfers and the log position](https://github.com/Quick-Release/bnq-agent-inbox/issues/114));
the tombstones and the control audit kept as the Provider's own data after
termination (Clause S6(f) of the [DPA](../handover/dpa.md)). Written in
[#144](https://github.com/Quick-Release/bnq-agent-inbox/issues/144). Counsel
reviews it after launch
([go-live map](https://github.com/Quick-Release/bnq-agent-inbox/issues/84));
not legal advice.

**Method.** Each processing is taken through the three cumulative conditions
of Art. 6(1)(f), in the order the EDPB's Guidelines 1/2024 on processing
based on Article 6(1)(f) use: (1) a legitimate interest, lawful, clearly
stated and real now; (2) the processing is necessary for it, with no less
intrusive way that works as well; (3) the interest is not overridden by the
data subjects' interests, rights and freedoms, taking into account their
reasonable expectations and the safeguards in place. The facts are the
[processing facts sheet](processing-facts-sheet.md)'s and the code's.
`test/legitimate-interest-assessment.test.ts` checks that each processing
goes through the three steps, and checks the IP block's 60 seconds and the
control audit's 365 days against the code and config that set them.

**Review.** Again when any of these processings changes (data, period,
recipients), when counsel answers, and before the service reaches
large-scale, regular monitoring (the trigger the controller record sets for
the Art. 37(1) assessment).

## Change history

| Date | Version | Recorded by | Change |
| --- | --- | --- | --- |
| 2026-12-10 | 1.0 | Co-founders | First version |
| 2026-12-11 | 1.1 | Co-founders | Data subjects' rights: the open information question links to counsel brief A5 (#180) |

## T01. The failed-authentication IP block

**Processing.** When a call to the agent API (HTTP `/v1` or MCP `/mcp`)
fails authentication, the failure is counted against the caller's client IP
(`CF-Connecting-IP`) on Cloudflare's Rate Limiting binding, over a fixed
60 s window. Once an IP goes over 20 failures in the window, the Worker
instance keeps that IP in a block list in its memory and refuses it with
`429` for 60 seconds, before any database read (ADR 0006,
`src/agent-gate.ts`). Nothing of this is written to storage, and our own log
events about it (`agent_auth_failed`, `agent_auth_blocked`) carry no IP.
Data subjects: whoever calls the agent API, mostly the organizations' agent
operators, or anyone presenting a bad token.

**1. Legitimate interest.** The Provider's own interest in keeping its
service secure: stopping guessing of credentials, and keeping failed
requests from exhausting the database that serves every organization at
once. Recital 49 names ensuring network and information security, including
preventing unauthorised access, as a legitimate interest. The block is
described to organizations among the service's measures (DPA Annex II,
"repeated failed authentication from an IP address is blocked"), but it
protects the service as a whole, not one organization's processing: a
failed caller has, by definition, no organization.

**2. Necessity.** A block must be keyed on something the attacker presents
before it authenticates; the client IP is the only such key. A credential
cannot be the key (the failure is that there is none valid), and a single
shared bucket would let one caller lock out every organization's agents.
The data is the IP and a count, nothing about the request's content, and it
lives no longer than one window. A request without an IP (internal callers
only) is neither counted nor blocked.

**3. Balancing.** The impact is a refusal for 60 seconds, after which the
caller may try again; no decision is taken about a person, and the IP is
not combined with anything, shared, or kept. A legitimate agent operator
reaches the limit only by repeatedly presenting a bad token, and would
expect a service holding mail to refuse that. A caller behind the same
address as an attacker (a shared NAT) may be refused for the same 60
seconds: a minor, short inconvenience. Safeguards: memory only, one window,
the list evicts its oldest entries when full and is never read by anyone.
**Outcome:** the interest is not overridden.

## T04. Abuse reports

**Processing.** Reports of misuse of the service sent to the Provider
(including to `abuse@bnq.pt`, which mail standards expect to reach a human,
ADR 0001), and their follow-up. The reporter's name and contact, the report
and what it contains, kept **1 year** from the report in the Provider's
private store, never in this repository (controller record M02, M03). Data
subjects: people who report misuse, and people the report names.

**1. Legitimate interest.** Stopping misuse of the service (for example an
inbox used to receive phishing replies, or an address that harms someone),
answering the reporter, and showing later that a report was acted on.
Preventing misuse of a network service is a recognised legitimate interest
(recitals 47 and 49).

**2. Necessity.** A report cannot be followed up without the report and a
way to answer its author. Only what the reporter chooses to send is kept;
nothing is collected about the people it names beyond that. A year covers a
report's follow-up and a repeat report about the same inbox; after that the
report no longer helps with either.

**3. Balancing.** A reporter writes to the Provider to have something done
and expects the report to be kept and acted on. A person named in a report
did not choose to be, and a report can be wrong; this weighs against
keeping reports beyond their follow-up, which is why the period is one
year and not open-ended. Reports are kept privately, outside this
repository (M02), and are used for nothing but their follow-up.
**Outcome:** the interest is not overridden.

## T05. Address tombstones after termination

**Processing.** When an organization's agreement ends, the Provider deletes
its inboxes (DPA Clause S6(c)) but keeps the local part of each deleted
inbox's address (`<name>` in `<name>@bnq.pt`) as a **tombstone**, **kept for
good**, so
that the address is never given to anyone else (DPA Clause S6(f), ADR 0001,
ADR 0005). The mail and everything the inbox held are purged; the inbox
row that also stays (ids, status, times, retention period, an empty
purpose) is covered by Clause S6(e), not by this test. Mail to a tombstoned
address is refused with the same generic reason as an unknown address.
Data subjects: a person whose name the local part is, when the organization
chose a person's name.

**1. Legitimate interest.** Preventing misdelivery: if a freed address were
given to another organization, mail meant for the first one (from senders
who still have the old address, replies to old threads, newsletters) would
reach a stranger's agents. This protects the senders and the people named in
that mail more than it protects the Provider.

**2. Necessity.** Refusing reuse needs a record of every address ever used,
and a misdirected sender can turn up years later, so no end date would be
safe. The local part alone is kept. A keyed hash of the local part would
serve the same check and is less intrusive; it is not built for go-live,
and existing tombstones can be hashed in place later (the facts sheet's
counsel question).

**3. Balancing.** Most local parts are role names (`faturas`, `suporte`),
which are not personal data; the organization notice and DPA S6(f) advise
role names over people's names for this reason. Where a local part is a
person's name, what is kept is that name alone, linked to no mail, never
shown to anyone, and used only to refuse a new inbox
with that address. Against that, reuse would expose third parties' mail.
**Outcome:** the interest is not overridden, with the keyed hash as the
measure to adopt if counsel asks for one.

## T06. The control audit after termination

**Processing.** The control audit records each instruction the organization
gave through Banquinha (DPA Clause S1): the acting user's id, role and
impersonation flag, request ids, the method, its target and details such as
an address's local part or an agent principal's name. While the agreement
runs, the Provider keeps it as the organization's processor. After
termination the rows still within their period stop being processed on the
organization's behalf and are kept by the Provider as controller (DPA Clause
S6(f)), each for **365 days** from its instruction, then deleted by the
scheduled run (`retentionLimits.servicePeriodsDays.controlAudit`). Data
subjects: the organization's users who gave instructions, and people whose
names appear as a principal's name or a local part.

**1. Legitimate interest.** Showing that the Provider acted only on the
organization's documented instructions (Art. 28(3)(a), DPA Clause 7.6(a))
and being able to answer a question or claim about a change after the
agreement has ended, when the organization's own records may be gone.

**2. Necessity.** Proof of an instruction needs who gave it, when, and what
it was; ids and the method's target are that minimum. No mail content,
subjects or sender addresses are in these rows. The period is the same as
during the agreement, so termination neither lengthens nor shortens it.
Redacting principal names at offboarding would be less intrusive and is
deferred, not rejected (go-live spec,
[#129](https://github.com/Quick-Release/bnq-agent-inbox/issues/129)).
Lei 58/2019 art. 21.º n.º 3 is not relied on for this period.

**3. Balancing.** The organization's users act in a professional role and
expect a service provider to keep a record of what they asked it to do. The
rows are not used for anything else: not for profiling, marketing, or any
analysis of the users. Access is through the Provider's Cloudflare account,
limited to the co-founders (DPA Annex II, controller record M05), and the
rows end on a fixed date. **Outcome:**
the interest is not overridden.

## Excluded: the invocation logs

Cloudflare's invocation logs of the service (Workers Logs with the client IP
and the envelope sender and recipient, kept 7 days) and the other platform
stores (Workers Issues, Email Routing analytics, zone HTTP analytics,
Security Events) are **not** assessed here. They are the organization's
data: the Provider processes them as its processor, under its DPA
instruction to run and secure the service, the way Cloudflare treats
"Customer Logs" (decision E1 in
[Decide transfers and the log position](https://github.com/Quick-Release/bnq-agent-inbox/issues/114)).
Their lawful basis is the organization's, and they are disclosed to it
before it signs (the organization notice), which is what the necessity of
keeping the client IP and envelope addresses rests on. They belong in the
[processor record](art30-processor-record.md), not in the controller record
or this test. If counsel decides the Provider controls them, they join this
test, and the fallback in ADR 0011 (a separate agent-API Worker) is
reconsidered.

## NIS2

Whether the Provider falls within the scope of the NIS2 Directive
(Directive (EU) 2022/2555) has **not been checked**. We think it is likely
outside it, and it is a question for counsel after launch (counsel brief
E-Q3). If it were in scope, its security and incident-reporting duties
would be a further reason for T01 and T04, and possibly a legal obligation
(Art. 6(1)(c)) for some of it, but this test does not rely on them.

## Data subjects' rights

The processings above rest on Art. 6(1)(f), so a data subject may object
under Art. 21(1); an objection is weighed against these grounds case by
case. Requests go to the Provider's contact in the DPA's Annex I. How
people other than the organizations are told about T01, T05 and T06, and
the people a report names in T04 (Art. 13 and 14; the Provider has no
privacy notice of its own for the service), is open, for counsel after
launch ([counsel brief, A5](counsel-brief.md#a5-information-about-the-providers-own-service-data)).
A reporter in T04 writes to the Provider directly and is answered by it.
