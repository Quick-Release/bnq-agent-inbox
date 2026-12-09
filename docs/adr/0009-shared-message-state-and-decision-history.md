# 0009 — Shared message state and append-only decision history

**Status:** accepted (2026-12-08), from the Agent API v1 grilling in spec
[#36](https://github.com/Quick-Release/bnq-agent-inbox/issues/36) and the
[research note](../research/agent-actions-and-decisions.md); built in tickets
#43–#46.

## Context

Several agents can share an inbox. They need to know which mail is handled,
leave a reason the next agent can use, and correct each other without losing
what was said before. Claims and leases are deferred (#3), so concurrency has
to work without locks. Agent-written text reaches other agents' context, so it
is a prompt-injection channel like inbound mail (ADR 0007).

## Decision

- **Three kinds of act, and nothing else in v1:** a message state, agent
  labels, and decisions. Archive, soft-delete and a `seen` flag are dropped:
  `processed` and `ignored` already say "out of the way", and hiding mail
  would let an injected agent bury it.
- **Message state** is one closed enum per delivered message, shared by the
  inbox: `new`, `processed`, `ignored`, `needs_human`, any to any. Every
  delivery and release starts at `new`.
- **Agent labels** are lowercase ASCII names (`[a-z0-9][a-z0-9._:-]{0,63}`),
  at most 32 per message, at most 20 added and 20 removed per request, each
  with who added it. System facts are typed fields, never labels.
- **A decision** is a required `summary` (1–4,096 UTF-8 bytes) and optional
  `data` (a JSON object, at most 16 KiB serialised and 32 levels of objects
  and arrays deep, whose keys at every level stay distinct once cleaned;
  otherwise `400`). The server sets its id
  (UUIDv7), principal and credential key id (from the credential, never the
  request), time and version. It may carry a state and label edits; they
  commit with it as **one act**: one idempotency key, one daily unit, all or
  nothing.
- **Decisions are append-only.** No update or delete endpoint, and an
  `UPDATE` trigger aborts. A correction is a new decision whose optional
  `supersedes` names an earlier decision **on the same message** (otherwise
  `400 invalid_supersedes`). Decisions are deleted only with their message
  (retention) or inbox.
- **History** is `GET …/messages/:messageId/decisions` (MCP
  `list_decisions`), oldest first, paged by version with an opaque cursor
  bound to the inbox and message. It needs `read`; recording needs `act`.
- **Agent-written text is data, not instructions.** Decisions are returned
  with `"source": "agent"` and their provenance, stored raw and cleaned on
  read like body text (controls, bidi and invisible characters removed, lines,
  tabs and joiners kept, NFC), with flags for what changed. `data` keys and
  string values get the same clean-up.
- **Versions and preconditions.** Every effective act takes the next
  inbox-wide change sequence as the message's `version` (0 at delivery). State
  and decision writes accept `expected_version`; a different current version
  is `409 version_mismatch` with the current state and version. Labels commute
  and take none. A redundant state or label write is a no-op: current version,
  no daily unit. **A new decision is never a no-op**: it always advances the
  version and spends one unit, even when its edits change nothing.
- **One transaction per act** in the inbox DO: idempotency lookup, version
  check, the write, the version update, the exact daily budget, the replay
  record and the act audit. Keys are per (principal, inbox) on both HTTP and
  MCP, kept 24 hours; a replay applies nothing new.
- **The act audit holds no free text.** It records who, which key, what
  operation (with the target message only when one matched; otherwise
  null, never the caller's text), the outcome and typed details (decision id, what it superseded,
  state from and to, labels added and removed), never a summary, `data` or a
  token. It outlives the message and is kept 1 year (ADR 0010), or until
  the inbox is purged. Erasing a message clears the label names in its
  audit rows' details. Banquinha sees only the count of `needs_human`
  messages, never decisions.

## Consequences

- An agent catches up on other agents' work with `changed_since` on the
  message list, then reads the history of the messages that changed.
- Last writer wins unless an agent sends `expected_version`; tool
  descriptions tell agents to send it. Claims (#3) can build on it later.
- A decision can quote personal data from the mail, so it is mail data: it
  follows message retention, and a future message-level erasure must delete
  it too. Deleting a message also erases the replay copy of every act
  answer stored under an idempotency key for it (the key's fingerprint and
  expiry stay, so a reused key is still detected) and its search index row.
  The audit row is the permanent trail.
- Every decision costs a daily unit, so a looping agent cannot fill a message
  with free decisions.
