# BNQ Agent Inbox

Email inboxes on the shared domain or an organization's **custom mail domain** that only software agents read. Banquinha
provisions them; anyone on the internet can write to them, so every message is
untrusted until the **sender policy** says otherwise.

## Banquinha and organizations

**Organization**:
A Banquinha tenant: it owns **inboxes** and **agent principals**, and every provisioning call acts for exactly one. Banquinha tells us which organization a call is for; nothing else can.
_Avoid_: Client, customer, tenant, account

**Provider**:
The one company that runs the service and signs with each **organization**: GETQUICK, under its registered name. It processes the **organization**'s mail on its behalf and never for purposes of its own.
_Avoid_: Quick-Release (the code-hosting organization's name, not a party), Banquinha (a product of the same company)

**DPA**:
The Art. 28 contract an **organization** signs with the **Provider** before its first **inbox**: the Commission's standard clauses for controllers and processors, with supplementary clauses and annexes.
_Avoid_: Processing agreement, data annex, terms

**Acting user**:
The Banquinha person behind a provisioning call, with their role in the **organization**; recorded in the audit, and checked for writes.
_Avoid_: Actor, operator

## Inboxes and addresses

**Inbox**:
One agent-facing mailbox with its own **address**, purpose and **sender policy**, owned by one **organization**.
_Avoid_: Mailbox, account

**Address**:
The full `<name>@<domain>` destination that routes mail to one **inbox**; compared lower-cased and without any `+tag`. The same name on another domain is a different address. Once its inbox is deleted it stays a **tombstone**.
_Avoid_: Alias, email

**Custom mail domain**:
A domain controlled by one **organization**, approved for receiving mail at its chosen **addresses**. It belongs to that organization alone, even when intake is disabled. The organization can list it and its **approved recipients**, but only an operator registers, approves or disables.

**Approved recipient**:
A name an operator approved on a **custom mail domain** after the DNS host check; only these names can become **addresses** there. Each one is `available` (never used), `in_use` (an inbox holds it) or `tombstoned`.
_Avoid_: Alias, allowed address

**Attended inbox**:
An **inbox** whose mail people read and answer in Banquinha, set up by an operator. It takes no agent **grants**.
_Avoid_: Support inbox, shared mailbox

**Waiting**:
A message of an **attended inbox** that no person has answered or closed yet. Nothing but an **erasure** deletes it.
_Avoid_: Open, unread, `needs_human` (that is an agent's **message state**)

**Assistant**:
The code that sorts new mail of an **attended inbox** and drafts answers with a language model, once an operator switches it on. It can only set a message aside or add a **draft**.
_Avoid_: Agent (an agent is a principal with a credential), bot

**Set aside**:
A message the **assistant** judged to need no answer. It leaves **waiting**, stays readable in a list of its own, and its ordinary periods apply.
_Avoid_: Closed, archived, spam

**Draft**:
An answer the **assistant** proposes. Only a person sends one, usually after changing it.
_Avoid_: Reply, automatic answer

**Inbox status**:
Where an **inbox** is in its life: `active` (accepts mail), `paused` (refuses new mail; agents still read and act), or `deleted` (gone for good; its **address** is a **tombstone**).

**Tombstone**:
The kept record of a deleted **inbox**'s **address**, so the address is never given to anyone again, not even to the same **organization**.
_Avoid_: Reserved name (that is a name no inbox ever gets)

**Reserved name**:
A name no **address** may take or look like: mail-standard roles, names that prove domain control to certificate authorities, system names, Banquinha brand names, and the names of **hosts**.

**Host**:
A name on the mail domain that has its own DNS record, such as a client site or an admin panel. A name that resolves only through a wildcard record is not a host.
_Avoid_: Subdomain (any name under the domain, claimed or not)

**Envelope recipient**:
The address the sending server delivered to (SMTP `RCPT TO`), as opposed to the `To:` header, which the sender writes freely. Routing uses only the envelope recipient.

**Retention period**:
How long an **inbox** keeps **delivered** mail, counted from delivery, and its **quarantine stubs**, counted from arrival; chosen by the **organization** within the service's bounds. When it runs out the mail is deleted, whatever its **message state**.
_Avoid_: TTL, expiry (that is quarantine's 30 days)

**Purge**:
Removing everything a deleted **inbox** held from live storage, after its deletion; it ends when the inbox's purge time is set, which is Banquinha's confirmation.
_Avoid_: Delete (that is the request; the purge is the work)

**Erasure**:
Removing chosen messages of one **inbox**, by id or by sender, at the **organization**'s request, with everything recorded about them except the audit trail. Erasure by sender also replaces that address in the **allowlist history**, keeping the history's changes, and leaves the **allowlist** itself alone.
_Avoid_: Delete, redaction

**Agent deletion**:
An agent with the `delete` **scope** removing one finished (`processed` or `ignored`) message of its **inbox**. The message leaves every agent view at once and is **pending deletion**; the scheduled run erases it like an **erasure** by id once it has been pending 24 hours.
_Avoid_: Erasure (that is the organization's request), archive

**Pending deletion**:
A message removed by **agent deletion** that is not yet erased: invisible to agents, still **delivered** and counted in the storage quota, and open to a **deletion restore** until it is actually erased, even past 24 hours if the erasure is behind. A mark on the message beside its delivery and **message state**, never a state of its own.
_Avoid_: Trash, soft-deleted

**Deletion restore**:
An owner or admin undoing **agent deletions** through Banquinha (`restoreMessages`): each message still **pending deletion** returns to agents as it was, with its **message state**, **version**, labels, decisions and **delivery sequence**. Ids already erased are skipped, never brought back.
_Avoid_: Restore alone (that is a point-in-time restore from recovery copies), undelete, release

**Erasure ledger**:
The list of what each **erasure**, **purge** and erased **agent deletion** removed, ids only (an agent deletion's with the deleting **agent principal**), kept so that a point-in-time restore from recovery copies removes it again.
_Avoid_: Deletion log

**Purpose**:
The **organization**'s description of what an **inbox** is for; shown to agents as data, never as instructions.

## Sender policy and trust

**Sender policy**:
The per-**inbox** rule that decides whether a message is **delivered** or **quarantined**: an **allowlist** plus the authentication rule. Only Banquinha can change it, never an agent.
_Avoid_: Filter, spam rule

**Policy mode**:
How wide an **inbox**'s **sender policy** is: `allowlist` (the default: only **allowlist**ed authors) or `any_authenticated` (any author whose **authentication verdict** passed). No mode delivers unauthenticated mail.

**Allowlist**:
The senders an **inbox** trusts: whole addresses or whole domains. An entry is only as strong as its domain, because authentication proves the domain, not the person.
_Avoid_: Whitelist, safe senders

**Allowlist history**:
The record of every change to an **inbox**'s **sender policy**: who changed it, when, and the entries added or removed. Kept while the inbox lives; an **erasure** by sender replaces that address in it.
_Avoid_: Policy log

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
A message visible to the **inbox**'s agents: mail that passed the inbox's **sender policy**, or a **feed item** from one of its **feed subscriptions**.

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
A message whose content and originator headers match an earlier one in the same **inbox**, or a **feed item** whose link matches an earlier feed item's, read with `http` as `https` and without `utm_*` parameters or fragment; flagged, never dropped.
_Avoid_: Duplicate (it may be a deliberate resend)

## Feeds

**Feed subscription**:
One feed URL an **inbox** follows, added by its **organization** through Banquinha and never by an agent. It is the feed's only trust: its **feed items** skip the **sender policy**, but their content is still untrusted.
_Avoid_: Subscription (alone), RSS, follow

**Feed item**:
One entry of a subscribed feed (an RSS item, an Atom entry or a JSON Feed item), **delivered** to the **inbox** as a message of its own; only entries that appear after the **feed subscription** was added arrive.
_Avoid_: Post, article, entry

**Feed subscription status**:
Where a **feed subscription** stands: `active` (fetched on schedule), `failing` (recent fetches failed; still retried), `disabled` (failed too long; no longer fetched), `gone` (the publisher removed the feed) or `moved` (the feed moved permanently to another host; paused until Banquinha adds the new URL as a new subscription).

## Limits

**Size cap**:
The largest raw message any **inbox** accepts; bigger mail is refused before the address is even looked up.

**Storage quota**:
How much **delivered** mail one **inbox** may hold; over it, new mail is deferred, so senders retry later. **Quarantined** mail counts against the **quarantine budget** instead.

**Quarantine budget**:
A separate, smaller allowance for **quarantined** mail in one **inbox**, so unwanted senders cannot use up its **storage quota**. When it is full, non-**releasable** mail gives way first (**eviction**); what still does not fit becomes a **quarantine stub**. Stubs do not count against it.

**Eviction**:
Turning an older non-**releasable** **quarantined** message into a **quarantine stub** to make room in the **quarantine budget** for a new one; done only when it actually makes room. Every eviction is also a stub.

**Feed item cap**:
The most new **feed items** one **feed subscription** delivers: 20 per fetch and 100 per UTC day. Items past it are held back in the **inbox**, unseen by agents, and delivered first by a later fetch with room, even if the feed no longer lists them; at most 200 wait per subscription, and older ones beyond that are dropped.

## Agents

**Agent principal**:
A named agent identity owned by one **organization**, holding **grants** and authenticated by its own expiring **credentials**.
_Avoid_: User, API key, bot

**Credential**:
One expiring secret token that authenticates an **agent principal**; shown once when issued, then known to us only by its public key id. A principal has at most two live at a time, so one can replace the other.
_Avoid_: API key, password

**Grant**:
One (**inbox**, **scope**) permission held by an **agent principal**.

**Scope**:
What a **grant** allows: `read` (list, search, read), `act` (change state, labels, decisions) or `delete` (**agent deletion**, only with both others; ADR 0018). No scope reaches **quarantined** mail or the **sender policy**.

**Risky attachment**:
An attachment whose type can run or hide content (executable, macro document, archive, HTML, SVG); labelled, never blocked, never opened by us.

**Message state**:
A **delivered** message's shared disposition for agents: `new`, `processed`, `ignored` or `needs_human`, any to any. Every delivery and **release** starts at `new`. Distinct from **delivered**/**quarantined**. The API calls it `agent_state` (filter `state`, act `set_state`), and the code `AgentState`, so it never reads as the message's delivery state.
_Avoid_: Status, seen, read

**Act**:
One agent request that changes a message (its **message state**, labels or a decision), under an **idempotency key**; needs the `act` **scope**.

**Decision**:
An agent's attributed conclusion about one delivered message: a short summary and optional structured data, with who recorded it. Append-only; a correction is a new decision that supersedes an earlier one on the same message. It may carry a **message state** and label edits, applied with it as one **act** (ADR 0009).
_Avoid_: Note, comment, verdict

**Change sequence**:
The inbox-wide counter an effective **act** advances; a message's **version** is the change sequence of its last effective act, 0 until then. Distinct from the **delivery sequence**.

**Version**:
A message's **change sequence** at its last effective **act**. An act may name the version it read (`expected_version`); a different one is a version mismatch.
_Avoid_: Revision, etag

**Idempotency key**:
The agent's name for one intended **act**, scoped to (principal, inbox) on both HTTP and MCP. Within 24 hours a retry with it replays the stored success; another request under it is refused. The stored success goes with its message (retention); the key still stands for its request until it expires.

**Daily act budget**:
The exact number of applied **acts** an **agent principal** may make per **inbox** per UTC day (2,000 by default). Replays, no-op acts and failures spend none. Distinct from the per-minute act rate limit.

**Message summary**:
The compact, body-free view of a delivered message that list, feed and search return. Its subject and sender come from the first 1,024 characters of each raw header, flagged `truncated` when cut; the full values are in the message read.

**Relevance snapshot**:
The order of a relevance search's best 200 matches, fixed when its first page is read and kept for an hour, so later pages neither repeat nor skip a match when new mail moves the scores. Its cursor expires with it (`bad_cursor`).

## Incidents

**Hold switch**:
A service-wide flag an operator turns on during an incident: every incoming mail is deferred before anything else is checked, so senders retry and nothing is stored or bounced. Mail it defers is **held**; turning the flag off **releases** the hold and lets the next retries in. Flipped in D1, never by a deploy.
_Avoid_: Pause (that is one **inbox**), kill switch, catch-all off

**Security incident**:
An event that may compromise the service's data or systems: an alert, a Cloudflare notice, a leaked **credential**. It is assessed, and becomes a **personal data breach** only once it is established that personal data was affected.
_Avoid_: Breach (until established), outage

**Personal data breach**:
A **security incident** established to have led to the accidental or unlawful destruction, loss or alteration of personal data, or to its unauthorised disclosure or access. When the data is an **organization**'s, the **Provider** notifies that **organization**.
_Avoid_: Security incident (for the established case), data leak

**Breach contact**:
The person an **organization** names in its **DPA** to receive notice of a **personal data breach**.
_Avoid_: Contact person (that is the **DPA**'s general contact), DPO
