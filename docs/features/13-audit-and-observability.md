# 13 — Audit log and observability

**Status:** audit split decided in [ADR 0002](../adr/0002-storage-split-d1-do-r2.md);
details not researched.

## What it must do

- **Audit:** control-plane changes (provisioning, credentials, grants) in D1;
  inbox activity (reads, decisions) in the inbox's DO. Every entry records the
  principal.
- **Operational:** mail received, rejected (counted, generic reason),
  quarantined, parse failures, API errors (Workers Logs with traces, Analytics
  Engine).
- **Alerts:** dead-letter queue depth, ingestion failures, reconciliation sweep
  findings (ADR 0005).

## Open questions

- Does Banquinha show audit or ingestion stats? Through which entrypoint?
- Is `gq-telemetry` relevant?
- Alerting channel.

## Start from

- Workers Logs: https://developers.cloudflare.com/workers/observability/logs/workers-logs/
- Workers Analytics Engine: https://developers.cloudflare.com/analytics/analytics-engine/
