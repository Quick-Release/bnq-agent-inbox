# 07 — Agent actions and decisions

**Status:** researched (step 8, 2026-12-04):
[agent-actions-and-decisions.md](../research/agent-actions-and-decisions.md).
Checked in [spike 0006](../spikes/0006-agent-api-on-the-platform.md) (done
2026-12-04): the semantics below hold inside one `withTransaction` and fail
without it; a full decision writes 16 rows at ≤ 1 ms CPU; fingerprints need
sorted keys. The Rate Limiting binding lets a `delta` N call overshoot the
limit by N, so act charges stay at `delta` 1. **Claims and leases are deferred**
([#3](https://github.com/Quick-Release/bnq-agent-inbox/issues/3)).

## What it must do (v1)

Agents with the **act** scope record what they decided:

- set message state: new → processed / ignored / needs-human
- add and remove labels
- record a decision (what, why, which principal, when), stored once in the
  inbox's DO (ADR 0002)
- archive or soft-delete a message (no hard delete by agents)

Amended 2026-12-19 (ADR 0018): instead, an agent with the separate `delete`
scope may delete a finished (`processed` or `ignored`) message, as an act;
it is **pending deletion** at once and erased 24 hours later (feature 06).

Every action takes an **idempotency key**, since agents retry tool calls.

## What the research recommends (for the grilling)

- **Three actions:** a message state (`new`, `processed`, `ignored`,
  `needs_human`; any state can follow any other), agent labels, and
  decisions. Archive is dropped (`processed` and `ignored` mean it), and so
  is a `seen` flag (each agent's cursor and the read audit cover it).
  Soft-delete is a decision (below).
- **Labels:** `[a-z0-9._:-]{1,64}`, at most 32 per message, each recording
  the principal that added it. Facts we compute (risky attachment, probable
  duplicate, authentication verdict) stay typed fields, never labels, so
  agents cannot forge or clear them.
- **Decisions:** a required `summary` (≤ 4 KiB) and an optional JSON `data`
  (≤ 16 KiB); principal, key id, time and change number filled in by us;
  append-only (a correction points at the decision it supersedes); may set
  state and labels in the same transaction. Other agents read them as
  agent-written data, not trusted, cleaned on read.
- **Idempotency key** on every action, scoped to (principal, inbox), kept
  24 h; a replay returns the stored result and is not charged; the same key
  with a different request is `422`; only successes are stored; expired keys
  are swept lazily inside action transactions. Over MCP the key is a tool
  argument.
- **Concurrency without claims:** last writer wins; a per-message `version`
  and an optional `expected_version` give `409` on mismatch.
- **Audit:** an `activity` row per action in the inbox DO, with no free
  text; reads aggregated, not logged per request (design is step 10).
- **Act budget:** the Rate Limiting binding first (120 per 60 s), then an
  exact daily counter per (principal, UTC day) in the inbox DO, checked after
  the idempotency lookup; exhausted → `429` with `Retry-After` at UTC
  midnight. `AGENT_ACT_LIMIT` gets its first use here.
- **Releasing quarantine stays never an agent action** (ADR 0006, ADR 0007).

## Decisions for the grilling

Soft-delete in v1; what `needs_human` leads to (a count in
`getInboxStatus` is recommended); the daily act budget and who sets it; read
accounting; retention of activity rows (with step 6); optional or required
`expected_version`; idempotency key format; decision size limits. Details in
the note's "Decisions for the user".
