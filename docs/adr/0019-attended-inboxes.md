# 0019 — Attended inboxes: people read and answer in Banquinha

**Status:** accepted (2026-12-25), decided by the owner in chat for Banquinha's
own public addresses. Changes ADR 0007 (Banquinha sees no delivered mail), ADR
0010 (retention) and ADR 0001 (reserved names). Builds the smallest part of
feature 09 (outbound mail) and feature 15 (staff access).

Banquinha needs public contact addresses where anyone may write, privacy
requests included. The law gives a month to answer those. An agent inbox alone
can't do that: nobody can read it, it can't answer, and it deletes mail on time
whether or not anyone dealt with it.

## Decision

**An operator can make an inbox attended.** Its mail is then read and answered
by people, in a mail screen in Banquinha. Only an inbox on its organization's
own domain can be attended, and only an operator can do it
(`scripts/attend-inbox.mjs`), so no caller can open an ordinary inbox to
people. Every other inbox keeps ADR 0007: Banquinha sees none of its mail.

**Only an operator can stop one.** `pauseInbox` and `deleteInbox` answer
`invalid_state` for an attended inbox, whoever calls: these are public
addresses, and deleting one also loses its name for good. An operator releases
the inbox first (`attend-inbox.mjs --release`).

**Who.** Owners and admins of the inbox's organization, never impersonating.
The acting user of each call is in the control audit, and each answer, closing
and proof keeps the user's id. The seven methods answer `not_found` for an
inbox that is not attended, as for another organization's.

**A message waits until a person answers or closes it.** While it waits,
retention, quarantine expiry, eviction and agent deletion all leave it alone.
Quarantined mail is kept whole on arrival whatever the quarantine budget. Once
handled, the inbox's ordinary periods apply, but never sooner than 30 days
after the handling, so there is time to record a proof or notice a wrong close. An organization's own erasure
still removes a waiting message.

**Mail nobody could verify is shown too,** marked. Hiding it would lose a
privacy request from someone whose mail server is badly set up.

**A person's answer is the only outbound mail.** It goes from the inbox's own
address to the sender of a stored message (its one `Reply-To`, else its
author), never to an address the caller names and never to the inbox's own
domain. It is plain text with the original quoted. It is reserved in the inbox
before it is sent, under the call's request id, so a retry never sends twice,
and the caller says how many answers the person saw, so two people don't both
answer. A send that may have gone out all the same (cut off, or an internal
error at Cloudflare) is shown as unconfirmed, never repeated by itself. The
`STAFF_EMAIL` binding can send only from the stage's `attendedAddresses`.

**No agent credential reaches an attended inbox:** `setGrant` refuses it. The
owner allowed an agent to sort `suporte@` and `pedidos@` and to draft answers;
the inbox has a place for both (`set_aside`, `draft`), and nothing writes them
yet. An agent will never send, close or delete. Connecting one needs its own
decision first (ADR 0010: who runs the model, and which provider). (Amended
2026-12-25: decided in [ADR 0020](0020-assistant-for-attended-inboxes.md). It is
code in this service, not an agent, so this rule about credentials stands.)

**People are told that mail waits, never what it says.** The scheduled run
mails the count and a link, when something new arrived or a week passed. The
addresses are the ones people sign in with, set by the operator.

**Proof of a privacy request** is one small JSON document in a bucket of its
own: message id, dates, request type, result and contact. Type and result come
from closed lists, so no text gets in. The bucket is in the EU, has no public
access, locks each document for 10 years against change and deletion, and then
deletes it. The service writes it and never reads it back to anyone; reading
needs an operator's token.

**Contact names on an organization's own domain.** `suporte` and four others
are reserved because they could impersonate Banquinha on the shared domain. On
an organization's own domain an operator may approve them, naming each twice.
Names a certificate authority or the mail system uses stay refused.

## Considered

- **Sending each message to a staff mailbox and relaying the reply** (built
  first, then removed): it opens sooner, but keeps a second full copy where our
  periods don't apply, and needs a mail host.
- **Turning flagged mail into a ticket in Banquinha's Tickets:** two stores and
  two senders that must agree on what was answered; Tickets refuses
  attachments and never deletes.
- **Giving the mail client a sending token:** Cloudflare can't limit one to an
  address or a domain.

## Consequences

- Known limits: answers carry no attachments; a bounce that comes back after
  Cloudflare accepted an answer isn't shown; mail over the size cap is refused
  with a reason; attended quarantine has no budget, only the arrival rate limit.
- Waiting mail counts toward the inbox's storage quota (1 GiB, 50,000 messages).
  At the quota new mail is deferred, so senders retry for days, and the `email()`
  failure Monitor tells the operator.
- The R2 backstop deletes any mail object 760 days after upload, waiting or
  not. The weekly alert is there so that never happens.
- The proof bucket can't be emptied: destroying a stage fails until its
  documents expire (one day on `skeleton`).
- The contract gains seven methods; its hash is
  `79c96a44a276b3c572b88b203c12690701d8f8beb70bc8b8f03f4a7319ce8709`.
