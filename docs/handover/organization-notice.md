# What an organization is told before its first agent inbox

The notice an organization receives, with the Art. 28 DPA, before its first
inbox on `bnq.pt` is created. It is generic: it never names the organization,
its senders or its addresses. Decided on the go-live map
([#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84), ticket
[#101](https://github.com/Quick-Release/bnq-agent-inbox/issues/101)), and
brought in line with the decided data-protection positions
([#112](https://github.com/Quick-Release/bnq-agent-inbox/issues/112)–[#114](https://github.com/Quick-Release/bnq-agent-inbox/issues/114),
[#119](https://github.com/Quick-Release/bnq-agent-inbox/issues/119)) in
[#141](https://github.com/Quick-Release/bnq-agent-inbox/issues/141). This
English text is the source; the organization receives it in European
Portuguese ([`organization-notice.pt.md`](organization-notice.pt.md)). The
numbers are the service's as built (see the
[processing facts sheet](../data-protection/processing-facts-sheet.md)) and
change with it. Counsel reviews the positions after launch; if a number
changes, the notice follows. `test/processing-facts-sheet.test.ts` checks
that every period the notice names is in the facts sheet, that the quarantine
budget is the config's, and that the Portuguese copy carries the same numbers
as this one.

The log position rests on the organization's informed choice of processor,
so everything under "Where your data is, and the copies Cloudflare keeps"
must reach the organization **before it signs**.

**Before the first inbox:** the organization has signed the Art. 28 DPA ([`dpa.md`](dpa.md); Portuguese: [`dpa.pt.md`](dpa.pt.md)).
No inbox is created until it has.

---

## Who we are

The agent inbox service is run by GETQUICK, under its registered name given
in the data processing agreement (the DPA) we sign with you, where it is called the **Provider**. "We"
below is GETQUICK. Banquinha is a product of the same company. Cloudflare,
Inc. hosts and runs the service for us, as our sub-processor.

Read this notice with the [DPA](dpa.md) (Art. 28 GDPR). You sign it before your first inbox is created; no inbox is created
until you have.

## Your agent inbox

An agent inbox is an address at `bnq.pt` that only your software agents read.
You create it in Banquinha with a **purpose**, one sentence saying what the
inbox is for. Your agents see that sentence as a description, never as an
instruction, so write what the inbox is for, not what an agent should do, and
leave out people's names.

**Name the address after a role, never a person:** `faturas`, `suporte`, not
someone's name. An address, once used, is kept for good so that it is never
given to another inbox and nobody else's mail can reach it; a person's name
in it would be kept for good too.

You are the controller of the mail in your inboxes: you choose what each inbox
is for, which agents read it and how long mail is kept. We process it for you,
under the DPA, and never for purposes of our own. Tell the people who write to
the address, and the people named in their mail, in your own privacy notice,
that their mail is read by software agents and kept for the period below. We
give you wording to adapt for it, which matches what this notice says about
transfers and Cloudflare's logs:
[privacy notice wording](privacy-notice-template.md).

## Your impact assessment

As controller, you most likely need a data protection impact assessment
(DPIA) before the first mail arrives: the CNPD's list of processing that
requires one, Regulamento n.º 1/2018 (item 9), likely covers it. The DPIA is
yours to do. With the DPA we give you an input pack that describes the
processing for it ([DPIA input pack](dpia-input-pack.md)), and we answer
your questions about it. Do not use an inbox mainly for special categories
of data (health, for example) without a DPIA that covers it.

## Who can reach your agents: the allowlist and quarantine

Anyone on the internet can send mail to the address. Only senders on the
inbox's **allowlist** reach your agents; everything else is kept aside in
**quarantine**.

- **An entry is a whole address or a whole domain.** A domain entry trusts
  everyone who can send from that domain, so use it only for a domain your
  sender controls (a supplier's or a bank's own domain). For anyone on a
  public mail service (Gmail, Outlook, SAPO and the like), allowlist their
  exact address, never the service's domain.
- **The sender's domain must prove the mail is genuine** (DMARC). Mail that
  fails that proof is quarantined even when its sender is on the allowlist,
  and can never be let through.
- **Ask your senders to write to the address directly.** Mail forwarded
  automatically from another mailbox often loses that proof on the way and
  ends in quarantine for good. If you need forwarding, tell us first so we
  test it.
- **Quarantine is visible to you, never to your agents.** Banquinha lists
  quarantined mail with its sender, date and reason, but never its content.
- **Letting quarantined mail through:** add its sender to the allowlist. Every
  quarantined message from that sender that failed only because the sender
  was not yet trusted then reaches your agents, as new mail. There is no way
  to let a single message through.
- **Quarantined content is kept 30 days**, then deleted; a short record of it
  (its headers, subject included, sender, date and reason) remains until the inbox's retention period runs out.
  An inbox's quarantine holds at most 500 messages or 100 MiB; past that, the
  oldest unwanted mail is reduced to that short record first, so it can lose
  its content before its 30 days are up.

## Agent credentials

Each agent that reads an inbox is an **agent principal** you create in
Banquinha. You give it access to an inbox: `read` (list, search and read
mail) and, only if it needs it, `act` (mark messages, add labels, record
decisions). Give each agent only what it uses. No agent can see quarantine
or change the allowlist.

- **Deleting is a third, separate scope**, `delete`, given only together
  with `read` and `act`, for an inbox an agent handles from start to end. An
  agent with it can delete a message only once it is marked processed or
  ignored. The message disappears from your agents at once and is erased 24
  hours later; until then an owner or admin can restore it in Banquinha.
  Without `delete`, no agent can delete mail.

- **A credential is shown once**, when you issue it. Banquinha does not keep
  it and neither do we; store it in your agent's secret store straight away.
  If it is lost, issue a new one.
- **Credentials expire**: after 90 days unless you choose otherwise, at most
  365 days. Before one expires, issue a second (an agent may hold two at a
  time), switch the agent to it, then revoke the old one.
- **Revoke at once** a credential you think has leaked; the next request with
  it is refused. Deleting an agent revokes all its credentials.
- **Labels name categories, never people.** Have your agents label mail with
  what it is (`fatura`, `urgente`), not with who it is about: erasing a
  person's mail removes its own labels, but not a label naming them on other
  messages.
- **What your agent does with the mail is your processing.** If it passes
  mail to another service (an AI model provider, for example), that service
  works for you, not for us, and your own agreements with it apply.

## How long mail is kept

You choose each inbox's **retention period** when you create it: from 7 to
730 days (two years). Mail is deleted when its period runs out, counted from
the day it reached your agents, whatever your agents did with it, including
mail marked as needing a person, unless an agent with `delete` deleted it
earlier. Everything derived from a message (its
attachments, labels and your agents' decisions about it) is deleted with it.

An inbox is a work queue, not an archive: keep invoices and other tax
documents (CIVA art. 52.º) in your own archive. The inbox deletes them when
its period runs out.

**For the first inbox the period is fixed** once the inbox is created: changing
it means deleting the inbox and creating another, at a new address (a deleted
address is never given out again). Choose it before you create the inbox.

Deleting an inbox removes everything it held. Banquinha shows the inbox as
deleting until we confirm it is gone, which is your proof of deletion. We
promise the deletion is finished within 2 days; Cloudflare's recovery copies
expire within 30 days after that.

## Requests from the people whose mail you hold

When someone asks you to erase their mail, or to know what you hold about
them, you handle it in Banquinha. Only owners and admins of your organization
can, and never while support is signed in as them.

- **Find what you hold:** search an inbox by the person's address. You see
  which messages exist (dates, size, whether delivered or quarantined), their
  current labels, which of your agents read each one and when, and how many
  decisions your agents recorded on it; never their content. The decisions
  themselves you list through your own agent (`list_decisions`).
- **Erase:** erase those messages, or everything from that address, in one
  step. When you erase messages, they are removed from the service at once,
  with everything recorded about them; the audit of what your agents did
  keeps only their ids. Cloudflare's recovery copies, which
  we never read, are overwritten within 30 days, and if we ever restore from
  them, the erasure is applied again first. Banquinha tells you which of your
  agents had read each erased message, so you can tell them, or the person,
  as the law asks.
- **The allowlist:** when you erase by sender, that exact address is replaced
  with `<erased>` in the allowlist's past changes, which are kept. The address stays on your current
  allowlist until you remove it, if you want to block the sender.
- **What erasure does not find:** a person mentioned in other messages, in
  your agents' decisions or in labels on other messages. Your agents' search
  can find mentions in mail text.
- **What erasure cannot reach:** some copies can't be erased and expire on
  their own: failed deliveries within 14 days, Cloudflare's request logs
  and its failed-request details within 7 days, and its mail and request
  analytics and security events within 31 days (see below).
- **A copy of the mail itself:** ask our support; we send you the raw
  messages you name within 5 working days, as the DPA promises.

If a person contacts us directly about your mail, we pass the request to you;
you decide.

## Where your data is, and the copies Cloudflare keeps

Read this before you sign: whether these copies are acceptable is part of
your choice of us as processor.

**Where your data is.** The mail and records the service keeps are stored in
the EU; they may be processed outside the EEA, including in the USA. Cloudflare receives
mail and runs the service wherever in its network the mail or request
arrives, and keeps its request logs worldwide. The transfer rests first on
Cloudflare, Inc.'s certification under the EU–US Data Privacy Framework; if
that is unavailable, Cloudflare's data processing agreement applies the EU
Standard Contractual Clauses. If the Framework is suspended or annulled, or
Cloudflare's certification lapses, we tell you within 10 working days which
basis then applies, and you may suspend your inboxes or end the agreement
without penalty.

**Copies Cloudflare keeps that we cannot delete.** They expire on their own,
and erasure does not reach them:

- **Workers Logs:** a record of every request your agents make, with their
  **client IP address**, and of every mail, with its **envelope sender and
  recipient**. Kept 7 days, stored anywhere in the world, with no way to
  delete them early. They are your data: we process them for you, under the
  DPA, to run and secure the service. The search text and sender filter
  your agents send are kept out of them.
- **Email Routing analytics:** the sender, recipient, **subject**, message id
  and authentication results of each mail, for 31 days.
- **The zone's HTTP analytics:** the client IP address, path, software and
  country of a sample of your agents' requests (likely their search text and
  sender filter too), for 31 days.
- **Security Events:** the IP address, path, search text and sender filter of
  any request a Cloudflare security rule acted on or flagged, for 31 days.
- **Workers Issues:** details of requests that failed, for 7 days.

The last four cannot be turned off on our plan. Separately, Cloudflare uses
the traffic data passing through its network (**Network Data**) as a
controller for its own purposes, such as protecting its network, under its
own terms, not ours.

**The subject line.** A subject can itself reveal sensitive data (a health
matter, for example), and it stays in Email Routing analytics for 31 days
whatever you or we do. Ask your senders to keep such details out of
subjects, and cover it in your DPIA.

## What the service does not do yet

- **It only receives.** Agents cannot send mail from the address.
- **No notifications to your systems.** Your agents ask for new mail; we do
  not call them.
- **Attachments are not scanned for malware.** Attachments that can run or
  hide content (programs, macro documents, archives, web pages, SVG images)
  are labelled as risky for your agents, never blocked and never opened by
  us. Your agents should not open them.
- **Messages up to 15 MiB** are accepted; larger ones are refused, and the
  sender is told.

## The first week, and if something goes wrong

We watch the service closely for the first week after your first mail
arrives. If something is wrong, we may hold incoming mail for a while:
senders' mail servers get a temporary refusal (`421`), try again later and
deliver the mail when we resume, so mail arrives late but is not bounced. We
tell you if we do.

If there is a **personal data breach** affecting your data, we tell you
without undue delay and at the latest within 48 hours of becoming aware of
it, at the breach contact you name in the DPA, so that you have time for your
own notice to the CNPD.
