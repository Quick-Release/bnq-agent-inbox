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

## Live deletion check (#70)

The proof for #58, run on `skeleton` (`quickcloud.dev`). **It touches
Cloudflare and needs the go-ahead before it runs.** Until it has passed,
nothing here or elsewhere claims that inbox deletion removes Durable Object
data.

**What it does.** `scripts/run-deletion-check.mjs` (procedure in
`scripts/deletion-check.ts`, tested against a fake stack in
`test/deletion-check.test.ts`):

1. mints its own token with `scripts/mint-token.mjs` (3 h, account groups
   in `CHECK_TOKEN_PERMISSIONS`);
2. deploys a throwaway caller Worker, `bnq-agent-inbox-deletion-check`
   (`scripts/deletion-check-caller.ts`), behind a fresh probe key that is
   never stored. It stands in for Banquinha on the provisioning entrypoint
   (ADR 0004) and binds the stage's mail bucket, control database and
   `InboxDO` namespace, to read the evidence
   (`scripts/deletion-check-evidence.ts`, tested on the real bindings in
   `test/deletion-check-evidence.test.ts`);
3. creates a test inbox `deletion-check-<time>-<random>@` (organization
   `deletion-check`), a read-only principal and a one-day credential;
4. **seeds** one dead letter and one reconciliation row for the inbox
   straight into D1, as the dead-letter consumer and the reconciliation
   sweep would write them (empty envelope fields, a key with no object).
   Real mail only dead-letters when the consumer fails three times, which
   needs a fault-injection deploy; the purge removes both by the same
   queries either way;
5. sends two messages through Email Sending and waits until the agent API
   lists them;
6. deletes the inbox and polls `getInbox` until `purgedAt` appears (the
   Workflow first waits 20 minutes for in-flight mail; it gives up at 90);
7. checks `purgedAt`, the purpose (`null`), the R2 prefix (empty), the
   inbox's dead letters and reconciliation rows (none) and the Durable
   Object, which must refuse a read with `inbox_not_provisioned`. That
   refusal shows the provisioning marker is gone, as for an object never
   created; the platform gives no way to list what else a Durable Object
   holds;
8. reads Workers Logs (telemetry query API) from the start of the run and
   records, per event of ours that names the test inbox, which field names
   its lines carry and whether `$workers.event`, `$workers.event.mailFrom`
   (the envelope sender) and `$workers.event.rcptTo` are present; also any
   of our own fields holding an `@`. Names and presence only, never values.
   Finding none of our email lines, or no email invocation log, is a failed
   check, not an answer: the query or the event shape needs fixing first;
9. revokes the credential, deletes the principal (and the inbox, if a step
   failed before the delete), deletes the caller Worker and revokes the
   token, whatever happened.

It prints the findings section below and exits non-zero if a check failed.
The findings hold no token, address, inbox id or log value. Ctrl-C stops
the waits and still runs the cleanup.

**Runbook.**

1. Get the go-ahead.
2. Deploy `skeleton` with the purge fixes (#58, #69): mint a deploy token
   and run the deploy as in
   [14 — Test deploy](14-infrastructure.md#test-deploy-skeleton-stage-quickclouddev),
   from a checkout that holds the current Alchemy state
   ([14 — Alchemy state](14-infrastructure.md#alchemy-state-adr-0012-64)).
   Revoke the deploy token afterwards.
3. Dry run, which reads and changes nothing:
   `node scripts/run-deletion-check.mjs --sigillo-project <BNQ Agent Inbox>`
4. Run it (about 30 minutes):
   `node scripts/run-deletion-check.mjs --sigillo-project <BNQ Agent Inbox> --out /data/valerio/agents/scratch/deletion-check-findings.md --yes`
5. Paste the printed section under **Findings** below. If every check
   passed, tick #70's criteria. Only then may the docs (the facts sheet,
   ADR 0010) say that deletion removes the Durable Object's data. If the
   `$workers.event` answer changes the log position, update ADR 0011 and
   the facts sheet.
6. If the run was killed before it could clean up: delete the caller Worker
   (`DELETE /accounts/<account>/workers/scripts/bnq-agent-inbox-deletion-check`),
   revoke the token by the id it printed, and delete any
   `deletion-check-…` inbox still active with a caller such as
   `spikes/deploy-smoke-caller/` (`SMOKE_ORG=deletion-check`). The test
   credential expires after a day by itself.

The seeded rows go nowhere near the dead-letter queue, so the DLQ Monitor
should stay quiet. The probe reads of the purged Durable Object are coded
refusals, which the Worker's invocation logs may show as errors.

### Findings

_Not run yet. Needs the go-ahead; the evidence goes here._
