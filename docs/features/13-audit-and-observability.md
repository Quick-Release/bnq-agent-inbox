# 13 — Audit log and observability

**Status:** grilled (Operations unit, 2026-12-08): decisions in
[ADR 0011](../adr/0011-observability-logs-and-alerts.md) and ADR 0004
(audit readers). Researched in step 10 (2026-12-08,
[audit-and-observability.md](../research/audit-and-observability.md));
[spike 0007](../spikes/0007-observability-on-the-platform.md) planned and
waiting for a go-ahead. The audit split was decided in
[ADR 0002](../adr/0002-storage-split-d1-do-r2.md). Retention, residency and
personal data in logs belong to feature 12 (step 6).

## What it must do

- **Audit:** control-plane changes (provisioning, credentials, grants) in D1;
  inbox activity in the inbox's DO. Every entry records the principal.
  - Built so far: `control_audit` (one row per provisioning call);
    `act_audit` (one row per act, no free text); reads as daily
    `read_counters` plus first and last body access (`message_access`).
  - Nothing reads any of these yet.
- **Operational:** mail received, rejected (counted, generic reason),
  quarantined, parse failures, API errors (Workers Logs, Analytics Engine
  later). Failures before an inbox is reached go to the logs, with a level
  and no message content, tokens or caller text (research note §4).
- **Alerts:** `email()` outcome rate, dead letters, the scheduled-run
  heartbeat, reconciliation findings, ingestion deferrals from R2 or Queue
  failures, and spikes in failed authentications. These use Workers Issues
  plus Monitors (`Cloudflare.Alerting.CustomAlert`), declared in
  `alchemy.run.ts` (research note §3).

## Open questions

Answered by the research (each a decision for the grilling):

- **Does Banquinha show audit or ingestion stats? Through which
  entrypoint?** Through new read methods on the provisioning entrypoint,
  `listInboxActivity` and `getInboxUsage` (and possibly `listControlAudit`),
  not an export or Analytics Engine. Ingestion stats are already in
  `getInboxStatus`; add the storage quota next to usage. Whether Banquinha's
  UI shows them in v1 is still the user's call (note, decisions 1, 2, 6).
- **Is `gq-telemetry` relevant?** No. gq-platform ADR 0016 scopes it to
  WordPress plugin telemetry, and incident alerting is outside it (note,
  decision 7).
- **Alerting channel:** email to a shared address to start, or the house
  Discord webhook through a relay Worker, since Cloudflare has no native
  Discord destination (note, decision 4).

Still open:

- What platform invocation logs record. Is `Authorization` redacted? Are
  search terms in the URL? Spike 0007, question 1; note, decision 5.
- Whether Monitors can query our log fields and the `email()` outcome
  (spike 0007, questions 2, 3 and 5).
- Analytics Engine, and dashboards beyond 7 days (note, decision 3).

## Start from

- [Research note](../research/audit-and-observability.md) and
  [spike 0007](../spikes/0007-observability-on-the-platform.md)
- Workers Logs: https://developers.cloudflare.com/workers/observability/logs/workers-logs/
- Workers Issues: https://developers.cloudflare.com/workers/observability/issues/
- Monitors: https://developers.cloudflare.com/notifications/monitors/
- Workers Analytics Engine: https://developers.cloudflare.com/analytics/analytics-engine/
