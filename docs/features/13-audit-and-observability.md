# 13 — Audit log and observability

**Status:** not researched

## What it must do

With no human UI, logs are the only way to see what happened.

- audit log: every provisioning change, token use, read, and decision, with
  the caller
- operational logs and metrics: mail received, rejected (and why), parse
  failures, API errors
- alerts when ingestion fails

## Open questions

- Audit log in D1 vs Workers Logs / Logpush vs Analytics Engine.
- Does Banquinha need to show audit or ingestion stats? Through which API?
- Is the existing `gq-telemetry` relevant?

## Start from

- Workers Logs: https://developers.cloudflare.com/workers/observability/logs/workers-logs/
- Workers Analytics Engine: https://developers.cloudflare.com/analytics/analytics-engine/
