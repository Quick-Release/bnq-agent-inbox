# Spike 0008 — Data-protection checks on the platform

**Status:** superseded (Operations unit grilling, 2026-12-08), never run.
Questions 1–2 were answered by spike 0007. The DPA wording assumes the worst
case for questions 7–8 (recovery copies within 30 days), and the erasure
ledger covers restores ([ADR 0010](../adr/0010-data-protection-retention-and-erasure.md)).
Questions 4–6 become declared settings plus one read in the go-live checks;
question 3 becomes a disclosure line. One question moves to the live
deletion check: whether `$workers.event` (with the envelope sender) attaches
to our console lines. Research order step 6 (feature 12).

**Overlap with [spike 0007](0007-observability-on-the-platform.md)** (step
10, run 2026-12-08): it already answered most of questions 1 and 2 below.
Invocation logs redact `Authorization`, ID-like path segments, the feed
cursor and `Idempotency-Key`, but keep the query string (`q` in clear), the
client IP (`cf-connecting-ip`), user agent and location; `email` invocation
logs carry the envelope sender as well as the recipient. A Worker setting,
`redactQueryString`, drops the query string. Rerun only what is still open.

Built on the reading-only note
[data-protection.md](../research/data-protection.md). Its "Open for a spike"
list is the source of the questions below.

## Goal

Settle what the docs leave open, before the data-protection decisions are
grilled with the Operations unit: what Cloudflare actually records about our
traffic (invocation logs, Email Routing analytics), how long the deployed
queues and the deletion Workflow keep data, and whether erased Durable
Object data can be brought back by point-in-time recovery. The answers set
the wording of the DPA ("removed from recovery copies within 30 days") and
the log-minimisation decision.

**No product code changes on `main`.** Probes live in
`spikes/data-protection/` and are thrown away.

## Questions to answer

**On the running test stack (`skeleton` on `quickcloud.dev`), reading only**

1. **Invocation logs for an agent request.** Send one `GET
   /v1/inboxes/:id/messages?from=…` and one `GET …/search?q=…` with the
   smoke credential flow (spike 0006 scripts, a fresh short-lived test
   credential). Query Workers Logs for the two invocations: is the full URL
   with query string stored? Which request headers are stored? Is
   `Authorization` stored, redacted or dropped? Is `CF-Connecting-IP` or
   another client IP field present?
2. **Invocation logs for `email()`.** Send one test message
   (`scripts/send-test-mail.mjs`) and one to an unknown address. What does
   the `email` invocation log record (envelope from, to, subject, size)?
   Confirm our own `email.*` events carry `to` as the code says.
3. **Email Routing analytics.** For the same two messages, read the
   `emailRoutingAdaptive` events over the GraphQL Analytics API: which of
   `from`, `to`, `subject`, `messageId` are populated, and is the unknown
   recipient recorded verbatim?
4. **Queue retention as deployed.** Read the `ingest` queue and its DLQ
   settings through the API: `message_retention_period`, jurisdiction.
5. **Deletion Workflow retention.** Read the Workflow's settings: retention
   of instance state and logs (default 7 days on Workers Paid), and whether
   instance params and step outputs are visible through the API.
6. **D1 Time Travel.** `wrangler d1 time-travel info` on the test control
   database: the oldest bookmark (confirms the 30-day window). Read only; no
   restore.

**On a throwaway probe (`workers.dev`, its own stage)**

7. **PITR after `deleteAll()`.** A probe Worker with one EU SQLite DO:
   write rows, take `getCurrentBookmark()`, call `deleteAll()`, then
   `onNextSessionRestoreBookmark(bookmark)` and `ctx.abort()`. After the
   restart, are the rows back? If yes, erased inbox data is recoverable for
   30 days and the DPA must say so; if no, the purge is final at once.
8. **PITR after a row delete.** Same probe: delete one row, restore a
   bookmark from before the delete, confirm the row returns (expected per
   the docs); then check `getBookmarkForTime` for a time 31 days ago is
   refused (window edge, if the API reports it).

## What it changes

| Where | Change | Undo |
| --- | --- | --- |
| Test stack `skeleton` | Two agent requests, two test messages to `quickcloud.dev` addresses, one test credential minted through the provisioning binding (spike 0006 caller pattern) | Credential revoked; test messages deleted with a test inbox, or left as test data (state which) |
| Workers | Probe Worker `bnq-agent-inbox-spike-data-protection` on `workers.dev` with one EU SQLite DO class | `alchemy destroy`, checked through the API |
| Reads | Workers Logs queries, GraphQL Analytics, queue, Workflow and D1 settings | Nothing to undo |

Nothing on `bnq.pt`; no DNS or Email Routing changes on `quickcloud.dev`.
Logs and analytics read back contain only test addresses; none are copied
into this repository (record field names and presence, not values).

## Credentials

A token minted with `scripts/mint-token.mjs`, 24 h expiry, stored in Sigillo
`dev` and revoked at the end, following
[cloudflare-credentials.md](../agents/cloudflare-credentials.md). Account
permissions: Workers Observability Read, Account Analytics Read, Queues
Read, Workers Scripts Write (probe and Workflow settings), D1 Read. Zone:
Analytics Read on `quickcloud.dev` only if the Email Routing dataset needs
it. No DNS or Email Routing write.

## Done when

- Every question has an answer with evidence in a **Findings** section here.
- The note's "Open for a spike" items are marked answered.
- The note's decisions 10 (PITR) and 12 (Workers Logs) are updated with
  what was seen.
- The probe Worker is destroyed, the test credential and the minted token
  are revoked.

## Needs from you

- **Go-ahead** for both parts (the test-stack reads and the `workers.dev`
  probe).
- Whether the test messages may stay in the test inbox afterwards.
