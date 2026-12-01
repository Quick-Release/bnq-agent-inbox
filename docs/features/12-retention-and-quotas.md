# 12 — Retention, quotas and deletion

**Status:** not researched

## What it must do

- retention period per inbox; old messages and R2 objects are deleted on
  schedule
- quotas per inbox (messages per day, total storage) to cap cost and abuse
- deleting an inbox deletes all its data
- data protection (GDPR): mail contains personal data of third parties

## Open questions

- Cron Triggers for cleanup; R2 lifecycle rules vs explicit deletes.
- Where quotas are enforced (ingestion reject vs soft limit).
- Data location: D1 and R2 jurisdiction options (EU).

## Start from

- Cron Triggers: https://developers.cloudflare.com/workers/configuration/cron-triggers/
- R2 object lifecycles: https://developers.cloudflare.com/r2/buckets/object-lifecycles/
- R2 data location / jurisdictions: https://developers.cloudflare.com/r2/reference/data-location/
- D1 data location: https://developers.cloudflare.com/d1/configuration/data-location/
