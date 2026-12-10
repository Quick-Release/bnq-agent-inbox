# What an organization is told before its first agent inbox

The notice an organization receives, with the Art. 28 DPA, before its first
inbox on `bnq.pt` is created. It is generic: it never names the organization,
its senders or its addresses. Decided on the go-live map
([#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84), ticket
[#101](https://github.com/Quick-Release/bnq-agent-inbox/issues/101)). This
English text is the source; the organization receives it in European
Portuguese. The numbers are the service's as built (see the
[processing facts sheet](../data-protection/processing-facts-sheet.md)) and
change with it. Counsel's review (#87) may change a number; the notice follows.

**Before the first inbox:** the organization has signed the Art. 28 DPA ([`dpa.md`](dpa.md); Portuguese: [`dpa.pt.md`](dpa.pt.md)).
No inbox is created until it has.

---

## Your agent inbox

An agent inbox is an address at `bnq.pt` that only your software agents read.
You create it in Banquinha with a **purpose**, one sentence saying what the
inbox is for. Your agents see that sentence as a description, never as an
instruction, so write what the inbox is for, not what an agent should do, and
leave out people's names.

You are the controller of the mail in your inboxes: you choose what each inbox
is for, which agents read it and how long mail is kept. We process it for you,
under the DPA. Tell the people who write to the address, in your own privacy
notice, that their mail is read by software agents and kept for the period
below.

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
  (sender, date, reason) remains until the inbox's retention period runs out.
  An inbox's quarantine holds at most 500 messages or 100 MiB; past that, the
  oldest unwanted mail is reduced to that short record first.

## Agent credentials

Each agent that reads an inbox is an **agent principal** you create in
Banquinha. You give it access to an inbox: `read` (list, search and read
mail) and, only if it needs it, `act` (mark messages, add labels, record
decisions). Give each agent only what it uses. No agent can see quarantine,
change the allowlist or delete mail.

- **A credential is shown once**, when you issue it. Banquinha does not keep
  it and neither do we; store it in your agent's secret store straight away.
  If it is lost, issue a new one.
- **Credentials expire**: after 90 days unless you choose otherwise, at most
  365 days. Before one expires, issue a second (an agent may hold two at a
  time), switch the agent to it, then revoke the old one.
- **Revoke at once** a credential you think has leaked; the next request with
  it is refused. Deleting an agent revokes all its credentials.
- **What your agent does with the mail is your processing.** If it passes
  mail to another service (an AI model provider, for example), that service
  works for you, not for us, and your own agreements with it apply.

## How long mail is kept

You choose each inbox's **retention period** when you create it: from 7 to
730 days (two years). Mail is deleted when its period runs out, counted from
the day it reached your agents, whatever your agents did with it, including
mail marked as needing a person. Everything derived from a message (its
attachments, labels and your agents' decisions about it) is deleted with it.

**For the first inbox the period is fixed** once the inbox is created: changing
it means deleting the inbox and creating another, at a new address (a deleted
address is never given out again). Choose it before you create the inbox.

Deleting an inbox removes everything it held. Banquinha shows the inbox as
deleting until we confirm it is gone, which is your proof of deletion. We
promise the deletion is finished within 2 days; our backup copies expire
within 30 days after that.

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
  step. It is gone from the live service at once, and from our backup copies
  within 30 days. Banquinha tells you which of your agents had read each
  erased message, so you can tell them, or the person, as the law asks.
- **What erasure does not reach:** mentions of the person inside other
  messages, or in your agents' decisions about other messages; their address
  on your allowlist (remove it yourself, if you want to block them; an
  erasure by sender replaces it in the allowlist's change history); and the
  service's logs and mail-routing records,
  which hold sender and recipient addresses (the routing records also the
  subject) and expire on their own within 31 days.
- **A copy of the mail itself:** ask our support; we send you the raw
  messages you name.

If a person contacts us directly about your mail, we pass the request to you;
you decide.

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

## The first week

We watch the service closely for the first week after your first mail
arrives. If something is wrong, we may hold incoming mail for a while: senders'
mail servers are told to try again later and deliver it when we resume, so
mail arrives late but is not bounced. We tell you if we do.
If there is a security incident affecting your data we tell you within
48 hours.
