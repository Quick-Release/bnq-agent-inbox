# 12 — Retention, quotas, deletion and data protection

**Status:** not researched; data-protection decision is step 6 of the research
order, **before any real mail is stored**.

## What it must do

- Retention period per inbox; old messages and R2 objects are deleted on
  schedule (Cron Trigger fanning out to inbox DOs, R2 lifecycle as backstop).
- Quotas per inbox (enforced at ingestion, 03) to cap cost and abuse.
- Deleting an inbox purges everything (Workflow; 01).
- Data protection (GDPR): mail holds third parties' personal data.

## Open questions

- Roles: who is controller and who is processor (Banquinha client vs us)?
- Retention defaults, erasure requests, and the 30-day point-in-time recovery
  window in D1 and DO (ADR 0002).
- Data stored in the EU, processed anywhere: acceptable, or is Regional
  Services (Enterprise) needed?
- Residency of Workers Logs, Analytics Engine and Workflows state.

## Start from

- Cron Triggers: https://developers.cloudflare.com/workers/configuration/cron-triggers/
- R2 object lifecycles: https://developers.cloudflare.com/r2/buckets/object-lifecycles/
- DO data location: https://developers.cloudflare.com/durable-objects/reference/data-location/
- Queues data location: https://developers.cloudflare.com/queues/configuration/data-location/
- Regional Services: https://developers.cloudflare.com/data-localization/regional-services/
