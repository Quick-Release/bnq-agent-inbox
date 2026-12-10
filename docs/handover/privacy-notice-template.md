# Privacy notice wording for an agent inbox (Art. 13 and 14 GDPR)

Template wording an organization adapts for its own privacy notice, to tell
the people who write to its agent inbox, and the people named in that mail,
that software agents read their mail. It is the template the
[DPA](dpa.md) promises in Clause S3, decided on the go-live map
([#112](https://github.com/Quick-Release/bnq-agent-inbox/issues/112) G,
[#114](https://github.com/Quick-Release/bnq-agent-inbox/issues/114)) and
written in [#142](https://github.com/Quick-Release/bnq-agent-inbox/issues/142).
The organization receives it with the
[organization notice](organization-notice.md) and the DPA.

This English text is the source; the organization receives it in European
Portuguese as well ([`privacy-notice-template.pt.md`](privacy-notice-template.pt.md)).
What it says about transfers and Cloudflare's logs is what the organization
notice says, and its periods are the
[processing facts sheet](../data-protection/processing-facts-sheet.md)'s;
`test/privacy-notice-template.test.ts` checks both, and that the two
languages carry the same numbers and placeholders. Not legal advice: the
organization is the controller, and its notice is its own. Counsel reviews
this wording after launch.

**How to use it.** Text in square brackets is for the organization: fill it
in with its own details, or delete it where it says so. Everything else can
be used as it stands. The wording covers one inbox; for several, list each
address with its purpose and retention period.

---

## Mail sent to [inbox address]@bnq.pt

**Who is responsible.** [Organization's registered name], [address],
[registration number], is the controller of the mail sent to [inbox
address]@bnq.pt. Contact us about your data at [privacy contact]. [If you have
a data protection officer: Our data protection officer is [name or role], at
[contact]. Otherwise delete this sentence.]

**Software agents read this mail.** Mail sent to this address is read by our
software agents, not by a person, to [what the inbox is for, in the same words
as its purpose]. The agents [what they do with the mail: for example, sort
invoices, record them in our accounts and flag those a person must check]. [If
an agent's decision alone, without a person, has legal or similarly
significant effects on you: say so here, with the logic involved, its
significance and consequences for you, and how to ask for a person to review
it (Art. 22 GDPR). Otherwise say: No decision about you is made by an agent
alone.]

**What we process.** Your email address and name as you send them; the
message, its subject and its attachments; its headers and dates; and the
results of the checks that your mail server sent it genuinely, with that
server's IP address. If you are named in a message someone else sent us, we
process what that message says about you; it comes from the person who wrote
it. [How you tell the people named in mail: for example, by publishing this
notice where they can find it, if telling each one would take disproportionate
effort (Art. 14(5)(b) GDPR).]

**Why, and on what basis.** We process this mail to [purpose], on the basis of
[lawful basis: for example, Art. 6(1)(b) GDPR, to perform our contract with
you; or Art. 6(1)(f) GDPR, our legitimate interest in [interest]]. [Whether
you must give us this data, and what happens if you don't (Art. 13(2)(e)
GDPR).]

**Who receives it.** Our inbox is run for us by GETQUICK, our processor, and
hosted by Cloudflare, Inc., its sub-processor. GETQUICK never uses your mail
for purposes of its own. [The services our agents pass mail to, for example
the provider of the AI model they use: name each one, or its category, and
where it is.] [Other recipients, or delete.]

**Where it is, and Cloudflare's logs.** The mail and records the service keeps
are stored in the EU; they may be processed outside the EEA, including in the
USA. The transfer rests on Cloudflare, Inc.'s certification under the EU–US
Data Privacy Framework or, if that is unavailable, on the EU Standard
Contractual Clauses; ask us at [privacy contact] for a copy of the safeguards.
Cloudflare also keeps logs of each mail: its sender and recipient for 7 days,
stored anywhere in the world, and its sender, recipient and subject for 31
days in its mail analytics. It keeps records of our agents' requests, which
can include the text they search for, for 31 days. These copies cannot be
deleted early and expire on their own. Cloudflare also uses the traffic data
passing through its network, as a controller under its own terms, for purposes
such as protecting its network. Please keep sensitive details, such as a
health matter, out of the subject line.

**How long we keep it.** We keep your mail for [retention period, from 7 to
730 days] after it reaches our agents, and then delete it, with everything our
agents recorded about it. Mail from a sender we have not approved is set aside
without reaching our agents: its content is deleted after 30 days at the
latest, and a short record of it (its headers, subject included, sender, date
and why it was set aside) is kept for [retention period]. Mail whose delivery
to our inbox failed is kept at most 14 days, to repair the failure. Copies
kept for recovery expire within 30 days after mail is deleted from our inbox.

**Your rights.** You may ask us for access to your data, and to correct or
erase it, or restrict its use. [Keep the rights that apply to the basis above:
object to processing based on our legitimate interest; receive your data in a
portable form, for processing based on a contract or consent; withdraw consent
at any time.] Write to [privacy contact]. Erasing your mail removes it from
our inbox at once; the copies Cloudflare keeps in its logs cannot be erased
and expire on their own, as above. You may also complain to the Comissão
Nacional de Proteção de Dados (CNPD), www.cnpd.pt.
