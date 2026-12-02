# BNQ Agent Inbox

Email inboxes at `<name>@bnq.pt` that only software agents read. Banquinha
provisions them; anyone on the internet can write to them, so every message is
untrusted until the **sender policy** says otherwise.

## Inboxes and addresses

**Inbox**:
One agent-facing mailbox with its own **address**, purpose and **sender policy**, owned by a Banquinha client.
_Avoid_: Mailbox, account

**Address**:
The `<name>@bnq.pt` local part that routes mail to one **inbox**; compared lower-cased and without any `+tag`. Once deleted it stays a tombstone and is never given to anyone else.
_Avoid_: Alias, email

**Envelope recipient**:
The address the sending server delivered to (SMTP `RCPT TO`), as opposed to the `To:` header, which the sender writes freely. Routing uses only the envelope recipient.

**Purpose**:
The Banquinha customer's description of what an **inbox** is for; shown to agents as data, never as instructions.

## Sender policy and trust

**Sender policy**:
The per-**inbox** rule that decides whether a message is **delivered** or **quarantined**: an **allowlist** plus the authentication rule. Only Banquinha can change it, never an agent.
_Avoid_: Filter, spam rule

**Policy mode**:
How wide an **inbox**'s **sender policy** is: `allowlist` (the default: only **allowlist**ed authors) or `any_authenticated` (any author whose **authentication verdict** passed). No mode delivers unauthenticated mail.

**Allowlist**:
The senders an **inbox** trusts: whole addresses or whole domains. An entry is only as strong as its domain, because authentication proves the domain, not the person.
_Avoid_: Whitelist, safe senders

**Author domain**:
The domain of the single mailbox in the message's `From:` header: the identity the **sender policy** authenticates and matches.
_Avoid_: Sender domain (ambiguous with the envelope sender)

**Authentication verdict**:
What the message proved about its **author domain**: `dmarc_pass` (Cloudflare's DMARC passed), `aligned_no_dmarc` (the domain publishes no DMARC, but a passing DKIM or SPF identity equals it exactly), or a failure. Fixed at arrival; **release** never changes it.
_Avoid_: Spam score, trust level

**Untrusted field**:
Any value an outside sender controls (body, subject, display name, attachment filename, `+tag`), always handed to agents as data and marked as such.

**Text source**:
Where a message's readable text came from: a `text/plain` part, text derived from HTML (which can hide content a human would not see), or none.

## Delivery states

**Delivered**:
A message that passed its **inbox**'s **sender policy** and is visible to the inbox's agents.

**Quarantined**:
A stored message that failed the **sender policy**; agents never see it or its metadata. Each one carries a **quarantine reason**.
_Avoid_: Spam, junk, rejected (rejection is an SMTP refusal; quarantine is acceptance)

**Quarantine reason**:
The first check a **quarantined** message failed, such as `not_allowlisted` or `dmarc_not_pass`.

**Releasable**:
A **quarantined** message, not a **quarantine stub**, whose only failure was `not_allowlisted`: it authenticated, but its author was not trusted yet. No other quarantine reason, and no stub, is ever releasable.

**Release**:
Moving a **releasable** message to **delivered** because Banquinha widened the **sender policy** (added its author to the **allowlist**, or switched the **policy mode**). It happens only as a side effect of a policy change, never per message and never by an agent; to agents a released message is new mail.
_Avoid_: Approve, un-quarantine

**Quarantine stub**:
A **quarantined** message whose content has been deleted, because it expired or did not fit the **quarantine budget**; only its metadata, **authentication verdict** and **quarantine reason** remain.
_Avoid_: Tombstone (that is a deleted **address**)

**Unparsed**:
A stored message too malformed or too large in structure to parse; it still goes through the **sender policy** and, if delivered, shows agents its metadata and authentication but no body or attachments.

**Delivery sequence**:
The order in which mail became **delivered** in one **inbox**, counting **release** as delivery; agents follow new mail by it, never by arrival time.
_Avoid_: Arrival order, received order

**Probable duplicate**:
A message whose content and originator headers match an earlier one in the same **inbox**; flagged, never dropped.
_Avoid_: Duplicate (it may be a deliberate resend)

## Limits

**Size cap**:
The largest raw message any **inbox** accepts; bigger mail is refused before the address is even looked up.

**Storage quota**:
How much **delivered** mail one **inbox** may hold; over it, new mail is deferred, so senders retry later. **Quarantined** mail counts against the **quarantine budget** instead.

**Quarantine budget**:
A separate, smaller allowance for **quarantined** mail in one **inbox**, so unwanted senders cannot use up its **storage quota**. When it is full, non-**releasable** mail gives way first (**eviction**); what still does not fit becomes a **quarantine stub**. Stubs do not count against it.

**Eviction**:
Turning an older non-**releasable** **quarantined** message into a **quarantine stub** to make room in the **quarantine budget** for a new one; done only when it actually makes room. Every eviction is also a stub.

## Agents

**Agent principal**:
A named agent identity owned by a Banquinha client, holding **grants** and authenticated by its own expiring credentials.
_Avoid_: User, API key, bot

**Grant**:
One (**inbox**, **scope**) permission held by an **agent principal**.

**Scope**:
What a **grant** allows: `read` (list, search, read) or `act` (change state, labels, decisions). No scope reaches **quarantined** mail or the **sender policy**.

**Risky attachment**:
An attachment whose type can run or hide content (executable, macro document, archive, HTML, SVG); labelled, never blocked, never opened by us.
