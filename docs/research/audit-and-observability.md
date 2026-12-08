# Research: audit log and observability (step 10, feature 13)

- **Question:** research step 10 for [feature 13](../features/13-audit-and-observability.md). What does the service record today, and who can read it? How should operators and Banquinha read the act audit and read accounting? Which alerts does Cloudflare offer natively for mail-handler outcomes, queue backlog and dead letters, cron and reconcile failures, Durable Object errors and spikes in failed authentications, and which need our own events? What should failures before an inbox is reached log? Which metrics and dashboards answer "is mail flowing", "are agents being refused" and "is any inbox near a limit", and at what cost? What must be in place before go-live?
- **Out of scope (step 6, [data-protection.md](data-protection.md), researched in parallel):** retention periods, erasure, legal roles and data residency, including where Workers Logs, Analytics Engine and Workflows store data. Where this note touches them it says "decided in step 6". Platform retention limits are quoted below as facts only, because they bound what an alert or a dashboard can see.
- **Date researched:** 2026-12-08
- **Method:** I read primary sources only. Nothing was run on Cloudflare, and no credentials were used.
  - This repo at [`2f39074`](https://github.com/Quick-Release/bnq-agent-inbox/tree/2f39074) (`main`): `src/log.ts`, `src/ingest.ts`, `src/scheduled.ts`, `src/reconcile.ts`, `src/agent-gate.ts`, `src/authenticate.ts`, `src/inbox-acts.ts`, `src/inbox-do.ts`, `src/provisioning.ts`, `src/agent-mcp.ts`, `src/agent-api.ts`, `src/control.ts`, `src/contract/provisioning.ts`, `migrations/control/*.sql`, `alchemy.run.ts`.
  - Installed packages at the versions `package.json` pins: `@alchemy.run/cloudflare` **2.0.0-beta.87** (`src/Alerting/CustomAlert.ts`, `src/AnalyticsEngine/Dataset.ts`, `lib/Workers/Worker.d.ts`) and `@cloudflare/workers-types` **5.20261201.1** (`index.d.ts`).
  - Cloudflare docs as served on 2026-12-08 (the `index.md` form of each page). They are unversioned and can change. Two pages (Workers Logs, Observability pricing) carry pricing that took effect on 2026-12-01.
  - For the house alerting channel: `gq-platform` ADR 0017 (read only).
- **Builds on:** [spike 0003](../spikes/0003-ingestion-memory-and-idempotency.md) (`email()` outcomes under load), [ingestion-idempotency-and-memory.md](ingestion-idempotency-and-memory.md), [agent-read-api.md](agent-read-api.md) decision 8 (read auditing), [agent-actions-and-decisions.md](agent-actions-and-decisions.md), ADRs [0002](../adr/0002-storage-split-d1-do-r2.md), [0004](../adr/0004-banquinha-service-binding.md), [0005](../adr/0005-ingestion-idempotency-and-limits.md), [0006](../adr/0006-agent-identity-and-credentials.md) and [0009](../adr/0009-shared-message-state-and-decision-history.md).

## Summary: what this implies

1. **The audit trails exist; nobody can read them.** The control-plane audit (`control_audit`, D1), the act audit (`act_audit`, inbox DO), read counters (`read_counters`), message access (`message_access`) and dead letters (`dead_letters`, D1) are all written today. No RPC, endpoint or export reads any of them. Only code with the binding (or a D1 console session) can (§1).
2. **Give Banquinha two paged provisioning RPCs, not an export or Analytics Engine** (§2):
   - `listInboxActivity`: the act audit, newest first, with `principalId`, `keyId`, operation, outcome and typed details. It has no free text by construction (ADR 0009).
   - `getInboxUsage`: the read counters by day, principal and operation.

   Both are org-scoped like every other method. Their own calls are audited, but as reads. Analytics Engine is sampled and does not promise any one record, so it cannot be an audit. Exports are step 6's question (erasure, subject access). Operators use the same RPCs from the deferred operator path (#4), which needs its own entrypoint, not an org context.
3. **Cloudflare now has native alerting that fits** (§3):
   - **Workers Issues** detects uncaught exceptions, failed invocations, `5xx` responses and error-level logs. Alchemy beta.87 can switch it on with `observability.issues`.
   - **Monitors** (Alchemy `Cloudflare.Alerting.CustomAlert`) run a SQL API query on a schedule. They can use a threshold, anomaly detection or an SLO, and can read `logs.workersLogs` and Analytics Engine datasets. They notify by email, webhook or PagerDuty.
   - There is no platform notification type for Workers, Queues or Durable Objects.
4. **Our failure events are invisible to Issues today.** Every `log()` call is `console.log` (`src/log.ts:1-2`). Issues counts only error-level logs or logs that carry an `Error`. The scheduled run catches every failure (`src/scheduled.ts:99-103`), so the cron invocation still ends `ok`. **Recommend:** a `level` on `log()`. Failures go out through `console.error`; deferrals and refusals through `console.warn`.
5. **Some signals are not emitted at all** (§3, §4): a heartbeat for the scheduled run, queue backlog, IP blocks after failed authentications, principal rate-limit refusals, inbox usage against quota. Each is a small change, and Queues gives the cron a free backlog read through `Queue.metrics()`.
6. **What logs may carry** (§4). Our events never hold message content, tokens or caller text, with three exceptions:
   - `dlq.recorded` logs the whole queue body, envelope sender and recipient included (`src/ingest.ts:208`).
   - `email.rejected` logs the raw recipient of mail to unknown addresses (`src/ingest.ts:37,47`).
   - The platform's own invocation logs carry the recipient of every `email()` call and, for the agent API, the request URL. Search terms are in that URL (`q`, `src/agent-api.ts:137-140`).

   Whether invocation logs redact the `Authorization` header and URLs is not documented for Workers Logs. That needs a spike. What personal data logs may hold, and for how long, is decided in step 6.
7. **Cost is small at our volume** (§5). Logs are billed by GB ingested; Paid includes 50 GB per billing cycle. Analytics Engine includes 10 M data points a month and is not billed yet. Issues is free in beta. The only per-event cost that scales with agent traffic is already paid: each read writes a DO row (read counters).
8. **Before go-live** (§6): Issues on, levels on log events, five Monitors (email failures, DLQ, cron heartbeat, reconcile findings, auth-failure spike), one alert channel, and the dead-letter body fixed. Dashboards, Analytics Engine and Banquinha's activity view can follow.

**Corrected by spike 0007 (2026-12-08).** The plan above stands, with
these changes (details and evidence in the spike):

- Log the object: `console.error({ event, ...fields })`, not
  `JSON.stringify`. Issues groups string-logged JSON by its keys, so today
  every failure event with the same keys is one issue and notifies once.
- Monitor thresholds compare a per-minute value. The cron heartbeat is
  `< 0.02` over 45 m, not `< 1`. An empty window counts as `0`, so a
  heartbeat works.
- The SQL API also offers `events.queuesMessages` (backlog, lag, DLQ
  writes), `events.workersInvocations` (status), `logs.emails` and
  `events.durableObjectsInvocations`. Queue backlog and DLQ alerts need no
  event of ours.
- Invocation logs redact `Authorization`, ID-like path segments and
  `Idempotency-Key`. They keep `q`, the client IP and geo. Every `email()`
  log line carries the envelope sender as well as the recipient.
  `observability.redactQueryString` drops query strings if decision 5 is
  revisited.
- Measured cost: about 5.3 KB per accepted mail and 3.6 KB per agent read.
  The `email()` handler was killed at 2 s of CPU.

---

## 1. What the service records today

### Structured log events

`log(event, fields)` writes one JSON line with `console.log` (`src/log.ts:1-2`). Five places call `console.error(JSON.stringify(…))` directly. Workers Logs keeps both, and the Worker has `observability: { logs: { enabled: true, invocationLogs: true } }` (`alchemy.run.ts:114`). Workers Logs extracts the fields of a JSON log and indexes them ([Workers Logs, structured JSON](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#logging-structured-json-objects)).

| Event | Where | Fields | Level |
| --- | --- | --- | --- |
| `email.rejected` | `src/ingest.ts:37` (size cap), `:47` (unknown, paused or deleted address) | `to`, `rawSize` and `reason: "size_cap"`, or `to` and `known` | log |
| `email.deferred` | `src/ingest.ts:54` (rate limit), `:59` (storage quota), `:91` (R2 write), `:97` (enqueue) | `to`, `inboxId`, `reason` or `error`, `r2Key`, `rawSize` | log |
| `email.raw-cleanup-failed` | `src/ingest.ts:101` | `r2Key`, `error` | log |
| `email.accepted` | `src/ingest.ts:105` | `to`, `inboxId`, `r2Key`, `rawSize`, `ms` | log |
| `consume.inbox-deleted`, `consume.inbox-inactive` | `src/ingest.ts:117`, `:123` | `inboxId`, `r2Key`, `status` | log |
| `consume.parsed` | `src/ingest.ts:161` | `rawSize`, `unparsed`, `attachments`, `ms` | log |
| `consume.stored` | `src/ingest.ts:132` | `inboxId`, `id`, `stored`, `duplicateOf`, `quota` (`overQuota`, `revision`), `lagMs` | log |
| `consume.failed` | `src/ingest.ts:219` | `r2Key`, `attempts`, `error` | log |
| `dlq.recorded` | `src/ingest.ts:208` | **`body` (the whole queue message, including `envelopeFrom`, `envelopeTo`, `localPart`)**, `attempts` | log |
| `reconcile.invalid-metadata`, `reconcile.retry-limit` | `src/reconcile.ts:54`, `:62` | `inboxId`, `r2Key`, `limit` | log; first time only (a D1 flag) |
| `reconcile.release-attempt-failed`, `reconcile.inbox-failed`, `reconcile.message-failed`, `reconcile.catch-up-finish-failed` | `src/reconcile.ts:72`, `:96`, `:107`, `:118` | `inboxId`, `r2Key`, `error` | log |
| `quota.refresh-inbox-failed`, `quarantine.expiry-inbox-failed`, `inbox.abandon-failed`, `inbox.deletion-resume-failed` | `src/scheduled.ts:19`, `:34`, `:59`, `:72` | `inboxId`, `error` | log |
| `quota.refresh-failed`, `reconcile.failed`, `quarantine.expiry-failed`, `inbox.abandon-run-failed`, `inbox.deletion-resume-run-failed` | `src/scheduled.ts:99-103` (a whole job failed) | `error` | log |
| `inbox.create-abandoned`, `inbox.deletion-resumed` | `src/scheduled.ts:57`, `:70` | `inboxId`, `outcome` | log |
| `inbox.deletion-late-objects` | `src/inbox-deletion.ts:74` | `inboxId`, `objects` | log |
| `quarantine.cleanup-failed` | `src/inbox-do.ts:1155` (DO alarm) | `prefix`, `error` | **error** |
| `agent_auth_failed` | `src/agent-gate.ts:98` | `reason` (`missing`, `malformed`, `unknown`, `expired`, `revoked`; `src/authenticate.ts:16`) | log |
| `mcp_error` | `src/agent-mcp.ts:174` | `name` (the SDK's error name only) | log |
| `control_audit_failed` | `src/provisioning.ts:210` | `method`, `outcome`, `error` | **error** |
| `provisioning_failed` | `src/provisioning.ts:240` | `method`, `error` | **error** |
| `host_lookup_failed` | `src/provisioning.ts:284` | `method`, `error` | **error** |
| `inbox_deletion_start_failed` | `src/provisioning.ts:547` | `inboxId`, `error` | **error** |

**Not logged at all:**

- The agent HTTP API turns Effect's logger off (`disableLogger: true`, `src/agent-api.ts:407`). A defect becomes a `500` with no line of ours.
- An IP being blocked after failed authentications (`src/agent-gate.ts:100-102`).
- A principal over its read or act rate limit (`src/agent-api.ts:226`, `src/agent-acts.ts:81`, `src/agent-mcp.ts:242`).
- `404`s from missing grants.
- A finished scheduled run.

The invocation log of each request still records the response status: "each Workers invocation returns a single invocation log that contains details such as the Request, Response, and related metadata" ([Invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs)).

**Who can read them:** anyone with Workers Observability access to the account, in the dashboard (Query Builder) or through the telemetry query API. Workers Logs keeps at most 7 days ([Limits](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#limits)), and the Query Builder reads at most 7 days per query ([Query Builder limits](https://developers.cloudflare.com/workers/observability/query-builder/#limits)). Banquinha has no access. Whether 7 days is acceptable or too long for personal data is decided in step 6.

### The act audit

`act_audit` lives in each inbox's DO (`src/inbox-acts.ts:81-95`).

- **One row per act that reached the inbox**, whatever its outcome:
  - `applied`, `no_op`, `replayed`;
  - `not_found`, `version_mismatch`, `idempotency_key_reused`, `daily_budget_exhausted`, `label_limit_exceeded`, `invalid_supersedes`.
- **Columns:** `at`, `principal_id`, `key_id`, `operation`, `message_id` (null when no delivered message matched, so the caller's text never lands here, `src/inbox-acts.ts:221-226`), `change_sequence` and typed `details` (decision id, superseded id, state from and to, labels added and removed).
- **Never stored:** a summary, `data`, a token or the idempotency key (`test/agent-decisions.test.ts`, "audits decisions with what changed, never their text, data or key").
- **Indexed** on `(at, id)`.
- **Lifetime:** it has no foreign key to messages, so it outlives message retention and is deleted only with the inbox. Its own retention period is decided in step 6 (ADR 0009).

Not in the act audit:

- **Refusals before the DO:** the Worker's grant check (`404`), rate limits (`429`) and input validation (`400`).
- **Reads:** reads go to the counters below.

**Who can read it:** nobody, through any interface. No DO method selects from `act_audit`. Only tests read it, with `runInDurableObject`. Banquinha sees one number derived from message state, `needsHuman` in `getInboxStatus` (`src/inbox-do.ts:1498-1505`), never the audit.

### Read counters and `message_access`

- **`read_counters`** (`src/inbox-do.ts:254-260`, written by `countRead`, `:818-823`): one row per UTC day, principal and operation, with an exact count. It is written inside the transaction of every successful agent read: list, feed, read, search, attachment, decision history, inbox info. That is the same on HTTP and MCP (spec #36). There is no row per request.
- **`message_access`** (`src/inbox-do.ts:263-270`, `recordAccess`, `:826-831`): the first and last time each principal read a message's body or attachments. `ON DELETE CASCADE` from `messages`, so it follows message retention.
- **Who can read them:** nobody, as for the act audit. They answer "which agent read this message and when" for an organization or a subject-access request (step 6), but no method serves them yet.

### Provisioning audit records

`control_audit` lives in D1 (`migrations/control/0004_control_audit.sql`).

- **One row per provisioning call**, reads included, written whether the call succeeded, was refused or failed validation (`src/provisioning.ts:184-213`).
- **Columns:** time, organization, acting user, role, impersonation, caller (from `ctx.props`), request, trace and correlation ids, method, target, outcome code, and per-method `details` (lengths and key ids, never purpose text, tokens or hashes).
- **Rows the scheduled run writes**, with caller `scheduled`: `abandonCreate` (`src/scheduled.ts:77-92`), `resumeCatchUp` (`src/reconcile.ts:125-140`) and the purge's finish (`src/inbox-deletion.ts:121`).
- **If the audit insert itself fails**, the call still returns, and `control_audit_failed` is logged at error level.
- **Indexed** on `(organization_id, at)`.
- **Who can read it:** nobody through the contract. The 24 methods of `PROVISIONING_METHODS` (`src/contract/provisioning.ts:486-511`) include no audit reader. Operators can read it only in a D1 console.

Sender-policy changes are a second control trail, kept in the inbox DO (`sender_policy_changes`, `src/inbox-do.ts:75-82`, ADR 0007). They are read only internally, as release metadata, which is never shown to agents.

### Failed-authentication handling

- `authenticate()` returns one of five reasons (`src/authenticate.ts:16`). The gate logs `agent_auth_failed` with only that reason (`src/agent-gate.ts:98`): no IP, no key id, no token.
- With a `CF-Connecting-IP`, the gate counts the failure on `AUTH_FAIL_LIMIT`. Over the limit, it blocks that IP in an in-isolate map for 60 s (`src/agent-gate.ts:100-102`, ADR 0006).
- Neither the block nor later blocked requests are logged.
- Clients get one answer (`401`, or `429` when blocked).

**Who can read it:** Workers Logs readers. Nothing reaches Banquinha. A principal whose credential expired fails silently from Banquinha's point of view.

### Reconcile and sweep outcomes

The cron runs every 15 minutes (`alchemy.run.ts:113`). One run does five jobs, each wrapped in `.catch(log)` (`src/scheduled.ts:98-104`).

| Outcome | Where it goes | Who reads it |
| --- | --- | --- |
| Message re-enqueued | Nothing (a counter in a local variable, `src/reconcile.ts:99-104`) | — |
| Re-enqueue cap reached, or unusable metadata | `reconciliation_attempts` in D1 (flags), plus a log line the first time | Logs; D1 console |
| Per-inbox or per-message failure | Log line | Logs |
| Resume catch-up done | `control_audit` row `resumeCatchUp`, with `missing` and `reenqueued` counts | D1 console |
| Dead-lettered mail | `dead_letters` in D1 (`migrations/control/0001_init.sql:46-52`; the full queue body) and `dlq.recorded` | D1 console; logs |
| Whole job failed | Log line; the invocation still ends `ok` | Logs |
| Run finished | Platform invocation log (`cron`), and Cron Events keeps the last 100 runs ([View past events](https://developers.cloudflare.com/workers/configuration/cron-triggers/#view-past-events)) | Dashboard |

## 2. Act audit access (question 1)

### Facts

- **Analytics Engine is not an audit store.**
  - Data is sampled: "There is no guarantee you can retrieve any one individual record" and "You cannot necessarily reconstruct exact sequences of events" ([Sampling, how to select an index](https://developers.cloudflare.com/analytics/analytics-engine/sampling/#how-to-select-an-index)).
  - Data is kept for three months ([Limits, data retention](https://developers.cloudflare.com/analytics/analytics-engine/limits/#data-retention)).
- **A DO can serve the audit cheaply.** A read is one RPC. DO SQLite rows read cost $0.001 per million after 25 billion a month ([Workers pricing, Durable Objects](https://developers.cloudflare.com/workers/platform/pricing/#storage-billing)). The `(at, id)` index supports a newest-first keyset page.
- **The provisioning contract already pages listings** with `limit`, `cursor` and `nextCursor` (#33), and scopes every method to the organization in the context (ADR 0004).
- **ADR 0009 limits what Banquinha sees:** "Banquinha sees only the count of `needs_human` messages, never decisions." The act audit itself holds no decision text, only ids and typed changes.
- **The operator path is deferred (#4).** [Feature 15](../features/15-operator-path.md) expects it "likely through Banquinha's operations app over the service binding, with its own entrypoint and scope".

### Options

| Option | For Banquinha | For operators | Cost and risk |
| --- | --- | --- | --- |
| **A. Provisioning RPCs** (`listInboxActivity`, `getInboxUsage`, later `listControlAudit`) | Exact, paged, org-scoped, typed through the contract file | The same methods, from the operator entrypoint once #4 exists | One DO RPC per page; a contract addition (compatible, ADR 0004) |
| B. Export (NDJSON per inbox to R2 or a download) | A file per request, not a view | Fits erasure and subject access | A Workflow; formats, retention and access are step 6's question |
| C. Mirror acts and reads into Analytics Engine | Cross-inbox charts per organization (index = organization) | Fleet dashboards in Grafana through the SQL API | Sampled, 3 months, no single-record guarantee: aggregates only |

**Recommend A for the audit and C only for aggregates (§5).** Shape of A:

- **`listInboxActivity`** (`inboxId`, `limit`, `cursor`, optional `principalId` and `outcome` filters). It returns `{ at, principalId, keyId, operation, messageId, outcome, changeSequence, details }`. `details` stays the typed object from `inbox-acts.ts`, so no free text crosses. It is a read method (any role), like `listQuarantine`.
- **`getInboxUsage`** (`inboxId`, day range of at most 31 days). It returns read counts by day, principal and operation, plus applied acts by day and principal from `act_budget`. `act_budget` keeps only yesterday and today (`src/inbox-acts.ts:208-210`), so longer act history comes from the audit, as a `COUNT` grouped by day.
- **`message_access`** stays internal until step 6 says whether a subject-access answer needs it.
- **Control audit:** `listControlAudit` (org-scoped; `organization_id` is indexed). Rows with a null organization (an invalid context) stay operator-only.

Whether Banquinha shows any of this is the user's decision (feature 13's first open question). The RPCs are cheap to add in the Operations unit either way.

## 3. Alerting (question 2)

### What Cloudflare offers natively

- **Platform notifications have no Workers, Queues, Durable Objects or Email Routing types.** The full list covers Billing, Logpush, DNS, SSL and other products ([Available notification types](https://developers.cloudflare.com/notifications/notification-available/)).
- **Workers Issues:**
  - "When a Worker throws an uncaught exception, fails an invocation, returns a `5xx` response, or logs an error, Issues records the failure as an occurrence", grouped per Worker ([Issues](https://developers.cloudflare.com/workers/observability/issues/)).
  - Detection needs no Workers Logs. A plain `console.warn()` without an `Error` does not count ([Investigate, detected failures](https://developers.cloudflare.com/workers/observability/issues/investigate/#detected-failures)).
  - **Automations** run once when an issue crosses an occurrence threshold, or when it recurs after inactivity. They post to a webhook, a chat service, incident management or a coding agent ([Automations](https://developers.cloudflare.com/workers/observability/issues/automations/)). They "do not count matching logs within a rolling time window" ([Workers Logs, alert on application events](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#notify-on-failures-with-issues)).
  - Free during the open beta; 50 automations per account.
  - Alchemy: `observability.issues.enabled` (`@alchemy.run/cloudflare` `lib/Workers/Worker.d.ts:646-653`).
- **Monitors:**
  - A Monitor runs a SQL API query on a schedule, with a **threshold**, **anomaly detection** (z-score against a baseline at least 6× the window and at most 24 h) or an **SLO** (bad over total events, over a short and a long window) ([Monitors](https://developers.cloudflare.com/notifications/monitors/)).
  - Destinations: up to 20 emails, webhooks, or PagerDuty (Business zones and above).
  - Most datasets support a 1-minute execution interval. "A query that returns no rows produces no signal and cannot trigger the monitor."
  - The SQL API reads `logs.workersLogs` and `events.analyticsEngine.<dataset>` ([Datasets](https://developers.cloudflare.com/analytics/sql-api/datasets/)). The catalog "is not a fixed list", so which datasets an account sees must be checked by introspection.
  - Alchemy beta.87 declares Monitors as `Cloudflare.Alerting.CustomAlert` with the same three triggers (`src/Alerting/CustomAlert.ts`).
- **Metrics in GraphQL, with no alert attached:**
  - Worker invocation status, as `workersInvocationsAdaptive` ([querying Workers metrics](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/)).
  - Queue backlog (`queuesBacklogAdaptiveGroups`), and message operations with `outcome` `success`, `dlq` or `fail` (`queueMessageOperationsAdaptiveGroups`) ([Queues metrics](https://developers.cloudflare.com/queues/observability/metrics/)).
  - Durable Object invocations, CPU and storage (`durableObjectsInvocationsAdaptiveGroups` and others) ([DO metrics](https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/#query-via-the-graphql-api)).
  - Email Routing outcomes per zone: `Handled`, `Dropped`, `Rejected`, `Error` ([Activity log](https://developers.cloudflare.com/email-service/observability/logs/), [metrics](https://developers.cloudflare.com/email-service/observability/metrics-analytics/)).

  Whether any of these is also a SQL API dataset that a Monitor can query is not documented. That needs a spike.
- **Queue backlog in real time:** `Queue.metrics()` returns `backlogCount`, `backlogBytes` and `oldestMessageTimestamp` from inside the Worker. The same metrics come back on every `send()` ([Queues JavaScript APIs, QueueMetrics](https://developers.cloudflare.com/queues/configuration/javascript-apis/#queuemetrics); typed in workers-types 5.20261201.1, `index.d.ts:2368-2416`).
- **Tail Workers and Logpush:**
  - A Tail Worker receives each invocation's outcome, logs and exceptions after it finishes, and is billed by CPU time ([Tail Workers](https://developers.cloudflare.com/workers/observability/logs/tail-workers/)).
  - Logpush ships trace events to a destination ([Workers Logpush](https://developers.cloudflare.com/workers/observability/logs/logpush/)).
  - Both need code or infrastructure we would own. Neither is needed while Monitors can query Workers Logs.

**Invocation outcome names.** The limits page says that "in analytics and Logpush" a CPU kill is `exceededCpu` and a memory kill `exceededMemory` ([CPU time](https://developers.cloudflare.com/workers/platform/limits/#cpu-time), [Memory](https://developers.cloudflare.com/workers/platform/limits/#exceeded-memory)). The Trace Event field reference lists only `ok | canceled | exception | unknown` ([Outcome](https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/workers_trace_events/#outcome)). Spike 0003 saw `exceededCpu` in Workers Logs' `$workers.outcome`. The docs disagree; filter on "not `ok`" rather than an enumerated list.

### Signal by signal

| Signal | Native | Needs from us | Recommend |
| --- | --- | --- | --- |
| **`email()` outcomes** `exceededCpu`, `exceededMemory`, `canceled`, `exception` | Issues (failed invocation); Workers metrics chart; invocation log `$workers.outcome` | Nothing to emit. Spike 0003: near 24 MiB, first attempts often failed and retries succeeded, so single failures are normal | **Monitor, SLO type:** bad = email invocations whose outcome is not `ok`, total = email invocations; short 15 m, long 6 h, target 99 %. Leave Issues on for new failure kinds |
| **`email.deferred`** (our own `421`s: rate limit, quota, R2 or queue failure) | — | `console.warn` | Monitor, threshold on R2/queue failures (`> 0` in 15 m); rate limit and quota go to dashboards (§5) |
| **Queue backlog** | GraphQL only | The cron reads `env.INGEST.metrics()` and logs `queue.backlog` (`backlogCount`, oldest age) | Monitor: oldest message older than 30 m. Mail normally waits 3–5 s (test deploy, 2026-12-08) |
| **Dead letters** | GraphQL `outcome = dlq` | `dlq.recorded` at error level, so Issues sees it too | Monitor: count `> 0` in 15 m. Each dead letter is accepted mail not stored |
| **Cron run failed** | The invocation fails only if the handler throws. Ours never does | `console.error` for each `*-failed`; one `scheduled.completed` line per run with job counts and duration | Monitor: `scheduled.completed` count `< 1` in 45 m (a slot can be skipped: the 11:00 slot right after the first test deploy did not fire). Issues for job failures |
| **Reconcile findings** | — | `reconcile.retry-limit` and `invalid-metadata` at error level (already first-time only) | Issues automation, threshold 1. Each one is mail the sweep gave up on |
| **DO errors** | Issues, if the DO's exception reaches an uncaught path or a `5xx`; DO metrics in GraphQL | Callers already catch and log; raise them to error level | Covered by Issues once levels are fixed; no separate Monitor |
| **Auth failure spikes** | — | Add `agent_auth_blocked` (IP blocked) | Monitor, **anomaly** on the `agent_auth_failed` count (spike, z-score 3, 15 m window, 2 h baseline, minimum 50) |
| **Principal rate limits, daily budget** | — | `agent_refused` with `principalId` and `kind` (`rate_read`, `rate_act`); `daily_budget_exhausted` is in the act audit | Dashboard (§5), not an alert. A refused agent is a Banquinha conversation, not an incident |
| **Provisioning failures** (`provisioning_failed`, `control_audit_failed`) | Issues (already error level) | — | Issues automation, threshold 1 |
| **Deletion Workflow failures** | Workflows metrics in GraphQL ([Workflows metrics](https://developers.cloudflare.com/workflows/observability/metrics-analytics/)) | `inbox.deletion-resume-failed` at error level | Issues |

**Alert channel.** The house pattern is a Discord webhook whose URL is read from Sigillo (gq-platform ADR 0017, decision 2). Cloudflare's built-in webhook integrations cover Slack, Google Chat, PagerDuty and generic webhooks, not Discord. A generic webhook needs a relay ([Configure webhooks](https://developers.cloudflare.com/notifications/get-started/configure-webhooks/)). The relay can be a few lines in a Worker. Email needs nothing.

## 4. Failures before an inbox is reached (question 3)

Spec #36 says failures before an inbox is reached "belong in operational logs". Those failures are:

- `email()` refusals (size cap, unknown, paused or deleted address);
- deferrals before storage;
- agent requests refused before the DO (authentication, rate limit, grant, validation);
- provisioning calls refused before any inbox is touched (already in `control_audit`).

### What to log, at what level

| Failure | Level | Fields (and nothing else) |
| --- | --- | --- |
| Oversize mail | `info` (normal) | `reason: "size_cap"`, `rawSize` |
| Unknown, paused or deleted address | `info` | `reason` (`unknown`, `inactive`), the recipient's **domain** only, `rawSize` |
| Deferred: rate limit, quota | `warn` | `inboxId`, `reason` |
| Deferred: R2 or queue failure | `error` | `inboxId`, `stage` (`r2`, `queue`), the error's name and message |
| Authentication failed | `warn` | `reason`, and `keyId` when the token parsed (it is public, ADR 0006) and the reason is `expired` or `revoked` |
| IP blocked | `warn` | `reason: "blocked"` (no IP; step 6 decides whether a client IP may be logged) |
| Principal rate-limited | `warn` | `principalId`, `kind` |
| Grant missing (`404`) | none | Indistinguishable from a probe by design (ADR 0006); the invocation log's status is enough |
| Validation `400` | none | Invocation log status only |

### Keeping contents, tokens and caller text out

What already holds:

- We never log a body, header, token, idempotency key or decision text.
- `agent_auth_failed` logs a closed reason.
- The act audit's `message_id` is null for unknown ids (`src/inbox-acts.ts:221`).
- `mcp_error` logs only an error name.

What does not hold:

1. **`dlq.recorded` logs the whole `IngestMessage`** (`src/ingest.ts:208`): `envelopeFrom` is a sender's address, `envelopeTo` the recipient. Log `inboxId`, `r2Key` and `attempts`; the D1 row keeps the body for re-drive. Whether the `dead_letters` body itself is acceptable, and for how long, is decided in step 6.
2. **`email.rejected` and `email.deferred` log `to: message.to`** (`src/ingest.ts:37-97`). For an unknown address that is a string the sender chose. Log `inboxId` when known and the domain otherwise.
3. **`String(error)` in many events** carries whatever the thrown error says. Ours are fixed strings plus keys and ids, but a library error (`postal-mime`, D1, R2) could quote input. Log `error.name` and a truncated `message` (for example 200 characters) through one helper.
4. **Platform invocation logs carry data we do not choose:**
   - The invocation message of an `email()` call is the recipient address ([invocation logs table](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs)).
   - A `fetch` log records the request, including the URL. The search endpoint takes its terms in the query string (`GET /v1/inboxes/:inboxId/search?q=…`, `src/agent-api.ts:137-140`), so search text lands in the logs.
   - Tail Worker events redact headers containing `auth`, `key`, `secret` or `token`, and ID-like URL segments, by heuristics ([Tail handler, TailRequest](https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/)). **Whether Workers Logs invocation logs apply the same redaction to `Authorization` and URLs is not documented**: spike item 1.
   - Options: turn invocation logs off and log our own request line (loses the platform outcome per invocation, which the `email()` SLO needs); move search to `POST` (a contract change, shipped in v1); or accept it and let step 6 cover search terms as log data.
5. **Error-level logs reach Issues, and Issues can forward them** to webhooks or coding agents. Cloudflare warns not to put "secrets, access tokens, or sensitive request content" in telemetry ([Automations, agent access](https://developers.cloudflare.com/workers/observability/issues/automations/#agent-access-to-cloudflare)). With the fixes above, our error lines hold ids and closed codes only.

**Recommend:** one `log(level, event, fields)` with a closed `event` union and a per-event field type. Then a test can pin that no event takes a free string field other than `error` (bounded and named). The pattern follows `control_audit`'s `details` rule.

## 5. Metrics and dashboards (question 4)

### Costs (facts)

- **Workers Logs:**
  - Billed by uncompressed GB ingested, not per event.
  - Paid includes 50 GB per billing cycle, then $0.25/GB. Storage includes 10 GB-month (about 43 GB ingested at 7-day retention), then $0.10/GB-month.
  - Free stops ingesting at 0.5 GB/day.

  Pricing took effect on 2026-12-01 ([Observability pricing](https://developers.cloudflare.com/observability/pricing/)). Issues and Workers Traces share the allowance.
- **Analytics Engine:**
  - Paid includes 10 M data points written and 1 M read queries a month, then $0.25 per million points and $1.00 per million queries. Billing has not started.
  - Each data point has up to 20 blobs, 20 doubles and one index; up to 250 points per invocation ([pricing](https://developers.cloudflare.com/analytics/analytics-engine/pricing/), [limits](https://developers.cloudflare.com/analytics/analytics-engine/limits/)).
  - `writeDataPoint()` is not awaited and "returns immediately" ([Get started](https://developers.cloudflare.com/analytics/analytics-engine/get-started/)).
  - Sampling is equitable per index value, so the index should be what dashboards filter by ([Sampling](https://developers.cloudflare.com/analytics/analytics-engine/sampling/#how-is-data-sampled)).
- **Monitors:** no price on the Monitors page. Queries run against the SQL API, whose limits are operational ([SQL API limits](https://developers.cloudflare.com/analytics/sql-api/limits/)).
- **DO rows written:** $1.00 per million after 50 M a month ([Workers pricing, SQLite storage backend](https://developers.cloudflare.com/workers/platform/pricing/#storage-billing)). Read counters already write one row per read (the upsert); the act audit one per act.

**Rough volume (an estimate, not measured).** One accepted message produces about five log events:

1. the `email` invocation log;
2. `email.accepted`;
3. the queue invocation log;
4. `consume.parsed`;
5. `consume.stored`.

At around 1 KB each, 10,000 messages a day is about 1.5 GB a month. One agent request is one invocation log. 100,000 requests a day at 1–2 KB is 3–6 GB a month. Both fit inside the included 50 GB. Spike item 4 measures real event sizes.

### The three questions

| Question | Cheapest source | What to add |
| --- | --- | --- |
| **Is mail flowing?** | Workers Logs: `email.accepted` and `consume.stored` per hour, `lagMs` p95; Email Routing `Handled` vs `Error` per zone (GraphQL, 31 days) | `queue.backlog` from the cron. Optionally one Analytics Engine point per stored message (index = organization; blobs: outcome, delivered or quarantined, unparsed; doubles: `rawSize`, `lagMs`) for 3-month trends |
| **Are agents being refused?** | Invocation logs by status (`401`, `404`, `429`); `agent_auth_failed` by reason; `act_audit` outcomes per inbox (Banquinha, §2) | `agent_refused` (principal, kind) and `keyId` on expired or revoked; optionally an Analytics Engine point per agent request (index = principal; blobs: operation, outcome, door) |
| **Is any inbox near a limit?** | `getInboxStatus` (delivered counts, quarantine against its budget, `overQuota`, `needsHuman`); `inboxes.over_quota` in D1 | Return the storage quota next to usage in `getInboxStatus` (it returns usage but not the limit); log `inbox.near-limit` at 80 % of quota or quarantine budget once per crossing (the consumer has both numbers after `ingest`); `daily_budget_exhausted` counts per principal from the audit |

**Recommend:**

- Start with **Workers Logs plus saved Query Builder views**. They cost nothing beyond what is already ingested, and they need only the missing events above.
- Add **Analytics Engine** when a dashboard must look back past 7 days or across organizations. Write from the Worker, never from the DO transaction. One dataset `bnq_agent_inbox_events`, one point per stored message and per agent request: at 10,000 messages and 100,000 requests a day that is about 3.3 M points a month, inside the included 10 M.
- **Grafana** reads Analytics Engine through its SQL API ([Grafana](https://developers.cloudflare.com/analytics/analytics-engine/grafana/)).
- Where Analytics Engine data is stored, and whether organization ids may go into it, is decided in step 6.

## 6. Before go-live (question 5)

**Must be in place:**

1. Levels on log events: failures at error, refusals and deferrals at warn. Fix `dlq.recorded` and the raw `to` fields (§4).
2. Workers Issues on (`observability.issues.enabled`), with one automation (threshold 1) to the alert channel.
3. Five Monitors, as `CustomAlert` in `alchemy.run.ts`:
   - `email()` SLO;
   - dead letters `> 0`;
   - `scheduled.completed` heartbeat;
   - R2 or queue deferrals `> 0`;
   - `agent_auth_failed` anomaly.

   The `queue.backlog` age Monitor needs the cron to emit `queue.backlog` first.
4. One alert channel chosen and wired: email, or a Discord relay (decision 4).
5. Spike 0007 items 1–3 answered: header and URL redaction in invocation logs; the SQL API sees `logs.workersLogs` with our fields and `$workers.outcome` for `email`; a Monitor fires end to end.
6. The "Before go-live" item "alert on `email` outcome rates" is satisfied by the `email()` SLO Monitor above.

**Can wait:**

- Analytics Engine and Grafana dashboards.
- Banquinha's activity and usage RPCs (§2). They are useful as soon as an organization runs agents, but nothing breaks without them.
- `listControlAudit`.
- Tail Workers, Logpush, OpenTelemetry export.
- Traces (`observability.traces`; shares the logs allowance).
- `message_access` reads (step 6, subject access).

---

## Open for a spike (needs Cloudflare)

**All answered by [spike 0007](../spikes/0007-observability-on-the-platform.md)
(2026-12-08).** Its "What this changes" section is the correction list for
this note. The items were:

1. **What invocation logs hold:** whether `fetch` invocation logs in Workers Logs include request headers (is `Authorization` redacted?) and the full URL with query string (`search?q=`). Also what an `email` invocation log holds besides the recipient.
2. **SQL API datasets on the account:** introspection lists `logs.workersLogs` (and its column for our `event`, `level` and `$workers.outcome`). Is any Workers invocation or queue dataset a SQL API dataset that Monitors can use?
3. **Monitors end to end:** a threshold Monitor on a test event fires and reaches an email destination. A `COUNT` over an empty window returns 0 (and so can drive the heartbeat `< 1`) rather than no row.
4. **Real event sizes** in Workers Logs for one mail and one agent read, to replace the estimate in §5.
5. **Outcome values for a killed `email()`** in Workers Logs (`exceededCpu` vs `exception`), and the Email Routing status (`Error`?) of the same delivery in `emailRoutingAdaptiveGroups`.
6. **Issues on an Alchemy-deployed Worker:** `observability.issues` applies; `console.error(JSON.stringify(…))` from our code and from the DO alarm both register as occurrences.

## Decisions for the user

**Decided 2026-12-08:** the user accepted every recommendation below (1a with
the RPCs; 2 with the Operations unit; 3 none before go-live; 4 email to a
shared address; 5 accept `q` in invocation logs and let step 6 cover it; 6 log
`keyId` now; 7 no). They feed the Operations unit grilling.

1. **Who reads the act audit and read accounting:**
   - (a) Banquinha through new provisioning RPCs `listInboxActivity` and `getInboxUsage` (recommended);
   - (b) operators only, through the deferred operator path;
   - (c) nobody until an incident or request needs it.

   The RPCs are cheap and keep one reader for both audiences; ADR 0009 already allows it, because the audit holds no decision text. Choose also whether Banquinha's UI shows it in v1.
2. **Control-plane audit reader:** `listControlAudit` for the organization's own rows in the Operations unit, or only once the operator path exists. Recommended: with the Operations unit, read-only, org-scoped.
3. **Analytics Engine:** none before go-live (recommended; Workers Logs covers 7 days); add it with the first dashboard that needs longer or cross-organization trends.
4. **Alert channel:** email to a shared address (no code; recommended to start), or the house Discord webhook through a small relay Worker (house pattern, gq-platform ADR 0017), or PagerDuty (needs a Business zone).
5. **Search terms in logs:** accept `q` in invocation logs and let step 6 cover it (recommended if spike item 1 shows URLs unredacted, because the search contract shipped as `GET`); move search to `POST` in a v2 path; or turn invocation logs off and log our own request lines (loses the platform outcome the `email()` SLO needs).
6. **Agent refusal visibility for Banquinha:** return `lastAuthFailure` (expired or revoked, with key id) on `listCredentials`, or leave it to operators' logs. Recommended: log `keyId` now; decide the RPC field with decision 1.
7. **Is `gq-telemetry` relevant (feature 13)?** No (recommended). gq-platform ADR 0016 scopes it to WordPress plugin telemetry, and incident alerting is explicitly out of its scope (gq-platform #311).

## Proposed ADR and feature changes (not edited here, except feature 13)

- **Feature 13:** open questions answered or sharpened (done in this change).
- **ADR 0002:** the activity audit is "acts in `act_audit`, reads as daily counters plus first and last body access", not one row per read. That answers [agent-read-api.md](agent-read-api.md) decision 8 as built in spec #36.
- **ADR 0004:** if decision 1 is (a), add `listInboxActivity`, `getInboxUsage` and possibly `listControlAudit` to the closed method list (read methods).
- **ADR 0005:** the "alert on DLQ depth" is the `dlq.recorded` Monitor and Issue. Add the scheduled-run heartbeat.
- **New ADR (Operations unit grilling):** observability: log levels and the closed event list, Issues plus Monitors as code in `alchemy.run.ts`, the alert channel, what logs may carry (with step 6).
