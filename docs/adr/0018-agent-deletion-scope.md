# 0018 — Agents may delete messages they finished with, under an opt-in `delete` scope

**Status:** accepted (2026-12-19), decided by the owner in chat after the
newsroom newsletter test. Changes ADR 0006 (scopes) and ADR 0010 (erasure).
Amended the same day with what the build settled (#213–#216; see the last
section).

Some inboxes are owned by agents end to end. The first is an internal
project's `newsroom@` inbox: it receives press releases and vendor
newsletters only, nothing a person must see. Its agent will read each
message, decide whether it is worth a blog post, record that, and then
delete the message whatever it decided. Today an agent can only mark a
message `processed` or `ignored`; removing it takes an **erasure** through
Banquinha's provisioning binding (ADR 0010), which an agent cannot reach and
which took an operator about two minutes (a temporary caller Worker and a
minted token) for two messages.

## Decision

**A third grant scope, `delete`.** A principal holding `delete` on an inbox
may delete that inbox's delivered messages, one id per call, through the
agent API (`DELETE /v1/inboxes/:inboxId/messages/:messageId`) and the MCP
tool `delete_message`. `delete` is granted through `setGrant` like `read`
and `act`, only together with both (`["read", "act", "delete"]`): an agent
that deletes must have read the message and recorded its outcome. Nothing
changes for grants without it, so every other inbox keeps ADR 0006's
guarantees.

**Only a finished message can be deleted.** The message's **message state**
must be `processed` or `ignored`, and the call names the **version** it last
saw (`expected_version`); a `new` or `needs_human` message is refused with
`invalid_state`, a changed one with a version mismatch. One injected email
can therefore not make an agent delete unread mail in one step: every
message must be read and decided first, and a message a person was asked to
look at (`needs_human`) is never deleted by an agent.

**Deletion hides at once and erases after 24 hours.** A deleted message
leaves every agent view on the call (list, feed, search, read, attachments,
counts) and is marked **pending deletion** with who deleted it and when. The
`*/15` maintenance call erases pending messages older than 24 hours through
the same path as ADR 0010's erasure by ids: readers captured, act-audit labels
cleared, R2 content removed by the cleanup alarm, ids written to the
**erasure ledger**. Within the 24 hours an owner or admin can restore it
through a new provisioning method `restoreMessages` (by ids), which returns it
to agents in the state it had, with its original delivery sequence. This is
the protection against a buggy or injected agent; it is not a recycle bin
agents can see.

**Cost and limits.** A deletion is an **act**: it takes an idempotency key,
spends the **daily act budget**, and is recorded in the act audit with the
principal. A replay of a deleted message's key returns the first result; a
second deletion of the same id is a no-op success. Pending messages still
count toward the **storage quota** until erased. Retention keeps running: a
pending message whose retention period ends is erased then.

**Banquinha sees it.** `findMessages` reports pending messages with
`kind: "pending_deletion"`, the deleting principal and the time, so an
organization can see and undo what its agents removed.

## Considered options

- **Delete under `act`:** any agent that can mark messages could destroy
  them; ADR 0006 keeps destructive powers out of ordinary agent scopes.
- **Immediate erasure, no window:** simplest, but a prompt-injected or
  buggy agent would lose mail with no way back. The owner chose the window.
- **Any message state:** one fewer call per message, but an injected email
  could make the agent delete mail nobody read.
- **Operator tooling only (a standing script or caller Worker):** faster for
  people, but the inbox's agent still could not finish its own work.
- **Bulk or by-sender deletion for agents:** one injected instruction would
  reach many messages; by-sender erasure stays Banquinha's (ADR 0010).

## Consequences

- `GRANT_SCOPES` gains `delete`: a provisioning contract change (the
  `contract-change` label). Stored grant scopes gain a third value.
- Inbox schema: a migration adds the pending-deletion marker (applied on
  first use, ADR 0017); every agent read path filters it out.
- `ErasedMessagesV1` and the erasure ledger record agent deletions like
  provisioning erasures, with the deleting principal as the actor.
  (Settled differently while building: see below.)
- Feed items (ADR 0016) are deletable the same way; their seen keys stay, so
  a deleted feed item is not delivered again.
- ADR 0006's scope table and ADR 0010's erasure section point here.

## Settled while building (2026-12-19, #213–#216)

Built on the integration branch `feat/agent-deletion` (PR #218), not yet
deployed. Where this section and the decision above differ, this section
applies.

- **Pending deletion is a marker, not a message state.** Inbox migration
  `5_agent_deletion` adds two columns to `messages`, `pending_deletion_at`
  and `pending_deletion_by` (the deleting principal). The row stays
  `delivered`, so the delivered counters (**storage quota**), the retention
  floor and the search-index triggers are unchanged until erasure; every
  agent read path and every other act filters on the marker. A third
  `state` value was refused: widening that CHECK rebuilds `messages`, and
  dropping it cascades to attachments, labels and decisions. The migration
  also rebuilds `act_audit` to allow the outcome `invalid_state`.
- **Grants.** Control migration `0016_grant_delete_scope.sql` widens the
  stored scope value to `read act delete`. `setGrant` refuses `delete`
  without both `read` and `act` with `invalid_input` ("delete requires read
  and act").
- **Refusals.** A principal without `delete` gets `403 insufficient_scope`,
  the agent API's existing code for a missing scope, not `forbidden`.
  Without `read` the inbox is `404`, as always. A wrong state is
  `409 invalid_state` with the current state and version; a stale version
  is `409 version_mismatch`. `expected_version` is required.
- **Repeats.** On HTTP and MCP alike, an id already pending deletion is a
  no-op success under a new key whatever version it names, and spends no
  budget.
- **MCP.** `delete_message` (`destructiveHint: true`) is listed only to a
  principal holding `delete` on some inbox; the Dot OAuth resource (ADR
  0014) does not offer it.
- **Provisioning contract.** Besides `GRANT_SCOPES`, the act outcomes gain
  `invalid_state` and the inbox activity gains `delete_message` (details
  `{ state }`); `restoreMessages` (access class `write`, 1 to 500 ids,
  returns `{ restored, skipped }`) and the `findMessages` kind
  `pending_deletion` with `pendingDeletion: { principalId, deletedAt }` are
  new. Contract hash
  `b4cf4570dff0bc640910c685f4a2a413e5d67ab2b7119a8e359969523506551a`.
- **The erasure is the scheduled run's.** The per-inbox maintenance call
  erases, after retention, messages pending longer than
  `retentionLimits.pendingDeletionHours` (24), oldest deletion first, at most
  `messagesPerRun` per run, through the erasure-by-ids step it now shares
  with `eraseMessages`. `ErasedMessagesV1` is not involved: no provisioning
  call happens. The scheduled run then writes, in one D1 batch, one
  erasure-ledger `message` entry per deleting principal, with the principal
  in a new nullable column `erasure_ledger.principal_id` (control migration
  `0017`; null for organization erasures and purges), and one control-audit
  row (`caller: "scheduled"`, method `eraseAgentDeletions`, no acting user,
  details `{ erased, readers, principals }`). `actorUserId` stays null,
  because no person acted. A failed write is retried by the next run; at
  most one batch waits unrecorded, and while the ledger stays unwritable
  further due deletions stay pending.
- **Readers are recorded as a count.** As in an organization erasure's
  audit row. Their identities are not kept after the ledger write: there is
  no data-subject request and no caller to return them to for Art. 19.
- **Restorable until erased, not only for 24 hours.** A deletion past 24
  hours that the erasure has not reached yet (a backlog, or the ledger
  unwritable) can still be restored. The **deletion restore** and the
  erasure are transactions of the same inbox object, so they never
  interleave: either the deletion restore wins and the erasure no longer
  selects the message, or the erasure wins and the id is `skipped`. A
  deletion restore clears both columns and
  nothing else; the version stays the deletion's, so the agent can delete
  the message again at that version, and a feed cursor already past it does
  not deliver it again. Each call writes one control-audit row with the
  acting user and `{ requested, restored, skipped, restoredIds }`
  (amended after the #218 review): the ids, so a restore of the inbox object
  from a recovery copy can re-apply restores the copy predates
  (`docs/runbooks/point-in-time-restore.md`), as it re-applies the ledger.
- **Retention first.** A pending message whose retention period ends first
  is deleted by retention; the later erasure is then a no-op with no ledger
  entry.
- **Log events** (ADR 0011): `agent_message_deleted`,
  `agent-deletions.erased`, `agent-deletions.restored` and
  `agent-deletions.record-failed`, ids and counts only.
- **Copies do not reveal a pending message** (amended after the #218 review).
  A probable duplicate's `duplicate_of` (ADR 0005) that names a message
  pending deletion reads as null in every agent view, for copies stored
  before and after the deletion; the stored reference stays, so a deletion
  restore brings it back.
- **A deleted inbox records its held erasures** (amended after the #218
  review). The scheduled run leaves deleted inboxes out, so the deletion
  Workflow writes the agent deletions an inbox still holds unrecorded to
  the ledger before its purge.
- **Ledger time is the run's scheduled time,** so an entry written after a
  recovery point may be dated before it; the point-in-time runbook goes
  back one hour when re-applying the ledger and carries `principal_id`.
- **Known gap.** If the D1 write succeeds and the inbox's confirmation
  fails, the next run writes the same deletions again, so the ledger and the
  control audit hold them twice, the same window a repeated `eraseMessages`
  has.
