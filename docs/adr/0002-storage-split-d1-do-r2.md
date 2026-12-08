# 0002 — Storage: D1 for the control plane, a Durable Object per inbox, R2 for bytes

**Status:** accepted (2026-12-02), confirmed by
[spike 0002](../spikes/0002-walking-skeleton.md). Revised 2026-12-01 after
review (EU scope, audit split).

## Context

The first plan put everything parsed in D1. The comparison in
`docs/research/cloudflare-skills-vs-agentic-inbox.md` recommends a split, so
each inbox has a single writer that can coordinate agents without contending
on one shared database, and so per-inbox activity does not fill D1's 10 GB cap.

## Decision

- **D1 (`control`):** the inbox registry and addresses (including tombstones of
  deleted addresses), agent principals and credentials (hashes, grants,
  expiry), the **control-plane audit log** (provisioning and credential
  changes), quotas.
- **One SQLite Durable Object per inbox (`InboxDO`, named by inbox id):**
  messages, threads, labels, message state, claims (when built), the decision
  log and **inbox activity audit** (reads, decisions), per-inbox counters,
  ingest dedupe keys. Accessed by RPC only. Decisions are written once, here,
  not dual-written to D1.
- **R2 (`mail`):** raw MIME and attachment bytes under an `<inboxId>/` prefix,
  so an inbox's data can be purged as a unit.
- **Full-text search** runs in each inbox's DO with SQLite FTS5, which DO SQL
  storage supports ([SQL storage](https://developers.cloudflare.com/durable-objects/api/sql-storage/)).

## EU residency: what it does and does not cover

- D1, R2, Durable Objects **and Queues** are created with the EU jurisdiction.
  Queue jurisdiction can only be set at creation
  ([Queues data location](https://developers.cloudflare.com/queues/configuration/data-location/)).
- This restricts where data is **stored**. Workers that parse mail and serve
  the API can still run outside the EU; restricting processing needs Regional
  Services, an Enterprise add-on
  ([Regional Services](https://developers.cloudflare.com/data-localization/regional-services/)).
- A DO named in the default namespace and the same name under
  `.jurisdiction("eu")` are **different objects**. Every DO access goes through
  one helper that always uses the EU namespace; a missed call would silently
  create an empty non-EU inbox
  ([DO data location](https://developers.cloudflare.com/durable-objects/reference/data-location/)).
  As a second guard, `InboxDO` checks `ctx.id.jurisdiction === "eu"` and
  refuses every call otherwise (spike 0002 showed the id carries it).
- Alchemy creates all of these in the EU (`jurisdiction: "eu"` on D1, R2 and
  Queues; spike 0002 verified each through the API).
- Where an EU inbox DO runs is the platform's choice: spike 0006 saw new
  objects in FRA, MXP, VIE, WAW, PRG, ARN and OTP, never Iberia, and a
  `locationHint` (any region) was accepted but changed nothing. Each agent
  read pays a round trip to that colo (40–65 ms from Madrid).
- D1 and DO keep 30 days of point-in-time recovery, so erased data is fully
  gone only after 30 days. Decided in [ADR 0010](0010-data-protection-retention-and-erasure.md):
  disclosed, with an erasure ledger re-applied after any restore.

## Consequences

- Cross-inbox queries over messages are not possible in one SQL query.
- Deleting an inbox touches all three stores, so it runs as a Workflow.
- Residency of Workers Logs: stored globally, up to 7 days, unless a
  Customer Metadata Boundary (Enterprise) is set; disclosed (ADR 0010).
  Analytics Engine is not used.
- The inbox activity audit is acts in `act_audit` plus reads as daily
  counters and first and last body access, not one row per read (spec #36).
  Workflows can be created in the EU jurisdiction, and Alchemy's `Workflow`
  takes `jurisdiction` (step 5 research, 2026-12-03); spike 0005 confirmed it
  (the API reports `jurisdiction: "eu"` on the Workflow).
