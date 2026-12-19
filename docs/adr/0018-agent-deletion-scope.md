# 0018 — Agents may delete messages they finished with, under an opt-in `delete` scope

**Status:** accepted (2026-12-19), decided by the owner in chat after the
newsroom newsletter test. Changes ADR 0006 (scopes) and ADR 0010 (erasure).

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
- Feed items (ADR 0016) are deletable the same way; their seen keys stay, so
  a deleted feed item is not delivered again.
- ADR 0006's scope table and ADR 0010's erasure section point here.
