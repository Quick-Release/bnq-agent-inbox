# 0010 — Data protection: roles, retention, erasure and residency

**Status:** accepted as the design basis (Operations unit grilling,
2026-12-08), from [data-protection.md](../research/data-protection.md) (step
6). Points marked **(lawyer/DPO)** were working positions; the co-founders
decided them before go-live (2026-12-09, #112–#114, #119), and a lawyer or
DPO reviews them after launch ([counsel brief](../data-protection/counsel-brief.md)).

## Context

Mail in an agent inbox holds third parties' personal data, and before this
decision nothing deleted delivered mail, quarantine stubs, the audits, read
counters or dead letters. Organizations had no way to answer an access or
erasure request about one sender without deleting the whole inbox. Cloudflare
keeps 30 days of point-in-time recovery for D1 and Durable Objects that
cannot be turned off, and Workers Logs are stored globally with no delete.

## Decision

**Roles (lawyer/DPO).** Each organization is the controller of its inboxes'
mail, its agents' decisions and the access records. The **Provider** is its
processor, and controller only of its own service data (the
failed-authentication IP block list, abuse handling). Cloudflare is the
Provider's sub-processor. Considered: joint controllership (Art. 26; we would
answer data subjects) and the Provider as sole controller (contradicts
organizations choosing purpose, access and duration). (Amended 2026-12-10,
#112, #114.) The Provider is one company, the one trading as GETQUICK, under
its registered name: it signs with organizations, runs the service and holds
the Cloudflare account. "Quick-Release" is only the GitHub organization's
name and no party, and there is no Art. 28(4) chain through Banquinha.
Cloudflare's invocation logs of the service (client IP, envelope addresses)
are the organization's data, processed under its instruction, not the
Provider's operational data.

**Standing rule: no use of mail of our own.** (Amended 2026-12-10, #112 A1.)
The Provider never uses mail content for purposes of its own: no analytics,
no training, no cross-organization signals. It never runs, selects or pays
for an LLM that reads mail; an LLM an agent uses is the organization's
choice, its own processor or a controller in its own right, never our
sub-processor. Breaking either part of this rule needs **a new ADR and a
sub-processor notice to every organization first**, before any mail is used
that way. Considered: leaving it to the DPA alone (a feature could cross the
line without anyone reading the contract).
(Amended 2026-12-25, [ADR 0020](0020-assistant-for-attended-inboxes.md).) One
exception: on the Provider's own public contact addresses, where the Provider
is itself the controller, a Workers AI model may sort mail and draft answers
once an operator switches it on. For every other organization the rule stands as
written.

**Mail retention is the organization's choice, within bounds.** Each inbox has
a retention period (`retentionDays`, optional on `createInbox`, changeable
through `updateInbox`): 90 days by default, 7 days to 2 years, config values,
never unlimited. Delivered mail ages from delivery (a release counts as
delivery), whatever its message state; quarantine stubs age from arrival with
the same period. Lowering the period applies to existing mail at the next run.
An agent inbox is a work queue, not the organization's legal archive; the DPA
says so. Considered: one service-wide period (takes an essential means from
the controller, EDPB 07/2020 §40) and per-organization periods.

**Service-wide periods (lawyer/DPO for the numbers):** act audit 1 year (and
purged with the inbox); read counters 90 days; control audit 1 year;
`sender_policy_changes` kept while the inbox lives, acting-user id replaced
after 1 year; deleted principals and revoked or expired credentials lose name,
description and hash 1 year after deletion or expiry; dead letters 14 days and
deleted with the inbox; orphaned raw mail 14 days; quarantined content 30 days
(ADR 0007); expired idempotency keys and past daily act-budget rows swept by
the retention job.

**Enforcement.** The `*/15` cron's per-inbox call becomes one maintenance call
(quarantine expiry, mail retention in bounded batches, audit, counter and key
pruning, one transaction), for active and paused inboxes; R2 objects go
through the existing cleanup record and alarm. One D1 job prunes the control
plane's tables. One bucket-wide R2 lifecycle rule deletes any object
2 years + 30 days after upload, as a backstop only.

**Erasure means: gone from live storage at once, from recovery copies within
30 days.** Two provisioning methods, owner or admin only, refused while
impersonating, audited: `findMessages` (metadata only, by sender: envelope
sender and `From:` author) and `eraseMessages` (by message ids or sender, at
most 500 per call). Erasure deletes the message with everything that
cascades from it, clears label names in those messages' act-audit details,
and returns the message's readers (`message_access`) for Art. 19 before they
go. Mentions of a person inside other messages cannot be found and are not
promised. (Amended 2026-12-19, ADR 0018: an agent holding the `delete`
scope may delete a finished message by id; it is hidden at once and erased
by this same path 24 hours later, restorable by an owner or admin until then.
As built: the scheduled run's maintenance call erases it, and it stays
restorable through `restoreMessages` until that erasure has actually run;
no data-subject request is involved, so its readers are recorded as a count
in the control audit, never returned.) (Amended 2026-12-09, #122; built in #135.) Erasure by sender also replaces that exact address,
normalised as the allowlist normalises it, with `<erased>` in the **allowlist
history** (`sender_policy_changes`), in the same transaction as its batch, on
every by-sender call even when no message matches, and returns how many
entries it replaced (`allowlistEntriesErased`). A `+tag` address and domain
entries are different entries and stay; so does the address's current
allowlist entry, because blocking a sender is the organization's separate
choice. The rest of the row stays. Erasure by ids never touches the history.

**Erasure ledger.** Every erasure and every inbox purge writes ids only (no
addresses; a by-sender erasure is resolved to ids first) to a D1 ledger kept
60 days. No D1 or Durable Object restore happens without re-applying it, and a
D1 restore exports the ledger first, because the restore would roll it back.
Considered: never using point-in-time recovery (loses recovery from our own
bugs). (Amended 2026-12-09, #122; built in #135.) A new
kind, `allowlist`, holds the replaced entries as `[changeId, position]` pairs,
still never the address; pairs not yet in the ledger wait in the Durable
Object like erased ids. After a Durable Object restore, the reviewed change
that the restore needs anyway carries a method (`redactPolicyEntries`) that
applies the inbox's `allowlist` pairs again; Banquinha gets no method for it.
(Amended 2026-12-19, ADR 0018.) An erased agent deletion writes `message`
entries like an erasure by ids, one per deleting principal, which a new
nullable column `principal_id` names; it stays null for erasures and purges.
The same D1 batch writes one control-audit row (`caller` `scheduled`, method
`eraseAgentDeletions`, no acting user). A failed write is retried by the
next run, as erased ids wait for the ledger today.

**Inbox deletion must prove it finished.** The purge also deletes the inbox's
dead letters and clears its purpose, finishes within 2 days of `deleteInbox`,
writes a ledger entry, and `getInbox` returns `purgedAt` (Banquinha pulls; the
binding calls only one way). A deletion still unpurged 6 hours after
`deleteInbox` is an alert (ADR 0011). Since #58 (the purge's deletion was
discarded on the platform), "inbox deletion removes Durable Object data" is
claimed only after a live check on the test stage passes. It passed on
2026-12-09 (#70; findings in feature 12).

**Residency (lawyer/DPO).** EU storage for every store we choose (ADR 0002),
processing anywhere under Cloudflare's Data Privacy Framework certification,
with its automatic fallback to the SCCs. (Amended 2026-12-10, #114: the
wording is "stored in the EU; may be processed outside the EEA, including in
the USA".) No Regional Services or Customer Metadata Boundary (Enterprise;
Regional Services does not apply to Email Routing). Workers Logs are the one
store not bound to the EU: global, up to 7 days, disclosed. Watch the appeal
C-703/25 P.

**No application-level encryption key in v1.** Cloudflare encrypts at rest; a
key of ours would not shorten recovery copies or keep data out of logs.

**Subject access:** `findMessages` plus an operator runbook for raw copies;
self-service export waits for the operator path (#4). (Amended 2026-12-09, #122;
built in #136.) `findMessages` also returns each message's current labels,
its readers (principal, first and last read) and its number of decisions;
the decisions themselves come from the organization's own agent through
`list_decisions` (`read` scope), so decision text still never reaches
Banquinha, and operator copies stay raw `.eml` only. Considered: decision
text in the operator copy (the copy's token reads only D1 and R2, not
Durable Objects) and full decision metadata in `findMessages` (unbounded per
message).

**Contracts.** The repo keeps a processing facts sheet that the lawyer turns
into the Art. 28 DPA's annexes and the Provider's two Art. 30 records
(processor and controller): data, subjects, sub-processors (changes passed on
within 2 days, 7 days to object), transfer basis, every period above, the
30-day recovery lag, deletion at the end, breach notice to the organization
within 48 hours, and the platform's own copies (logs 7 days, Email Routing
analytics 31 days).

**Sub-processor changes are watched, not remembered.** (Amended 2026-12-10,
#120; built in #138.) A scheduled GitHub Action
(`.github/workflows/subprocessor-watch.yml`, every 6 hours) diffs
Cloudflare's sub-processor feed and both list pages against state kept on the
orphan branch `subprocessor-watch-state`, and opens one issue per change,
assigned to the watch owner, with the EN/PT notice pre-filled
([template](../handover/subprocessor-notice.md)). Every deadline counts from
Cloudflare's notice date (the feed item's `pubDate`): pass on within 2 days,
organizations object within min(7 days of our notice, Cloudflare's notice +
9 days), our objection to Cloudflare by its notice + 10 days (DPA S4).
**Additions and replacements** (a new sub-processor, or a new task or location
for an existing one, on either page) are sent to every organization with no
judgement on whether we use the service; a removal is recorded on an issue and
not sent. A broken fetch (missing state, a challenge page, a short feed or
table, a page redesign) fails the run and never opens an issue. Considered: a
calendar reminder to read the list by hand (misses a change between readings
and leaves the 2-day promise to memory) and the feed alone (it names neither
the task nor the location).

**The watch keeps itself honest.** (Amended 2026-12-10, #139.) After 24
hours without a successful run (counted from GitHub's record of the
workflow's last successful run, or from the workflow's creation before its
first), a failed run opens one "watch is broken" issue, keyed by that last
success so a later outage gets its own issue, and every later failed run
comments on it. The DPF events that can't be polled (C-703/25 P, the
Commission's answer on *Trump v. Slaughter*, the review around October 2027,
Cloudflare, Inc.'s DPF List entry, re-certification due 2027-09-15) get a
"DPF check (<month>)" issue on the first run on or after the 1st of each
month from January 2027, with the 10-working-day rule (DPA S5(c)) and the
EN/PT [DPF variant](../handover/dpf-notice.md). Against GitHub's 60-day
auto-disable of scheduled workflows in a public repository, every run
re-enables the workflow through the API and a quiet state branch gets a
keep-alive commit every 30 days; GitHub doesn't define the activity that
resets its clock, so each DPF check asks the owner to confirm the workflow
is `active`, and a month with no DPF check by the 2nd means it has stopped.
Considered: the last success recorded in `state.json` (a state commit every
run, and a missing state would have none).

## Consequences

- An organization's offboarding (return on request, deletion within 30 days,
  written confirmation) is a runbook, not code (amended 2026-12-10, #112 F3;
  [offboarding](../runbooks/offboarding.md)). This is a deliberate exception
  to CODING_STANDARDS.md "Every promise has an enforcer": the promise is
  enforced by a rehearsed runbook, because it runs once per organization.
- Spike 0008 is superseded: its log questions were answered by spike 0007,
  the wording assumes the worst case for point-in-time recovery, and the rest
  are settings we declare plus one read in the go-live checks.
- Retention deletes `needs_human` mail on time; Banquinha's `needsHuman`
  count drops with it.

## Attended inboxes (2026-12-25)

On an attended inbox (ADR 0019) a message that waits for a person outlives its
periods until someone answers or closes it, and stays at least 30 days after
that. An erasure by sender also covers messages whose answer goes to that
address. Everywhere else retention still
deletes `needs_human` mail on time. Proof of privacy requests is kept for 10
years in a locked bucket of its own, without any mail text; an erasure doesn't
reach it.
