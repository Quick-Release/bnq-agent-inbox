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

Declared in `alchemy.run.ts`, all e-mailed to the stage's `ALERT_EMAIL`
(Sigillo, never committed): on every stage, Workers Issues on, one
`workers_observability_real_time_issue` notification policy and one Issues
automation after 1 occurrence on the stage's Worker; on a stage whose
`monitors` flag is on (`stages.ts`), the Monitors of `alerts.ts`
(`stageMonitors`), whose thresholds come from `perMinute`. The account
allows 5 Monitors, so dead letters (mail and feed fetches) and ingest lag
share one (`ingest-trouble`); the e-mail does not say which fired. The
deploy token needs **Notifications Write** for the policies and Monitors and
**Workers Observability Write** for the automation (`stages.ts`).

**One Monitor, `health` (2026-12-16, #205).** The account's five Monitors
are shared by every project in it, so this one moves to a single Monitor:
`health`, a threshold `> 0` over 45 minutes whose query sums every
condition (ADR 0011). It was introduced in two steps: first `health`
beside `email-failures`, `ingest-trouble`, `heartbeat` and
`provisioning-failures` (`auth-failures` deleted to make room), with the
auth threshold at 1 (`HEALTH_AUTH_FAILURE_LIMIT`) so one request with a
made-up credential could prove it end to end (deployed to production
2026-12-19; the proof is #207 step 4); then a second PR removed the four and set the threshold to 50. The sections
below on the old Monitors stay as the record of what each condition counts
and how it was proven; `health` counts the same rows.

- **A value type Monitors accept.** The summed failure term is
  `SUM(if(…, 1, 0))`, not `countIf`: `countIf(…) + if(…)` is a
  `Decimal128`, which Cloudflare refuses when it creates the Monitor
  (`unsupported projection type for validate endpoint`), though the SQL API
  runs the query and `alerts-check.mjs validate` passes it. That refusal
  failed the first production deploy of `health` (2026-12-16, #207). Only
  creating a policy proves a new query's type: a disabled throwaway policy,
  deleted at once, is enough.
- **Why plain columns.** The SQL API refuses `attributes[...]` inside
  `countIf`, `sumIf` and `SUM`, and refuses `UNION` and scalar subqueries
  (2026-12-16). So the conditions are joined with `OR` in `WHERE`, and
  `countIf` tells them apart by the invocation that logged them:
  `scheduled.completed` is `cf-worker`/`scheduled`, `agent_auth_failed` is
  `cf-worker`/`fetch`, and every failure comes from an `email`, `queue` or
  `jsrpc` invocation. A new condition must keep that split, or get its own
  term.
- **Windows.** The heartbeat needs 45 minutes; the other conditions are cut
  back to their own 15 with `timestamp > NOW() - INTERVAL '15' MINUTE`
  inside `countIf`, so they fire and resolve as before.
- **Proof by replay (2026-12-16).** With `NOW()` replaced by a fixed time,
  the query read 1 for the real provisioning failure of 2026-12-11 15:49Z
  (checked at 15:55) and 0 twenty minutes later, 1 before the first cron run,
  and 1 for two auth failures with the threshold at 2. Every 10 minutes from
  2026-12-11 15:00Z to 2026-12-16 10:50Z it fired only at those times, which
  matches Cloudflare's alert history for the five Monitors.
- **Triage.** The alert e-mail holds the value, not the cause. Run this with
  `scripts/alerts-check.mjs sql`, scoped like the Monitor, over the last
  45 minutes:

  ```sql
  SELECT COUNT(*) AS n, logType, invocationType, level FROM logs.workersLogs
  WHERE accountTag = '{acct}' AND scriptName = 'bnq-agent-inbox-production'
    AND timestamp > NOW() - INTERVAL '45' MINUTE
    AND ((logType = 'cf-worker-event' AND invocationType = 'email' AND level = 'error')
      OR attributes['event'] = 'dlq.recorded'
      OR (attributes['event'] = 'consume.stored' AND attributes['lagMs'] > 1800000)
      OR (logType = 'cf-worker-event' AND attributes['$workers.entrypoint'] = 'ProvisioningEntrypoint'
        AND attributes['$workers.outcome'] != 'ok')
      OR attributes['event'] = 'agent_auth_failed' OR attributes['event'] = 'scheduled.completed')
  GROUP BY logType, invocationType, level
  ```

  No `cf-worker`/`scheduled` row means the heartbeat; `cf-worker`/`fetch`
  rows are failed authentications; any other row is a failure.

**Production has the Monitors (#82, #131).** Every stage deploys to the same
Cloudflare account, and the limit (`ACCOUNT_MONITOR_LIMIT`) is per account, so
only production has `monitors` on: it gets all five, and `skeleton` none.
`skeleton` keeps Workers Issues, which still e-mails single failures to its
alert addresses. A test (`test/deploy-permissions.test.ts`) sums the Monitors
of every stage and fails if the total is over the limit, so a new stage or
Monitor can't break a deploy at Cloudflare. `skeleton`'s Monitors were deleted
by a `skeleton` deploy with the flag off before production's first deploy,
because Alchemy creates before it deletes. A changed Monitor query is still
checked against `skeleton`'s logs first (`scripts/alerts-check.mjs validate
skeleton`, which runs every query whether or not the stage deploys it), then
deployed to production. What follows about `skeleton`'s Monitors is the record
from before #131.

**An inbox an agent reads (`skeleton` only).** When Sigillo sets
`ALERT_EMAIL_AGENT` to an inbox on the stage's mail domain, every alert also
goes there (since #131 on `skeleton`, Workers Issues only), so an agent can confirm an alert e-mail through the agent API
without asking the operator. The inbox and a read credential are created
with the provisioning smoke caller (feature 14). It receives nothing while
ingestion is down, so `ALERT_EMAIL` stays the one that matters, and
`resolveStage` refuses it on a release-guarded stage.

On `skeleton` it is `alerts-agent@quickcloud.dev` (set 2026-12-09), created
for organization `skeleton-ops` and allowlisting `notify.cloudflare.com`, with
one read-only principal (`alerts-reader`, credential until 2027-12-09). Sigillo
`dev` holds the inbox id and the credential. To read it:

```
sigillo run -p <project> --env dev --command 'curl -s -H "authorization: Bearer $ALERT_INBOX_READER_TOKEN" \
  "https://agent-inbox.quickcloud.dev/v1/inboxes/$ALERT_INBOX_ID/messages"'
```

The subject and sender are `untrusted.subject.value` and `untrusted.from.address`.
**Proven 2026-12-09:** the deploy at 14:21:57 UTC added the address to the Issues
policy and all five Monitors. A test dead letter sent at 14:38:17, after the
edited Monitors' blind window, produced "[Alert] Custom Alert
'bnq-agent-inbox-skeleton ingest-trouble' triggered" from
`noreply@notify.cloudflare.com` (DMARC pass), delivered at 14:42:56.

`perMinute(count, windowMinutes)` cuts the rate to one significant digit,
never rounding up: the heartbeat is `< perMinute(1, 45)` = `0.02`, so one
run in 45 minutes (`0.0222…`, however many digits Cloudflare reports) does
not fire it.

**Datasets.** Every Monitor reads Workers Logs (`logs.workersLogs`). On
`skeleton` (2026-12-09, #72), Monitors on `events.queuesMessages` and
`events.workersInvocations` never fired. That held over 30 minutes of steady
matching rows, though the SQL API found them. Monitors on Workers Logs fired.
The platform's invocation logs (`logType` `cf-worker-event`) are in Workers
Logs too:

- **Outcome and entrypoint.** Each invocation log names its outcome
  (`attributes['$workers.outcome']`: `ok`, `exceededCpu`, `exception`,
  `canceled`, `aborted`) and its entrypoint
  (`attributes['$workers.entrypoint']`: `ProvisioningEntrypoint`, `InboxDO`).
  So `provisioning-failures` counts calls to the provisioning entrypoint only.
  Aborted calls to the Durable Object, 37 in a day, are routine and would have
  been noise.
- **Level.** A failed invocation's log has level `error`, so
  `email-failures` counts `email()` invocations with `level = 'error'`. The SQL API lets a query compare attributes in
  `WHERE` or group by them, but not aggregate them (`countIf(attributes[…])`
  is refused).
- **`ingest-trouble`** counts our `dlq.recorded` and `feed.dlq-recorded` events, and `consume.stored`
  events whose `lagMs` exceeds 30 minutes. `lagMs` is a number in the
  attributes.

**How triggers read.** A `threshold` over a `COUNT` compares a per-minute rate
(spike 0007). An `anomaly` trigger's minimum compares the window's count. On
`skeleton`, `auth-failures` with a minimum of 3 fired on 5 failures in
15 minutes; per minute, that reads 0.33. So the minimum is now 50, the count
itself.

**No `slo` trigger (2026-12-09).** The `email()` Monitor was an `slo` trigger
(99 % over 15 m and 6 h). Cloudflare support reported an internal incident on
that policy and asked for it to be recreated. Recreating it was refused, and
so was any new `slo` custom alert (`Error 17501: invalid field:
"selectors"`), while the same query with a `threshold` trigger was accepted.
So it is now `email-failures`: more than zero failed `email()` invocations
in 15 minutes. A rate-limit deferral is a failed invocation, so a burst over
an inbox's limit fires it too: "an inbox is flooded or something failed"
(#93). Whether it fires on a real failure is checked live in #98.

**Built-in scan Issues.** Workers Issues also opens issues of its own, such as
"Potential vulnerability scan · wordpress · low risk", for scanners probing
the public agent hostname. The Issues automation emails each new one. Five
arrived on `skeleton`'s first night.

**Known limit.** The lag signal comes from `consume.stored`, which the
consumer logs only when it stores a message. A consumer that reads nothing
at all logs no lag, and no other Monitor sees it: dead letters come only from
a consumer that ran, and the heartbeat watches the cron. Consumer exceptions
still reach Issues. A backlog Monitor on `events.queuesMessages`
(`backlogCount`) would see it, but no Monitor on that dataset fired, and the
account has no sixth Monitor anyway.

**Proof on `skeleton` (2026-12-09, #72).** The proof used Cloudflare's alert
history (`/alerting/v3/history`), which records each e-mail sent to the
stage's `ALERT_EMAIL`. The operator confirmed that every e-mail below
arrived: heartbeat, Issues, `ingest-trouble` and `auth-failures`, each
trigger and resolve. No address is recorded here.

- **Deployed.** Issues on, the `workers_observability_real_time_issue`
  policy, the automation and the five Monitors, each e-mailing the alert
  address.
- **Heartbeat gap.** The Worker before the 00:29 deploy never logged
  `scheduled.completed`. So when the Monitor was created at 00:35, it saw
  no completed run in 45 minutes and fired (reading `0`). It resolved at
  00:42 after the first run. Both e-mails arrived ("[Alert] … heartbeat
  triggered", "[Resolved] … heartbeat resolved").
- **Dead letter.** A synthetic message was sent to the dead-letter queue
  through the Queues API. It named a made-up inbox and held no address, and
  its D1 row was deleted afterwards. The Issues automation e-mailed the new
  `dlq.recorded` issue within 22 seconds. On Workers Logs, `ingest-trouble`
  fired about 5½ minutes after the dead letter (alert started 11:55:26,
  dead letter at 11:53:12). Its first query, on `events.queuesMessages`,
  never fired for two dead letters.
- **Anomaly.** `auth-failures` fired on 5 failed authentications in 15
  minutes against a flat 2-hour baseline (z-score reported as `1e12`). It
  resolved 13 minutes later.
- **A Monitor is blind for one window after it is created or edited.** A
  dead letter 9 seconds after a deploy that updated `ingest-trouble` did not
  fire it; the one 16 minutes later did. Prove a changed Monitor only after
  its window has passed.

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
