# Spike 0007 — Observability on the platform

**Status:** done (2026-12-08); changes undone (see Teardown). Research order
step 10 (feature 13).

Built on the reading-only note
[audit-and-observability.md](../research/audit-and-observability.md). Its
"Open for a spike" list is the source of the questions below.

## Goal

The note answers the step from the docs, with gaps the docs leave open. This
spike settles them before the Operations unit is grilled:

- what the platform's own invocation logs record about our requests;
- whether Monitors can read our log events and the `email()` outcomes;
- what our events cost in bytes;
- how a killed `email()` shows up.

**No product code changes on `main`.** Probe code lives in
`spikes/observability/` and is thrown away. The decisions go to the grilling.

## Questions to answer

1. **Invocation log contents.** Does a `fetch` invocation log in Workers Logs
   record request headers? Is `Authorization: Bearer bnqai_…` redacted, as
   Tail Workers redact by default? Is the URL recorded with its query string
   (`/v1/inboxes/:id/search?q=…`)? What does an `email` invocation log hold
   besides the recipient?
2. **SQL API catalog.** Does introspection
   (`GET /client/v4/analytics/sql/introspection`, Account Analytics Read)
   list `logs.workersLogs`? Which column or attribute holds our `event`,
   `level` and `$workers.outcome`? Is any Workers invocation, queue or
   Durable Object dataset available to Monitors?
3. **A Monitor end to end.** A threshold Monitor on a test event at
   1-minute interval fires and reaches an email destination. Does a `COUNT`
   over an empty window return `0`, or no row (which cannot trigger, per the
   Monitors page)? That decides whether a heartbeat `< 1` works.
4. **Event sizes.** Bytes ingested for one accepted mail (all events) and
   for one agent read, from the Workers Logs query API statistics.
5. **A killed `email()`.** For a handler that burns CPU past its limit, what
   does `$workers.outcome` say (`exceededCpu` or `exception`)? What is the
   Email Routing status of the same delivery in `emailRoutingAdaptiveGroups`
   (`Error`?)?
6. **Issues.** Does `observability.issues.enabled` from Alchemy beta.87
   apply? Do `console.error(JSON.stringify(…))` lines from the Worker and
   from a DO alarm both register as occurrences? Is an automation with
   threshold 1 delivered to an email destination?

## What it changes

The `skeleton` stack on `quickcloud.dev` is already running (feature 14).
Use it rather than deploying a second stack.

| Where | Change | Undo |
| --- | --- | --- |
| Worker `skeleton` | A temporary deploy with `observability.issues.enabled` and a probe route or env flag that logs a test event at error level (questions 3, 6); question 5's CPU burn only on a probe address | Redeploy `main` (`alchemy deploy --stage skeleton`) |
| Notifications | One Monitor (`CustomAlert`) and one Issues automation, both to one email address | Deleted with the stack change or through the API; checked by listing policies |
| Mail | About 10 self-sent test messages (`scripts/send-test-mail.mjs`), one to the CPU-burn probe address | Stored in the test inbox; deleted with it later |
| Agent API | A few authenticated requests with the existing smoke scripts, including one search with a marker string in `q` | Smoke credentials revoked after |

Nothing on `bnq.pt` or `banquinha.pt`. No DNS changes. Cost: within the
Paid allowances (a few MB of logs, a handful of SQL API queries).

## Credentials

A token minted with `scripts/mint-token.mjs` (hours, not days), into Sigillo
`dev`, following
[cloudflare-credentials.md](../agents/cloudflare-credentials.md). It needs:

- the permissions of the 2026-12-08 test deploy (feature 14);
- **Notifications Write**, for the Monitor;
- **Account Analytics Read**, for the SQL API and introspection.

Revoked at the end. Account and zone ids come from the environment, and none
is written into the repo.

## Done when

- Every question has an answer with evidence in a **Findings** section here.
- The research note's "Open for a spike" items are marked answered. Its
  recommendations (log levels, Monitors, what logs may carry, decision 5 on
  search terms) are confirmed or corrected.
- The Monitor, the automation and the probe code are removed, `main` is
  redeployed to `skeleton`, and the token is revoked.

## Needs from you

- **Go-ahead** for using the running `skeleton` stack and creating one
  Monitor and one Issues automation.
- The email address for test notifications. (Not needed in the end:
  notifications went to the spike inbox `spike0007-obs@` on the test zone
  and were read through the agent API.)

## Findings

Run on 2026-12-08 against the running `skeleton` stack (probe deploys
15:06–15:22 UTC). The probe code and the throwaway `alchemy.run.ts` change
are in [`spikes/observability/`](../../spikes/observability/). Evidence came
from three places: the Workers Logs telemetry query API (raw events), the
SQL API, and the spike inbox itself, where Cloudflare's notification emails
were delivered and read through the agent API.

| # | Question | Answer |
| --- | --- | --- |
| 1 | Invocation log contents | **`Authorization` is redacted** (value `********`, 72 of 72 requests). **The query string is kept, `q` in clear** (`…/search?q=pelican`, also parsed into `$workers.event.request.search.q`). ID-like path segments, the feed `cursor` and the `Idempotency-Key` value become `REDACTED`. Also logged on every `fetch`: the client IP (`cf-connecting-ip`, `x-real-ip`), `user-agent`, and geo and ASN fields from `request.cf`. **An `email` invocation log holds the recipient *and the envelope sender*** (`$workers.event.rcptTo`, `mailFrom`, `rawSize`). `$workers.event` is attached to every console log of that invocation too, so each of our `email.*` lines carries the sender. The Workers Logs page now documents these rules (header names containing `auth`, `jwt`, `key`, `secret`, `token`; query parameters named like `auth`, `key`, `pass`, `token`), and warns that IPs and other query values stay. **A Worker setting `observability.redact_query_string` exists** (off on `skeleton`; **turning it on removed the whole query string** from `request.url`, the message and `search`, on the next request) |
| 2 | SQL API catalog | **`logs.workersLogs` is listed** (adaptive sampling). Columns: `level`, `invocationType`, `logType` (`cf-worker` = our console lines, `cf-worker-event` = invocation logs), `message`, `url` (already redacted), `httpStatus`, `cpuTimeMs`, `wallTimeMs`, **`eventSizeBytes`**, `scriptName`. Our JSON fields and the platform's `$workers.*` keys are in `attributes`: `attributes['event']`, `attributes['$workers.outcome']`. `level` is `error` or `warn` for `console.error`/`console.warn`, and **empty for `console.log`**. **Monitor-usable datasets beyond logs:** `events.workersInvocations` (`status`, `invocationType`, CPU, wall time), **`events.queuesMessages`** (`actionType`, `outcome`, `backlogCount`, `lagTimeMs`, per `queueId`), `events.durableObjectsInvocations` (`status`), **`logs.emails`** (Email Routing and Sending outcomes per message), `logs.issues`, `events.workflows`, `states.queuesConsumerMetrics`. Short windows read unsampled (`sampleInterval` 1, 696 rows = telemetry API's 696 events); a 7-day query came back at `sampleInterval` 10, so `COUNT` is weighted and rare events can vanish from long windows. `MAX` is refused on sampled datasets (`APPROX_MAX`) |
| 3 | A Monitor end to end | **Works end to end, by email, declared in Alchemy** (`CustomAlert`, SQL on `logs.workersLogs` with `attributes['event']`, threshold, 5 m window, every 1 m). **An ungrouped `COUNT` over an empty window returns one row with `0`** (SQL API, several datasets); with `GROUP BY` it returns no rows. So **a heartbeat `< 1` works**: it fired with `triggered_result` `0` and its email arrived. Then, with the trigger changed to `> 0` and three test events, it fired again. **The value a Monitor compares is a per-minute rate, not the window's count:** three events in the 5 m window gave `0.6` (one observation, consistent with count ÷ window minutes; the Monitors page does not say this). So the note's heartbeat (`scheduled.completed` count `< 1` in 45 m) **would fire even when the cron runs** (three runs in 45 m read as `0.067`); it must be `< 0.02` (one run in 45 m reads `0.022`). `> 0` triggers are unaffected. **Latency is minutes:** the first alert started 5 m 17 s after the Monitor was created (one full window), and each notification went out about 3 m 20 s after its alert started; event to inbox was about 5 m 50 s. A resolve email (`[Resolved] …`) is sent too. The email holds the trigger (`0 < 1`) and a dashboard link, no data |
| 4 | Event sizes | **One accepted mail: 7 events, 5,453 bytes** (`email` invocation 870, `email.accepted` 925, ingest DO RPC 784, `consume.parsed` 641, store DO RPC 770, `queue` invocation 724, `consume.stored` 739). **One agent read: 1 event, 3.6–3.7 KB** (the `fetch` invocation log: 3,600 list, 3,654 read, 3,672 search; DO calls from `fetch` add no invocation log). Most of a `fetch` log is `request.cf` and headers. A probe `HEAD /.env` from a scanner costs the same 3 KB |
| 5 | A killed `email()` | **`$workers.outcome` = `exceededCpu`** (level `error`, plus an `Error: Worker exceeded CPU time limit.` log). The same invocation is **`exceededResources`** in `events.workersInvocations.status`, and an `exception` issue in Issues. **It was killed at 2,010 ms CPU** (wall 2,331 ms), not 30 s; the stack sets no `limits`. Email Routing (`emailRoutingAdaptive`, and `logs.emails`) records **`deliveryFailed`** with `upstream (worker:…) temporary error: worker script exceeded CPU allocation`; the sender (`emailSendingAdaptive`) got **`421 4.3.0`** and retried after 31 s, 103 s, … Mail the Worker accepts shows as **`dropped`** in Email Routing, not `Handled` |
| 6 | Issues | **`observability.issues.enabled` from Alchemy beta.87 applies** (`script-settings` shows `issues.enabled: true`). **Both `console.error` lines registered** (Worker `fetch` and DO `alarm()`), as did the CPU kill. **The automation reached the email destination**: an `IssueAutomation` (threshold 1) pointing at a `NotificationPolicy` of type `workers_observability_real_time_issue` with an email mechanism; the mail arrived about 10 s after detection, from `noreply@notify.cloudflare.com`, and holds type, count and a dashboard link, no error text. **But issues group by the shape of the line:** Issues replaces string values with `<string>` and digits with `<number>`, so every `console.error(JSON.stringify({ event, … }))` with the same keys is **one issue**, whatever the event (`spike0007.worker-error`, `.do-alarm-error` and `.other-event` all counted on one issue), and a threshold-1 automation notifies once per issue. Shapes that split per event: logging the object (`console.error({ event, … })`: title is the event, fields still indexed), a `message` key, an event name as the first argument (fields not indexed), or an `Error`. `console.warn` is not an occurrence |

**Outside the plan:**

- The first `createInbox` through the caller failed with `internal error;
  reference = …` and **left no log line in the skeleton Worker**; the retry
  worked. A provisioning failure that never reaches our code is invisible to
  our own events; the caller's invocation log (level `error`) and
  `events.workersInvocations` are the only trace.
- An earlier inbox deletion left an
  `InboxDeletionWorkflow` run that the runtime cancelled as hung
  (`exception`), and its `InboxDO.purge` calls throw `inbox purged`. Not
  investigated here; noted for the Operations unit.
- A new Worker version served traffic about 25–30 s after `alchemy deploy`
  returned.

## What this changes

Against [audit-and-observability.md](../research/audit-and-observability.md):

- **Log calls (§1, §4, recommendation 4).** Keep the plan of a level on every
  event, but **log the object, not a JSON string**:
  `console.error({ event, ...fields })`. Issues then opens one issue per
  event and Workers Logs still indexes the fields. With today's
  `console.error(JSON.stringify(…))`, every failure with the same keys
  shares one issue, and a threshold-1 automation notifies only for the
  first. `console.log` lines have an empty `level` in the SQL API; use
  `console.info` for info if a Monitor filters on `level`.
- **Issues (§3, §6 item 2).** Confirmed from Alchemy beta.87, and the
  automation is declarable too: `NotificationPolicy`
  (`workers_observability_real_time_issue`, email) plus `IssueAutomation`
  (threshold 1). Email works, so the shared-address channel (decision 4)
  needs no relay. The email carries no error text.
- **Monitors (§3, §6 item 3).** Confirmed by email, with `CustomAlert`.
  Corrections:
  - Threshold values are **per minute** (proven for a threshold trigger;
    an anomaly trigger's minimum compares the window's count, #72), so the cron heartbeat is
    `scheduled.completed` `< 0.02` over 45 m, not `< 1`. Re-check each
    threshold against this before writing them as code.
  - Alerts take **5–6 minutes** from event to inbox, after a first full
    window. This is fine for every signal in the note.
  - **Use platform datasets where they exist, not our own events.**
    _Inferred, and wrong: this spike's Monitor read `logs.workersLogs`. On
    `skeleton` (2026-12-09, #72) Monitors on `events.queuesMessages` and
    `events.workersInvocations` never fired; see feature 13._
    `events.queuesMessages` gives backlog, lag and DLQ writes per queue,
    so the `queue.backlog` event from the cron is not needed for an alert.
    `events.workersInvocations.status` gives the `email()` SLO without
    parsing logs. `logs.emails` gives Email Routing outcomes per message.
    `events.durableObjectsInvocations.status` covers DO errors.
  - Long windows read sampled data (`sampleInterval` 10 over 7 days), so
    "count `> 0`" alerts should use short windows.
- **Outcome names (§3).** For the same CPU kill: `exceededCpu` in Workers
  Logs, `exceededResources` in `workersInvocations`, `deliveryFailed` in
  Email Routing and `421 4.3.0` at the sender. Filter on "not `ok`" or "not
  `success`", as the note said. Mail the Worker accepted shows as
  **`dropped`** in Email Routing, so "is mail flowing" must count
  `dropped` + `action = worker` as success, or use our own
  `email.accepted`.
- **The `email()` CPU limit observed is 2 s**, not 30 s. Spike 0003's
  first-attempt failures near 24 MiB fit this. The stack sets no `limits`;
  whether `limits.cpu_ms` raises it for `email()` is open for the
  Operations unit.
- **What logs carry (§4).**
  - Redaction of `Authorization`, ID-like segments and
    `Idempotency-Key` is confirmed.
  - New: every `email()` log line carries the **envelope sender**, not
    only the recipient.
  - New: every `fetch` log carries the **client IP**, user agent and geo.
    The note's rule "no IP (step 6 decides whether a client IP may be
    logged)" therefore applies to our own fields only; the platform logs
    it anyway. Step 6 must cover this.
  - Invocation logs are about 3.6 KB each.
- **Decision 5 (search terms in logs).** `q` is logged in clear. The
  accepted choice (keep `q` and let step 6 cover it) still stands. There is
  now a cheaper exit: `observability.redactQueryString: true` drops the
  query string from invocation logs and keeps the invocation logs. Its cost:
  the feed's `limit` and the search filters disappear from the logs too.
- **Cost (§5).** Measured: about 5.3 KB per accepted mail (7 events) and
  3.6 KB per agent read. At the note's volumes (10,000 mails and 100,000
  reads a day) that is about 1.6 GB plus 11 GB a month, about 12.5 GB in
  all, still inside the 50 GB included. Requests that reach no handler
  (scanners) cost the same 3 KB each.

## Teardown (2026-12-08, 15:22–15:35 UTC)

- `main` redeployed to `skeleton` with Alchemy (15:22). That deleted the
  Monitor, the Issues notification policy and the automation. The Worker
  is back on `src/index.ts`: probe routes answer the API's `404`, and
  `issues` is off and `redact_query_string` false again. Alchemy state was
  copied back to the main checkout after every deploy; the stale probe
  entries were removed there.
- Spike inbox deleted through `deleteInbox`. Both principals were deleted
  (their credentials now get `401`). The caller Worker was deleted through
  the API.
- The 9 issues the probes created are marked `resolved`. The API has no
  delete for issues, and their occurrence details expire after 7 days.
- Sigillo `dev`: the smoke tokens, probe key and spike token secrets were
  deleted. Both minted tokens were revoked: the first when it was replaced
  for lacking `Secrets Store Write`, the second at the end.
- `BNQ_AGENT_INBOX_SKELETON_DNS_READ_TOKEN` was left untouched. No DNS
  change; nothing on `bnq.pt`.
- The spike inbox's deletion Workflow was still in its designed wait for
  in-flight mail at teardown; it finishes on its own.
- The CPU-burn test mail is still in Email Sending's retry schedule. Its
  next attempt reaches the real handler, which refuses the unknown address,
  and that ends it.
