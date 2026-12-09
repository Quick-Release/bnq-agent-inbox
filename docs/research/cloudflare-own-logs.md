# Research: what Cloudflare's own logs keep, and what we can turn off

- **Question:** [issue #85](https://github.com/Quick-Release/bnq-agent-inbox/issues/85)
  (part of #84, the go-live map). What do Cloudflare's own logs and analytics
  keep about each inbound mail and each agent API request on this service
  (client IP, envelope sender, recipient, the `q` search text, the `from=`
  filter), for how long and where? Which of it can we turn off, sample,
  redact or shorten on a Workers Paid account with a non-Enterprise zone? In
  particular: what does `invocation_logs: false` cost the two Monitors that
  read the platform's invocation logs?
- **Out of scope:** our own D1, Durable Object and R2 data
  ([data-protection.md](data-protection.md)); legal roles and transfers (ADR
  0010). Workers Analytics Engine is not used (no binding).
- **Date researched:** 2026-12-09
- **Method:** I read primary sources only. Nothing was run on Cloudflare, no
  credentials were used, and no setting was changed.
  - This repo at `2375851` (`main`): `alchemy.run.ts` (lines 146–161),
    `stages.ts`, `alerts.ts`, [spike 0007](../spikes/0007-observability-on-the-platform.md)
    (Findings), [ADR 0011](../adr/0011-observability-logs-and-alerts.md),
    [feature 13](../features/13-audit-and-observability.md),
    [data-protection.md](data-protection.md).
  - Cloudflare docs as served on 2026-12-09, in their `index.md` form. They
    are unversioned and change often; the Workers Logs page is dated
    2026-12-08 and the Observability pricing took effect on 2026-12-01.
    Pages read: [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/),
    [Observability pricing](https://developers.cloudflare.com/observability/pricing/),
    [Observability datasets](https://developers.cloudflare.com/observability/logs/datasets/),
    [Workers Traces](https://developers.cloudflare.com/workers/observability/traces/),
    [Spans and attributes](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/),
    [Cloudflare Traces](https://developers.cloudflare.com/observability/traces/),
    [Workers metrics and analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/),
    [Querying Workers metrics](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/),
    [Issues](https://developers.cloudflare.com/workers/observability/issues/),
    [Investigate issues](https://developers.cloudflare.com/workers/observability/issues/investigate/),
    [Real-time logs](https://developers.cloudflare.com/workers/observability/logs/real-time-logs/),
    [Tail Workers](https://developers.cloudflare.com/workers/observability/logs/tail-workers/),
    [Tail handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/),
    [Workers Logpush](https://developers.cloudflare.com/workers/observability/logs/logpush/),
    [Logpush](https://developers.cloudflare.com/logs/logpush/),
    [Logpush pricing](https://developers.cloudflare.com/logs/logpush/pricing/),
    [Email Service activity log](https://developers.cloudflare.com/email-service/observability/logs/),
    [Email Service metrics and analytics](https://developers.cloudflare.com/email-service/observability/metrics-analytics/)
    (the old `email-routing/get-started/email-routing-analytics/` URL now
    redirects here), [GraphQL limits](https://developers.cloudflare.com/analytics/graphql-api/limits/),
    [Querying firewall events](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-firewall-events/),
    [AI Crawl Control GraphQL](https://developers.cloudflare.com/ai-crawl-control/reference/graphql-api/),
    [Security Events](https://developers.cloudflare.com/waf/analytics/security-events/),
    [Security Analytics](https://developers.cloudflare.com/waf/analytics/security-analytics/),
    [SQL API datasets](https://developers.cloudflare.com/analytics/sql-api/datasets/),
    [Monitors](https://developers.cloudflare.com/notifications/monitors/),
    [Customer Metadata Boundary](https://developers.cloudflare.com/data-localization/metadata-boundary/),
    [DLS compatibility](https://developers.cloudflare.com/data-localization/compatibility/),
    [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/#observability).
  - Cloudflare source and schemas:
    - the Wrangler config type in `cloudflare/workers-sdk`,
      [`packages/workers-utils/src/config/environment.ts`](https://github.com/cloudflare/workers-sdk/blob/d45921eaec0e2c2723422f5d796d6f981483ecc5/packages/workers-utils/src/config/environment.ts)
      at `d45921e` (2026-12-08), and its
      [CHANGELOG](https://github.com/cloudflare/workers-sdk/blob/main/packages/workers-utils/CHANGELOG.md)
      (0.35.0, PR [#15379](https://github.com/cloudflare/workers-sdk/pull/15379),
      merged 2026-09-01);
    - the Cloudflare OpenAPI schema,
      [`cloudflare/api-schemas` `openapi.json`](https://github.com/cloudflare/api-schemas)
      (`main`, 2026-12-09): the `script-settings` request body and every
      `/workers/observability/*` and `/email/routing*` path;
    - `cloudflare/workerd`
      [`src/rust/otlp/rules.rs`](https://github.com/cloudflare/workerd/blob/3964498b512ffc59fcf3dd8cc21f21db193ebad3/src/rust/otlp/rules.rs)
      at `3964498` (OpenTelemetry export path only).
- **Not found:** any Cloudflare page on the SQL API dataset `logs.emails`
  (known only from spike 0007); the full field list of `httpRequestsAdaptive`
  (needs GraphQL introspection with a token, which this research did not
  use); any statement on what Email Routing keeps beyond its analytics.
- **Builds on:** [spike 0007](../spikes/0007-observability-on-the-platform.md),
  [audit-and-observability.md](audit-and-observability.md),
  [data-protection.md](data-protection.md) §1 and §3.

Labels: **proven-by-docs** means a Cloudflare page, schema or source file says
it (quoted briefly); **proven-by-spike** means spike 0007 saw it on
`skeleton`; **inferred** is my reasoning, and says from what.

## Summary

| Source | What it keeps about a mail / an API request | Retention | Where | Control on our plan | Label |
| --- | --- | --- | --- | --- | --- |
| **Workers Logs, invocation logs** (`cf-worker-event`) | Mail: recipient (the log message), `rcptTo`, `mailFrom`, `rawSize`, outcome. API: method, URL with query string (`q`, `from=` in clear), request headers (client IP in `cf-connecting-ip`, `x-real-ip`; user agent), `request.cf` geo and ASN, response status. Redacts `Authorization`, cookies, ID-like URL parts, `Idempotency-Key`. No bodies | 7 days, Free and Paid | Global core data centres (no Metadata Boundary off Enterprise) | `invocation_logs: false`; `redact_query_string: true`; `head_sampling_rate`; `logs.enabled`/`persist: false`. No IP or header redaction setting. No delete | proven-by-docs + proven-by-spike |
| **Workers Logs, our console lines** (`cf-worker`) | What we log. With invocation logs on, each line also carries `$workers.event` (so `email.*` lines hold the sender and recipient) | 7 days | Same | Our code; the same switches. Whether `$workers.event` stays on our lines with invocation logs off is **undocumented** | proven-by-spike; the "off" case open |
| **Workers Traces** | Off today. If on: fetch root span holds `url.full` (with query), user agent, geo, ASN, three request headers; email span holds `cloudflare.email.from`, `.to`, `.size`; DO SQL spans hold `db.query.text` | 7 days | Global (same rule) | `traces.enabled` (default off), own `head_sampling_rate`, `persist`, `redact_query_string` | proven-by-docs |
| **Workers metrics** (`workersInvocationsAdaptive`) | Counts, status, CPU and wall time per script; no URL or IP among documented dimensions | 3 months | Not stated | None | proven-by-docs; "no IP" inferred |
| **Email Routing activity log / analytics** (`emailRoutingAdaptive`) | Per message: `from`, `to`, `subject`, `messageId`, `sessionId`, status, action, rule, SPF/DKIM/DMARC/ARC, spam flags, `errorDetail` | 31 days | Global (Metadata Boundary applies only on Enterprise) | None: no setting to turn off or shorten | proven-by-docs; "no control" from the API schema |
| **Zone HTTP analytics** (`httpRequestsAdaptive`, Security Analytics) | Each sampled request to the Custom Domain: client IP, path, user agent, country, ASN, status; query string likely | 31 days (non-Enterprise) | Global | None | proven-by-docs; query string inferred |
| **Security Events** (`firewallEventsAdaptive`) | Only requests a security feature acted on or flagged: client IP, path, **query**, user agent, ASN, country | 31 days | Global | None (only by having no rules fire) | proven-by-docs |
| **Workers Issues** | Each occurrence: error, stack, related logs and traces, "invocation and request details" | Occurrence details 7 days; the issue itself stays listed | Not stated | `issues.enabled` | proven-by-docs |
| **Logpush** (Workers Trace Events, HTTP requests) | Nothing unless a job is created. No Email Routing dataset exists | Ours to choose | Our destination | Not used | proven-by-docs |
| **`wrangler tail` / `cf observability tail` / Tail Workers** | Live stream only, nothing stored by Cloudflare | None | — | Not used | proven-by-docs |

**Key answers:**

1. **Workers Logs keeps everything for 7 days on every plan, worldwide, with
   no delete.** Since 2026-12-01 Free and Paid share the same seven-day
   default; Cloudflare "plans to add configurable retention periods of 30, 90,
   and 365 days", so retention can only grow, not shrink below 7 days (§1.3).
2. **There is no setting to redact the client IP, user agent or geo.** The
   documented redaction is a fixed heuristic, and the page warns: "Logs can
   retain client IP addresses in headers such as `cf-connecting-ip`" (§1.2).
   The only ways to stop storing them are to turn invocation logs off, sample
   them, or stop persisting logs.
3. **`redact_query_string` removes the whole query string from URLs in logs
   and traces.** It is in the Wrangler schema, the API schema and the
   changelog, but on no docs page (§1.4).
4. **Turning invocation logs off silences `email-slo` and
   `provisioning-failures`.** Both read only `cf-worker-event` rows. With none,
   `email-slo` reads 100 and `provisioning-failures` reads 0, every time, so
   neither can fire (§1.6). Workers Issues would still see failed invocations,
   because "Issues detection does not require Workers Logs". Our custom lines
   would probably still be stored, but whether they keep `$workers.event` (the
   sender and recipient) with invocation logs off is not documented.
5. **Head sampling is the wrong lever.** It drops whole invocations with
   every line they wrote, on every handler. Monitors count only what was kept:
   `> 0` alerts miss failures and the heartbeat raises false alarms (§1.7).
6. **Outside Workers Logs, three stores we cannot switch off keep personal
   data for 31 days:**
   - Email Routing analytics: sender, recipient, **subject**, message ID;
   - zone HTTP analytics: client IP and path of each sampled API request;
   - Security Events: IP, path and query of any request a security rule acted
     on or flagged.

   data-protection.md lists only the first of these (§4, §5).

## 1. Workers Logs

### 1.1 What is stored

- **Logs include invocation logs, custom logs, errors and uncaught
  exceptions.** "Logs include invocation logs, custom logs, errors, and
  uncaught exceptions." **proven-by-docs**
  ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)).
- **One invocation log per invocation, on every handler**, tagged
  `cf-worker-event`. "Each Workers invocation returns a single invocation log
  that contains details such as the Request, Response, and related metadata."
  Its message is `<Email Recipient>` for `email`, `<Method> <URL>` for
  `fetch`, the queue name, the cron schedule, the RPC method, and so on.
  **proven-by-docs** (same page, "Invocation Logs").
- **Fields on every invocation log:** `$workers.scriptName`,
  `scriptVersion.id`, `eventType`, `entrypoint`, `executionModel`,
  `outcome` ("such as `ok`, `exception`, `exceededCpu`, or `canceled`"),
  `cpuTimeMs`, `wallTimeMs`, `event` ("Details of the event that triggered
  the invocation"), and `$metadata.requestId` ("shared by the invocation log
  and the console logs and exceptions from the same invocation"), `traceId`,
  `rayId`. **proven-by-docs** (same page, "Invocation log fields").
- **A `fetch` invocation log** holds `request.url` "including any query
  string, after redaction", `request.method`, `request.headers`, selected
  `request.cf` properties, `path` and `search` (the parsed query), and
  `response.status`. "Invocation logs do not include request bodies, response
  headers, or response bodies." **proven-by-docs** (same page, "Fetch request
  data").
  - On `skeleton` this meant the client IP (`cf-connecting-ip`, `x-real-ip`),
    `user-agent`, geo and ASN, and `q` in clear in both `request.url` and
    `search.q`. **proven-by-spike** (0007, question 1).
- **An `email` invocation log** holds the recipient as its message. The page
  does not list the email `$workers.event` fields. On `skeleton` they were
  `rcptTo`, `mailFrom` (the envelope sender) and `rawSize`.
  **proven-by-spike**; the docs give the recipient only.
- **`$workers.event` on our own lines.** With invocation logs on, every
  `console.*` line of an `email()` invocation carried the same
  `$workers.event`, so our `email.*` lines carry the sender even though our
  code never logs it (ADR 0011). **proven-by-spike**. The docs list
  `$workers.event` among the *invocation log* fields only, so this attachment
  is not documented.
- **Size cap:** 256 KB per log, truncated beyond; 5 billion logs per account
  per day, then a 1 % head sample for the rest of the day.
  **proven-by-docs** ("Limits").

### 1.2 Redaction

- **What is redacted, by fixed rules:** header values when the name is
  `cookie`/`set-cookie` or contains `auth`, `jwt`, `key`, `secret` or
  `token`; URL parts that look like IDs or card numbers (the Tail Workers
  patterns: hex of 32+ digits, base-64-like runs of 21+ characters); query
  values whose parameter name contains `auth`, `jwt`, `key`, `pass`, `pwd`,
  `secret` or `token`; user and password in the URL. **proven-by-docs**
  ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/),
  [Tail handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/)).
- **What is not:** "Redaction uses heuristic rules. Logs can retain client IP
  addresses in headers such as `cf-connecting-ip`, and query parameter values
  that the rules do not match." So `q` and `from` stay. **proven-by-docs**.
- **No setting changes these rules.** The API's `script-settings` schema
  lists every observability property: `enabled`, `head_sampling_rate`,
  `issues.enabled`, `logs.{enabled, head_sampling_rate, invocation_logs,
  persist, destinations}`, `redact_query_string`, `traces.{enabled,
  head_sampling_rate, persist, destinations, propagation_policy}`. None
  redacts headers or IPs. **proven-by-docs** (OpenAPI schema,
  `PATCH /accounts/{account_id}/workers/scripts/{script_name}/script-settings`).

### 1.3 Retention, location, deletion

- **Retention: 7 days, the same on Free and Paid.** The Workers Logs limits
  table: "Maximum log retention period: 7 Days". The datasets page: Workers
  "Default retention 7 days". Pricing: Free has "Seven days of retention";
  on Paid "Logs and traces in the shared allowance are kept for seven days by
  default. Cloudflare plans to add configurable retention periods of 30, 90,
  and 365 days." **proven-by-docs**
  ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#limits),
  [datasets](https://developers.cloudflare.com/observability/logs/datasets/),
  [pricing](https://developers.cloudflare.com/observability/pricing/#storage)).
  - **We cannot shorten it.** The planned options are all longer.
    **inferred** from the pricing page, which names no shorter period, and
    from the API schema, which has no retention field.
- **Location:** "Cloudflare-stored Workers Logs, including invocation logs,
  follow your account's Customer Metadata Boundary setting when one is
  configured. If no boundary is configured, logs may be stored in
  Cloudflare's core data centers globally." **proven-by-docs**
  ([Workers Logs, Data location](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#data-location)).
  The Data Localization Suite is an "Enterprise-only paid add-on"
  ([DLS](https://developers.cloudflare.com/data-localization/)). So on our
  plan Workers Logs are stored worldwide. **proven-by-docs**.
- **No delete.** The API has these telemetry endpoints only: `keys`, `query`,
  `values`, `live-tail`. There is no delete, and no page describes one.
  **inferred** from the OpenAPI path list (`/accounts/{account_id}/workers/observability/telemetry/*`).
- **Cost:** shared allowance, 50 GB ingestion and 10 GB-month storage per
  billing cycle on Paid, then $0.25/GB and $0.10/GB-month. Sampling "can
  reduce billable usage". **proven-by-docs**
  ([pricing](https://developers.cloudflare.com/observability/pricing/)).

### 1.4 `redact_query_string`

- **What it does:** "Whether query strings are removed from request URLs in
  logs and traces", default `false`. **proven-by-docs**
  (Wrangler config type, `environment.ts` at `d45921e`; the same text in the
  OpenAPI `script-settings` schema).
- **Where it is announced:** `@cloudflare/workers-utils` 0.35.0, PR #15379
  ("Add query string redaction to Workers observability configuration",
  merged 2026-09-01): "Set `observability.redact_query_string` … to remove
  query strings from request URLs in logs and traces." **proven-by-docs**
  (workers-sdk CHANGELOG). It is **not** on the Workers Logs page or the
  Wrangler configuration page, and has no developers.cloudflare.com
  changelog entry. **proven-by-docs** (searched the
  `cloudflare/cloudflare-docs` source on 2026-12-09: no match).
- **On `skeleton`** it removed the whole query from `request.url`, the
  message and `search`, from the next request. **proven-by-spike**.
- **In the OTel export path** (workerd), it cuts the query and fragment from
  `url.full` and omits `url.query`. **proven-by-docs** (`rules.rs`,
  `add_url_attributes`). This is the export code, not the stored Workers
  Logs pipeline, which is not open source.
- **What it does not touch:** the client IP, headers, geo, the `email`
  event, and zone HTTP analytics (§5). **inferred** from its description
  ("request URLs") and from the spike, where only the URL changed.

### 1.5 The other switches

| Setting | Effect | Label |
| --- | --- | --- |
| `observability.enabled` | "Shorthand for `logs.enabled`. When set to `true` on a Worker, logs for the Worker are persisted." Default `true` for new Workers | proven-by-docs ([Wrangler config](https://developers.cloudflare.com/workers/wrangler/configuration/#observability)) |
| `logs.invocation_logs` | "Set to false to disable invocation logs" | proven-by-docs (`environment.ts`; [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs)) |
| `logs.persist` | "If logs should be persisted to the Cloudflare observability platform where they can be queried in the dashboard", default `true`. Meant for export-only setups (`destinations`) | proven-by-docs (`environment.ts`) |
| `head_sampling_rate` and `logs.head_sampling_rate` | 0–1, default 1. "All logs within the context of the request are collected" for a sampled request. Traces have their own `traces.head_sampling_rate` | proven-by-docs ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#head-based-sampling), [Traces](https://developers.cloudflare.com/workers/observability/traces/#sampling)) |
| Per-handler sampling or per-handler invocation logs | Not offered: every setting above is per Worker | inferred from the schema |

### 1.6 Invocation logs off: what stays, what the Monitors lose

**What stays (custom logs).** The setting is described as turning off
*invocation* logs only. `logs.enabled` keeps persisting the Worker's logs, and
custom logs, errors and uncaught exceptions are listed as kinds of their own.
So our `console.*` lines would still be stored and queryable. **inferred**
from the Workers Logs page and the config comment; no page says it outright.

**Unknown: what our lines carry then.**

- `$workers.event` (sender, recipient, IP, URL) is documented as an
  invocation-log field, but the spike saw it on our lines too.
- Whether it stays on our lines without the invocation log is not
  documented.
- The same holds for `$workers.outcome` on our lines.

**Open: live check needed.** If `$workers.event` stays, turning invocation
logs off removes the IP and URL rows but leaves the envelope sender on every
`email.*` line.

**What the two Monitors lose.** `alerts.ts` builds both on
`logType = 'cf-worker-event'`:

| Monitor | Query today | With invocation logs off |
| --- | --- | --- |
| `email-slo` | `if(count() = 0, 100, intDiv(100 * countIf(level != 'error'), count()))` over `cf-worker-event` rows with `invocationType = 'email'` | No rows, so it always reads 100 and never fires. The CPU kill of spike 0007 (`exceededCpu`) would go unseen by Monitors |
| `provisioning-failures` | `COUNT(*)` over `cf-worker-event` rows with `$workers.entrypoint = 'ProvisioningEntrypoint'` and `$workers.outcome != 'ok'` | Always 0, so it never fires. This is the #57 case ("left no log line in the skeleton Worker"): only the invocation log saw it |

That follows from the SQL alone. **inferred** (certain given the query: an
ungrouped `COUNT` over no rows reads 0, proven-by-spike).

The other three Monitors read our own events (`attributes['event']`) and
keep working, if custom logs stay as inferred above.

**Does a failing Worker still leave a row?**

- Uncaught exceptions are a log kind of their own. **proven-by-docs**.
- On `skeleton`, the CPU kill also wrote an
  `Error: Worker exceeded CPU time limit.` log. **proven-by-spike**.
- Whether these rows survive with invocation logs off is not documented, and
  neither is their `logType`. **Open: live check needed.**
- A platform failure before our code runs (#57) writes no line of ours.
  Without the invocation log, nothing in Workers Logs would record it.
  **inferred** from spike 0007 ("Outside the plan").

**What would still alert.** "Issues detection does not require Workers Logs
or tracing", and it detects "failed invocations". **proven-by-docs**
([Investigate issues](https://developers.cloudflare.com/workers/observability/issues/investigate/#detected-failures)).
The Issues automation (threshold 1) would therefore still email a CPU-killed
`email()` (spike 0007 saw that kill as an Issues occurrence) and probably a
failed provisioning call. An SLO, though, needs the denominator, which only
the invocation logs give. The fallback, `events.workersInvocations`, never
drove a Monitor on `skeleton` (#72). **inferred**.

### 1.7 Head sampling and the Monitors

- **Monitors see only what was kept.** "Log-query alerts evaluate retained
  data. Head-based sampling can omit individual warnings, so choose a
  sampling rate appropriate for the events you monitor." **proven-by-docs**
  ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#alert-on-warning-queries-with-monitors)).
- **Counts are not scaled back up.** The SQL API weights `COUNT` for its own
  adaptive sampling ([SQL API datasets](https://developers.cloudflare.com/analytics/sql-api/datasets/)).
  Head-sampled invocations are never ingested ("Events that Cloudflare drops
  do not count", [pricing](https://developers.cloudflare.com/observability/pricing/#ingestion)),
  so they leave nothing to weight. **inferred**.
- **Cost per Monitor at a rate r:**
  - `ingest-trouble` and `provisioning-failures` (`> 0`): each failure is
    caught only with probability r.
  - `heartbeat` (`scheduled.completed` `< 0.02` over 45 m): fires falsely
    whenever all three cron runs in the window are dropped, about (1−r)³.
  - `email-slo`: the ratio holds on average, but over a 15 m window a few
    errors swing it.
  - `auth-failures`: the anomaly baseline scales down, but the minimum of 50
    is a raw count, so it fires later.

  **inferred** from the queries in `alerts.ts`.
- **Sampling saves nothing we need to save.** The spike measured about
  12.5 GB a month at the planned volume, inside the 50 GB included.
  **inferred** from spike 0007 (question 4).

## 2. Workers Traces

- **Off by default, and off here.** "You can configure tracing by setting
  `observability.traces.enabled = true`"; `observability.enabled` "will not
  enable tracing by default, and will only enable logs". **proven-by-docs**
  ([Traces](https://developers.cloudflare.com/workers/observability/traces/)).
  `alchemy.run.ts` sets no `traces`.
- **It may come on later:** "In the future, Cloudflare plans to enable
  automatic tracing in addition to logs when you set
  `observability.enabled = true` … An updated `compatibility_date` will be
  required for this change to take effect." **proven-by-docs** (same page).
  So a future compatibility-date bump could start storing traces unless
  `traces.enabled: false` is set explicitly. **inferred**.
- **What spans hold** ([Spans and attributes](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/)),
  **proven-by-docs**:
  - Fetch handler root: `url.full`, `url.path`, `http.request.method`, three
    request headers (`accept`, `accept-encoding`, `accept-language`),
    `user_agent.*`, `geo.*` (country, locality, region), `cloudflare.asn`.
    No client-IP attribute is listed.
  - Email handler: `cloudflare.email.from`, `cloudflare.email.to`,
    `cloudflare.email.size`.
  - Durable Object SQL and D1: `db.query.text`. No `sql.exec` call in
    `src/` interpolates a value into the statement (they bind parameters),
    so values would not appear. **inferred**: the attribute is the
    statement text.
  - The list is beta and "subject to change".
- **Retention and location:** "Workers traces have seven-day retention";
  stored worldwide without a Metadata Boundary. **proven-by-docs** (Traces,
  "Limits and pricing", "Data location").
- **Controls:** `traces.enabled`, its own `head_sampling_rate` ("If you have
  `head_sampling_rate` configured for logs, you can also create a separate
  rate for traces"), `persist: false` for export only, and
  `redact_query_string` ("logs and traces"). **proven-by-docs**.
- **Zone-level Cloudflare Traces** is a separate, per-domain product. It
  captures "URLs and query strings" but not header values. It is turned on
  per domain, and we have not turned it on. **proven-by-docs**
  ([Cloudflare Traces](https://developers.cloudflare.com/observability/traces/)).

## 3. Workers metrics and analytics

- **Dashboard metrics and `workersInvocationsAdaptive`:** requests, errors,
  subrequests, CPU and wall time quantiles, by `scriptName`, `status` and
  `datetime`. **proven-by-docs**
  ([Querying Workers metrics](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/),
  [metrics and analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)).
- **Retention:** "Worker metrics can be inspected for up to three months in
  the past"; zone Workers analytics "within the last 30 days".
  **proven-by-docs** (same page, "Metrics retention", "Zone analytics").
- **No URL, IP or address** among the documented dimensions. **inferred**:
  the docs show only these dimensions, and the full schema needs
  introspection.
- **Control:** none. Not personal data on its face, so none needed.

## 4. Email Routing activity log and analytics

- **Fields:** `emailRoutingAdaptive` holds per event `from`, `to`, `subject`,
  `messageId`, `sessionId`, `errorDetail`, `ruleMatched`, plus `status`,
  `eventType`, `action`, `arc`, `dkim`, `dmarc`, `spf`, `isSpam`, `isNDR`,
  `isLastEvent`. **proven-by-docs**
  ([metrics and analytics](https://developers.cloudflare.com/email-service/observability/metrics-analytics/#email-routing-dimensions)).
  The dashboard Activity log "surfaces the same per-event data" and lets you
  expand SPF, DKIM and DMARC results. **proven-by-docs**
  ([activity log](https://developers.cloudflare.com/email-service/observability/logs/)).
- **Retention: 31 days.** "Metrics can be queried (and are retained) for the
  past 31 days"; "All five datasets retain metrics for 31 days". The
  dashboard filter reaches 30 days. **proven-by-docs** (same pages).
- **Statuses for our Worker route.** The docs list `Handled` ("Email
  processed by a Worker handler"). On `skeleton`, mail our Worker accepted
  showed as `dropped`, and a CPU-killed one as `deliveryFailed`.
  **proven-by-docs** and **proven-by-spike**.
- **Message content:** message preview (HTML, headers, raw, about 7 days) is
  documented for *sent* mail only ("For sent emails"). **proven-by-docs**.
  Nothing says Email Routing stores inbound bodies. **inferred** from that
  silence; see Open questions.
- **Location:** the compatibility table marks Email Routing ✅ for the
  Customer Metadata Boundary. Without the boundary (Enterprise only), "logs
  may be stored in Cloudflare's core data centers globally".
  **proven-by-docs**
  ([compatibility](https://developers.cloudflare.com/data-localization/compatibility/),
  [CMB](https://developers.cloudflare.com/data-localization/metadata-boundary/)).
- **Control: none.** The zone Email Routing settings accept only `enabled`,
  `skip_wizard` and `support_subaddress`. No endpoint configures analytics,
  sampling or retention. **proven-by-docs** (OpenAPI, `PATCH
  /zones/{zone_id}/email/routing` and the full `/email/routing*` path list).
  The data-protection note's "Not configurable; disclose" stands.
- **SQL `logs.emails`** (Email Routing and Sending outcomes per message,
  used by no Monitor of ours) is in the SQL API catalog. No page documents
  it. **proven-by-spike**; its fields and retention are open.
- **DMARC reports** go to the addresses in the sending domain's DMARC
  record, not to us as receivers. They are not a Cloudflare store about our
  inbound mail. **inferred**; not researched further.

## 5. Zone HTTP traffic for the Custom Domain

The agent API is served on a Workers Custom Domain in our zone, so its
requests are the zone's HTTP traffic. Security Analytics "displays
information about all incoming HTTP requests for your domain", excluding only
Workers subrequests. **proven-by-docs**
([Security Analytics](https://developers.cloudflare.com/waf/analytics/security-analytics/)).
Mail never passes through it (SMTP is not HTTP). **inferred**.

- **`httpRequestsAdaptive` / `httpRequestsAdaptiveGroups`** (Security
  Analytics, and the Logs "HTTP requests" sampled dataset):
  - Holds `clientRequestPath` ("All plans"), user agent and status, and
    Security Analytics filters by "Source IP". **proven-by-docs**
    ([AI Crawl Control GraphQL](https://developers.cloudflare.com/ai-crawl-control/reference/graphql-api/),
    [Security Analytics](https://developers.cloudflare.com/waf/analytics/security-analytics/)).
  - Whether a query-string field is exposed on our plan is not documented
    for this dataset. **inferred** likely, since the firewall dataset has
    one; see Open questions.
  - Sampled ("Results can omit individual events"). **proven-by-docs**
    ([datasets](https://developers.cloudflare.com/observability/logs/datasets/#sampled-analytics-datasets)).
- **Retention:** "Adaptive datasets … retain at least 31 days of data on
  every plan". Security Analytics is 31 days on Free, Pro and Business, and
  90 on Enterprise. **proven-by-docs**
  ([GraphQL limits](https://developers.cloudflare.com/analytics/graphql-api/limits/),
  [Security Analytics](https://developers.cloudflare.com/waf/analytics/security-analytics/#query-using-graphql)).
- **Security Events (`firewallEventsAdaptive`):** only requests that a
  security feature actioned or flagged (for example a WAF rule, rate limit or
  Browser Integrity Check). Fields include `clientIP`, `clientRequestPath`,
  `clientRequestQuery`, `userAgent`, `clientAsn`, `clientCountryName`;
  retention 31 days on all plans. **proven-by-docs**
  ([Security Events](https://developers.cloudflare.com/waf/analytics/security-events/),
  [Querying firewall events](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-firewall-events/)).
  The Logs datasets page lists the firewall dataset for "Pro, Business, and
  Enterprise", while the GraphQL limits page lists `firewallEventsAdaptive`
  on all plans. The docs disagree; either way, it holds data whenever a rule
  fires.
- **Location:** traffic metadata ("request URLs, timestamps, and firewall
  events") is what the Metadata Boundary keeps in region; without it,
  worldwide. **proven-by-docs**
  ([CMB](https://developers.cloudflare.com/data-localization/metadata-boundary/)).
- **Control:** none on our plan. Unsampled HTTP logs need the paid Log
  Explorer add-on, which we do not have. **proven-by-docs** (datasets page).
- **What this means for `q`:** even with `redact_query_string`, the search
  text can sit for 31 days in Security Events whenever a security rule acts
  on or flags a search request, and possibly in `httpRequestsAdaptive`.
  **inferred**.

## 6. Logpush

- **Workers Trace Events Logpush** exports "metadata about requests and
  responses, unstructured `console.log()` messages and any uncaught
  exceptions", on Workers Paid, per Worker with `logpush = true`, priced per
  request (10 M a month included). **proven-by-docs**
  ([Workers Logpush](https://developers.cloudflare.com/workers/observability/logs/logpush/),
  [Logpush pricing](https://developers.cloudflare.com/logs/logpush/pricing/#workers-logpush)).
- **Zone datasets** (`http_requests`, `firewall_events`, …) are now
  self-service on Free, Pro and Business, priced per GB. **proven-by-docs**
  ([Logpush pricing](https://developers.cloudflare.com/logs/logpush/pricing/)).
- **No Email Routing dataset exists** in the Logpush dataset list.
  **proven-by-docs** ([logs llms.txt](https://developers.cloudflare.com/logs/llms.txt)
  dataset index; `email_security_*` are a different product).
- **We need none of it.** Logpush copies data out; it does not reduce what
  Cloudflare keeps. **inferred**.

## 7. Workers Issues

- **What an occurrence holds:** "The detected error and a stack trace …
  Logs and traces related to the failure … The Worker version … Invocation
  and request details … Application context attached to the active trace
  span." **proven-by-docs**
  ([Investigate issues](https://developers.cloudflare.com/workers/observability/issues/investigate/)).
  For a `fetch` failure, "request details" presumably includes the URL and
  so `q`. **inferred**.
- **Retention:** "Occurrence details are available for seven days. Issues
  remain listed after their occurrences expire." The Logs dataset
  `real-time-issues` has a 7-day default retention. **proven-by-docs**
  (same page, "Retention";
  [datasets](https://developers.cloudflare.com/observability/logs/datasets/)).
  - The issue itself (title, counts) has no stated end. On `skeleton`,
    titles came from the logged line's shape or the event name. **inferred**
    from spike 0007, question 6. Our events never carry addresses (ADR 0011),
    so the titles should not either.
- **Independent of Workers Logs:** "Issues detection does not require
  Workers Logs or tracing." **proven-by-docs**.
- **Control:** `observability.issues.enabled`; free in beta.
  **proven-by-docs**
  ([Issues](https://developers.cloudflare.com/workers/observability/issues/)).

## 8. Live tails and Tail Workers

- **`wrangler tail`, the dashboard live view, `cf observability tail`** show
  invocation logs, custom logs and exceptions live. "Real-time logs does not
  store Workers Logs." It may sample under load. **proven-by-docs**
  ([Real-time logs](https://developers.cloudflare.com/workers/observability/logs/real-time-logs/#limits)).
- **Tail Workers** receive the same events in our own code. Headers and URL
  are "redacted by default" with the same heuristics, and `getUnredacted()`
  is available. They are on Paid, billed by CPU time. Cloudflare stores
  nothing beyond what the Tail Worker itself writes. **proven-by-docs**
  ([Tail Workers](https://developers.cloudflare.com/workers/observability/logs/tail-workers/),
  [Tail handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/)).
  We use none.

## What this changes

**Against [data-protection.md](data-protection.md):**

- **Confirmed:**
  - Workers Logs: 7 days, worldwide without a Metadata Boundary, no delete
    (§1.3).
  - Email Routing analytics: 31 days with sender, recipient, subject and
    message ID (§4). The doc URL moved to
    `email-service/observability/metrics-analytics/`.
- **Corrections and additions:**
  - **Retention is the same on Free and Paid** and can only grow; Cloudflare
    plans longer options, none shorter.
  - **Email Routing analytics also keeps** authentication results,
    `sessionId` and `errorDetail`, and cannot be turned off or shortened
    (API schema).
  - **Add to the inventory (§1, "Outside our code, at Cloudflare"):**
    - zone HTTP analytics: client IP, path, user agent and geo of each
      sampled API request, 31 days;
    - Security Events: IP, path and query of flagged requests, 31 days;
    - Issues occurrences: request details, 7 days.

    None of these can be turned off on our plan. Disclose them as Workers
    Logs is disclosed.
  - **Add to the deletion gaps (§3.3, point 4):** Cloudflare-side copies now
    run to 31 days for the zone HTTP analytics as well as Email Routing.

**Against [ADR 0011](../adr/0011-observability-logs-and-alerts.md):**

- **Keep invocation logs on.** ADR 0011's "Considered" line understates the
  cost. Turning them off silences `email-slo` and `provisioning-failures`
  outright, and loses the only trace of failures outside our code (#57).
  Issues would still email single failed invocations, but nothing measures
  the SLO. The privacy gain is also uncertain: if `$workers.event` stays on
  our own lines, the envelope sender is still stored.
- **Do not use head sampling for privacy.** It drops whole invocations, our
  events with them. That makes every Monitor probabilistic and gives the
  heartbeat false alarms. Leave `head_sampling_rate` at 1.
- **`redactQueryString: true` is the right lever for `q` and `from=`**, and
  the cheapest:
  - It costs no Monitor: none reads the URL.
  - It loses only the feed's `limit`/`cursor` and the filters from logs.
    Those were already redacted when ID-like.
  - It does not remove the client IP, user agent or geo. Nothing on our plan
    does, short of losing the invocation logs.
  - Whether to flip it now, rather than as the lawyer's fallback, is a
    decision for ADR 0010/0011. It is a one-line change per stage
    (`stages.ts`).
- **If the IP must go:** the only lever is per Worker. One option is to move
  the agent HTTP API into its own Worker with `invocation_logs: false` and
  `redact_query_string: true`, and leave `email()`, provisioning RPC,
  queues, cron and the Workflow in this one. The two Monitors and the
  outcomes they need would keep working. **inferred**; a design option, not
  researched.
- **Pin traces off.** Set `traces: { enabled: false }` explicitly. Alchemy
  beta.87 leaves traces off by default (`Worker.d.ts`: "Traces are off by
  default"), but Cloudflare says a future compatibility date will turn
  tracing on with `observability.enabled`. Email spans would then store `email.from` and
  `email.to` for another 7 days.

## Open questions (only a live check can settle them)

1. With `invocation_logs: false`, do our `console.*` lines in an `email()` or
   `fetch` invocation still carry `$workers.event` (`mailFrom`, `rcptTo`,
   headers, IP) and `$workers.outcome`? This decides whether turning them off
   removes the sender from logs at all.
2. With `invocation_logs: false`, is an uncaught exception or an `exceededCpu`
   kill still written as a row, and with which `logType` and `level`? A
   Monitor could then count those instead of `cf-worker-event`.
3. Does `head_sampling_rate` also sample Issues detection, or only Workers
   Logs?
4. Which fields does `httpRequestsAdaptive` expose on our zone plan (query
   string? full client IP?), by GraphQL introspection with an Analytics Read
   token.
5. What does `logs.emails` hold (subject? sender?), and for how long?
6. Does Email Routing keep inbound message bodies anywhere (for example for
   a `deliveryFailed` retry), and for how long? No page says.
7. Does `redact_query_string` also apply to Issues occurrences ("request
   details")?
