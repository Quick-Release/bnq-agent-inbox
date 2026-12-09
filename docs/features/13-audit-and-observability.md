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

## Alerts (ADR 0011, #72)

Declared in `alchemy.run.ts`, the same on every stage, all e-mailed to the
stage's `ALERT_EMAIL` (Sigillo, never committed): Workers Issues on, one
`workers_observability_real_time_issue` notification policy, one Issues
automation after 1 occurrence on the stage's Worker, and the five Monitors of
`alerts.ts` (`MONITORS`), whose thresholds come from `perMinute`. The account
allows 5 Monitors, so dead letters and ingest lag share one
(`ingest-trouble`); the e-mail does not say which of the two fired. The
deploy token needs **Notifications Write** for the policies and Monitors and
**Workers Observability Write** for the automation (`stages.ts`).

`perMinute(count, windowMinutes)` cuts the rate to one significant digit,
never rounding up: the heartbeat is `< perMinute(1, 45)` = `0.02`, so one
run in 45 minutes (`0.0222…`, however many digits Cloudflare reports) does
not fire it.

**Unconfirmed: whether the SLO and anomaly Monitors read per-minute
values.** Spike 0007 proved that a Monitor divides its reading per minute
only for a `threshold` trigger over a `COUNT`. Nobody has checked the `slo`
trigger (`email-slo`) or the `anomaly` trigger (`auth-failures`). Both are
written as if they did, `auth-failures` with its minimum of 50 failures in 15
minutes as `perMinute(50, 15)` = `3`. If the SLO percentage is divided per
minute, `email-slo` fires at once; if the anomaly reads the window's count,
its minimum is 3 failures, not 50. Check both on `skeleton` before trusting
either alert.

**Columns not yet confirmed by SQL API introspection.** The queries follow
spike 0007's recorded findings; these parts were not recorded there and are
to be checked before the `skeleton` deploy:

- `scriptName` on `events.workersInvocations` (recorded only on
  `logs.workersLogs`), and `accountTag` on `events.workersInvocations` and
  `events.queuesMessages`.
- `invocationType` values `'email'` and `'rpc'` on
  `events.workersInvocations`, and `status = 'success'` as the success value
  (the spike saw `exceededResources` as a failure).
- Whether `events.workersInvocations` names the entrypoint. It is not known
  to, so the provisioning Monitor counts every RPC invocation of the Worker
  that did not succeed (spec #60's fallback). Whether Durable Object RPC
  calls land here or only in `events.durableObjectsInvocations` decides if
  that is noisy.
- `actionType = 'WriteMessage'` for a write to the dead-letter queue on
  `events.queuesMessages`, and that `lagTimeMs` is set on the rows of
  consumed messages.
- `if`, `countIf` and `count()` in the SLO query (the Alchemy docs' example
  uses `countIf`), and whether an SLO and an anomaly trigger also read a
  per-minute value (the spike proved it for a threshold `COUNT` only). The
  anomaly's minimum, 50 failures in 15 minutes, is written as
  `perMinute(50, 15)` (`3`) on that assumption. If the SLO reading were
  divided per minute too, it would sit far below 99 and fire at once: check
  this first on `skeleton`.

**Known limit.** The lag Monitor counts messages that waited more than 30
minutes when they are consumed. A consumer that reads nothing at all writes
no lag, and no other Monitor sees it: dead letters come only from a
consumer that ran, and the heartbeat watches the cron. Consumer exceptions
still reach Issues. On `skeleton`, check whether `events.queuesMessages`
(`backlogCount`) or `states.queuesConsumerMetrics` can show a backlog that
stops draining, and add that Monitor if so.

**Proof on `skeleton`** (pending the go-ahead): deploy, check that Issues,
the policy, the automation and the five Monitors exist, then trigger a dead
letter and a heartbeat gap and record that both e-mails arrive.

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
