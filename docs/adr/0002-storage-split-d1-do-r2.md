# 0002 — Storage: D1 for the control plane, a Durable Object per inbox, R2 for bytes

**Status:** accepted (2026-12-01)

## Context

The first plan put everything parsed in D1. The comparison in
`docs/research/cloudflare-skills-vs-agentic-inbox.md` recommends a split, so
each inbox has a single writer that can coordinate agents (claims, leases)
without contending on one shared database.

## Decision

- **D1 (`control`, EU):** the inbox registry and addresses, credentials (hashes,
  scopes, expiry), audit log, webhooks, quotas. Anything looked up across
  inboxes, including the address lookup in the `email()` handler.
- **One SQLite Durable Object per inbox (`InboxDO`, EU jurisdiction, named by
  inbox id):** messages, threads, labels, message state, claims/leases (with
  alarms), the decision log, per-inbox counters. Accessed by RPC only.
- **R2 (`mail`, EU jurisdiction):** raw MIME and attachment bytes, under an
  `<inboxId>/` prefix so an inbox's data can be purged as a unit.

All three stay in the EU.

## Consequences

- Cross-inbox queries over messages are not possible in one SQL query; any
  such need goes through D1 summaries or fans out to DOs.
- Deleting an inbox touches all three stores, so it runs as a Workflow.
- Full-text search runs in each inbox's DO with SQLite FTS5, which DO SQL
  storage supports.
- Still open: whether the ingest dedupe table lives in D1 or in the DO.
