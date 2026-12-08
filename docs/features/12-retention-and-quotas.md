# 12 — Retention, quotas, deletion and data protection

**Status:** grilled (Operations unit, 2026-12-08): decisions in
[ADR 0010](../adr/0010-data-protection-retention-and-erasure.md); the open
questions below are answered there. Researched in step 6:
[data-protection.md](../research/data-protection.md);
[spike 0008](../spikes/0008-data-protection-checks.md) planned (needs a
go-ahead). Decisions go to the Operations grilling, **before any real mail
is stored**.

## What it must do

- Retention period per inbox; old messages and R2 objects are deleted on
  schedule (Cron Trigger fanning out to inbox DOs, R2 lifecycle as backstop).
- Quotas per inbox (enforced at ingestion, 03) to cap cost and abuse.
- Deleting an inbox purges everything (Workflow; 01).
- Data protection (GDPR): mail holds third parties' personal data.

## Open questions

Answered by the research note, as proposals for the grilling (its
"Decisions for the user" list has the options); not legal advice, and items
marked (lawyer/DPO) there need that confirmation.

- **Roles** ([note §2](../research/data-protection.md#2-roles-q1)): each
  organization is the controller of its inboxes' mail; Quick-Release its
  processor (an Art. 28 DPA in Banquinha's terms); Cloudflare the
  sub-processor (its DPA §2.3–2.4 allows that). Quick-Release is controller
  only of its own service data (logs, IP block list). Decision 1.
- **Retention** ([§3.2](../research/data-protection.md#32-recommended-retention-each-is-a-decision-below)):
  today nothing deletes delivered mail, stubs, the act audit, read counters,
  dead letters or the control audit. Proposed: per-inbox mail retention set
  by the organization (default 90 days, 7 days–2 years), deleted by the
  existing cron through each inbox DO, with one R2 lifecycle rule as a
  backstop; act audit 1 year, read counters 90 days, control audit 1 year,
  dead letters 14 days (the periods spec #36 deferred here). Decisions 2–7,
  13.
- **Erasure and the 30-day recovery window**
  ([§3.3](../research/data-protection.md#33-erasure-art-17-19-and-the-deletion-workflow)):
  erasure removes data from live stores at once and from D1/DO recovery
  copies within 30 days (always on; R2 has no versioning); an erasure ledger
  is re-applied after any restore. No message-level erase or lookup exists;
  proposed provisioning RPCs. Inbox deletion misses `dead_letters` and the
  `purpose` text and confirms nothing to Banquinha. Decisions 8–10.
- **Residency** ([§4](../research/data-protection.md#4-residency-q4)):
  EU storage with processing anywhere is acceptable under Cloudflare's SCCs
  and DPF certification; Regional Services (Enterprise) is not needed and
  does not apply to Email Routing anyway. Decision 11.
- **Workers Logs, Analytics Engine, Workflows:** Workers Logs are stored
  globally unless a Customer Metadata Boundary (Enterprise) is set, kept up
  to 7 days, with no delete; ours carry recipient and sender addresses and
  the invocation logs record request URLs (search text, sender filters).
  Analytics Engine is not used. Workflows run and store in the EU (settings
  outside), state kept 7 days by default, ids only. Decision 12;
  [spike 0008](../spikes/0008-data-protection-checks.md) checks what the
  logs really hold.
- **Still open:** spike 0008; the lawyer/DPO review of roles, transfer
  wording and audit periods; an organization-level offboarding purge.

## Start from

- Cron Triggers: https://developers.cloudflare.com/workers/configuration/cron-triggers/
- R2 object lifecycles: https://developers.cloudflare.com/r2/buckets/object-lifecycles/
- DO data location: https://developers.cloudflare.com/durable-objects/reference/data-location/
- Queues data location: https://developers.cloudflare.com/queues/configuration/data-location/
- Regional Services: https://developers.cloudflare.com/data-localization/regional-services/
