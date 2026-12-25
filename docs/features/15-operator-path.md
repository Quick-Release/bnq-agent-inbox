# 15 — Operator path

**Status:** **deferred (2026-12-01)**, reminder
[#4](https://github.com/Quick-Release/bnq-agent-inbox/issues/4). v1 has no
staff access.

**Partly covered (2026-12-25):** owners and admins read and answer attended
inboxes in Banquinha ([ADR 0019](../adr/0019-attended-inboxes.md)). Operator
access to other inboxes stays deferred.

## What it must do (when built)

"No human access" still leaves operational work: re-driving the dead-letter
queue, abuse reports, erasure requests, releasing quarantined mail. Without an
operator path these happen unaudited in the Cloudflare dashboard. Provide a
narrow, audited way to do them (likely through Banquinha's operations app over
the service binding, with its own entrypoint and scope).

## Open questions

- Which actions are needed first?
- Through Banquinha `apps/operations`, or a separate entrypoint?
- Audit and approval requirements.

## Revisit

Before production mail is stored, or at the first DLQ re-drive or erasure
request.
