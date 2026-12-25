# 0011 — Observability: closed log events, platform datasets and alerts as code

**Status:** accepted (Operations unit grilling, 2026-12-08), from
[audit-and-observability.md](../research/audit-and-observability.md) (step
10, its seven decisions taken 2026-12-08) and
[spike 0007](../spikes/0007-observability-on-the-platform.md).

## Context

Every event went out through `console.log(JSON.stringify(…))`, so Workers
Issues saw almost none of our failures, and the few it saw were grouped into
one issue by their keys. Some failures never reach our code at all (#57: a
provisioning call that failed with an internal error and left no line of
ours). Monitors compare per-minute rates, and the SQL API has platform
datasets for invocations, queues and Durable Objects.

## Decision

- **One `log(level, event, fields)` over a closed union of events**, each with
  its own field type, logged as an object (`console.error({ event, … })`), never
  a JSON string. Failures are `error`, deferrals and refusals `warn`, normal
  events `info` (never `console.log`, whose level is empty in the SQL API).
  Errors are `{ name, message }` with the message cut at 200 characters; a
  test pins that no event has another free-text field.
- **What our events never carry:** e-mail addresses, client IPs, subjects,
  bodies, search text, tokens. `email.*` events log the inbox id when known,
  otherwise only the reason; dead letters log ids and attempts, not the body.
- **Feed events** (amended 2026-12-16, ADR 0016, spec #195, #203). Every
  `feed.*` event but `feed.enqueue-failed` carries the inbox and subscription
  ids; a URL appears only as a
  `LoggableUrl`, with no query string, fragment or user name. Item titles,
  authors and text are never logged.
  - `info`: `feed.fetched` (status, bytes, items new, items held back by a
    cap, items still held), `feed.postponed` (the inbox filled up: items
    new, postponed and over the cap, items still held), `feed.fetch-error` (one failed fetch: status or `null`,
    reason, failures in a row; the publisher's state, not ours),
    `feed.gone` (`410`), `feed.moved` (old and new URL).
  - `warn`: `feed.failing` and `feed.disabled` (the status turns),
    `feed.held-dropped` (held items dropped past the per-subscription limit),
    `feed.refused` (a redirect hop our URL rules refuse or one too many,
    Cloudflare's refusal with its code, or a body or entry count over its
    cap; it follows the fetch's `feed.fetch-error`).
  - `error`: `feed.enqueue-failed` (the scheduled run could not queue due
    subscriptions), `feed.fetch-failed` (our own code failed; the queue
    retries), `feed.dlq-recorded` (a fetch message reached the
    `feed-fetch-dlq`), `retention.feed-records-failed` (an inbox could not
    forget a removed subscription's records). They reach Workers Issues; no
    Monitor counts them (the five are taken).
- **Agent-deletion events** (amended 2026-12-19, ADR 0018, #214–#216). Ids
  and counts only; never a subject, sender or label name.
  - `info`: `agent_message_deleted` (one effective deletion: inbox, message,
    principal and key ids; not logged for a replay or a no-op),
    `agent-deletions.erased` (the maintenance call erased due deletions, or
    left some for a later run: inbox id, how many, their readers as a count,
    `more` when due deletions are left, and the erased message ids),
    `agent-deletions.restored` (a `restoreMessages` call restored at least
    one: inbox id, restored and skipped counts, the restored message ids).
  - `error`: `agent-deletions.record-failed` (the erased deletions could not
    be written to the erasure ledger; the next run writes them again). It
    reaches Workers Issues; no Monitor counts it.
  - `scheduled.completed` gains `agentDeletions`, the number erased in the
    run.
- **Attended-mail events** (2026-12-25, ADR 0019). Ids and counts only.
  `info`: `attended.alerted` (how many messages wait, how many people were
  told). `error`: `attended.alert-failed` (someone was not told; with nobody
  reached the next run tries again) `attended.alerts-failed`,
  and `attended.answer-unconfirmed` (an answer may not have gone out; the person
  sees it). A send failure is logged by its code, since its message can name the recipient.
  `scheduled.completed` gains `attendedAlerts`.
- **Platform invocation logs stay on** (step 10, decision 5). The client IP
  and the envelope sender and recipient they record are Quick-Release's
  operational data, kept up to 7 days and disclosed (ADR 0010, lawyer/DPO).
  Amended (go-live map, #86, 2026-12-09; built in #130, `observability.ts`):
  - **The query string is never logged.** `redactQueryString` is pinned on in
    the Worker's observability block for every stage (not a stage setting), so an agent's search text (`q`) and sender filter (`from=`) never
    reach Workers Logs or Traces. No Monitor reads the URL, so no alert is
    lost.
  - **Traces are pinned off** (`traces: { enabled: false }`), because a
    future compatibility date turns them on with `observability.enabled`, and
    email spans would store the sender and recipient.
  - **Head sampling stays at 1.** Sampling drops whole invocations, our events
    with them, so the `> 0` Monitors would miss failures and the heartbeat
    would raise false alarms. It is not a privacy lever.
  - **If counsel objects after launch** to keeping the client IP and
    envelope addresses, one option, after launch only, is to move the agent
    HTTP API into its own Worker with invocation logs off, keeping `email()`
    and provisioning (and the Monitors that read their invocations) here. It
    removes the IP from Workers Logs only: zone HTTP analytics and Security
    Events keep it 31 days, and the envelope addresses stay in the `email()`
    logs (#114, E1). Before building it, check whether our own lines still
    carry the platform's event fields with invocation logs off
    ([research note](https://github.com/Quick-Release/bnq-agent-inbox/blob/research/cloudflare-log-retention/docs/research/cloudflare-own-logs.md),
    open question 1). Not a change before go-live.
  - Stores we cannot turn off are disclosed, not removed: Email Routing
    analytics, zone HTTP analytics and Security Events (31 days), and Issues
    occurrences (7 days).
- **Alerts are declared in `alchemy.run.ts`** (the Monitors only on stages
  with the `monitors` flag on; see "The Monitors are production's"), to one
  shared e-mail address per stage (no relay, no Discord):
  - Workers Issues on, with one automation at threshold 1;
  - Monitors, every threshold written as a per-minute rate, short windows
    because long ones are sampled:
    1. `email()` failures `> 0` in 15 m (`email-failures`; amended
       2026-12-09: it was an SLO of 99 % over 15 m and 6 h, until
       Cloudflare refused to create `slo` custom alerts, feature 13);
    2. dead-letter writes `> 0` in 15 m and
    3. queue lag over 30 m. Amended (first deploy, 2026-12-09): the account
       allows 5 Monitors, so these two are one Monitor (`ingest-trouble`),
       counting either. Amended (ADR 0016): it also counts the feed-fetch
       dead-letter queue's `feed.dlq-recorded`;
    4. scheduled-run heartbeat, `scheduled.completed` `< 0.02` over 45 m;
    5. anomaly on `agent_auth_failed`, with a minimum of 50 failures in the
       15 m window (amended in #72: the minimum compares the window's count,
       not a per-minute rate);
    6. failed invocations of the provisioning entrypoint `> 0` in 15 m (#57).
  - **The Monitors are production's** (amended, go-live map, #82,
    2026-12-09). The account allows 5 Monitors, and the limit is per
    account, not per stage. Production has all five; `skeleton` has none (a
    stage flag) and keeps Workers Issues, which still e-mails single failures
    to both its alert addresses. A test counts the Monitors of every stage
    with the flag on against the account limit. `skeleton`'s Monitors are
    removed by a `skeleton` deploy before production's first deploy, because
    Alchemy creates before it deletes. A changed Monitor query is checked on
    `skeleton` through the SQL API first, then deployed to production, and is
    recorded as proven by query only. If Cloudflare raises the limit,
    `skeleton`'s flag goes back on. Considered: splitting the five between
    stages (production goes live without some alerts), and moving `skeleton`
    to its own account (another set of tokens, Secrets Store and state
    store).
  - Overdue inbox purges (ADR 0010) and R2 or queue deferrals reach Issues as
    error-level events, with no Monitor of their own.
  - **One Monitor, `health`** (amended 2026-12-16, #205). Other projects in
    the account need Monitors too, and the owner set one per project. One
    threshold Monitor (`> 0`, 45 m window) sums every condition above, each
    over its own window: failures (1–3, 6) counted over the last 15 m, the
    heartbeat over the whole 45 m. The anomaly trigger (5) becomes a fixed
    threshold of 50 failed authentications in 15 m, its old minimum, so it
    fires on everything the anomaly did, and also on a high rate that lasts.
    Replayed on production's logs from 2026-12-11 to 2026-12-16, it fired
    exactly when the five did. What is lost: while one condition fires, a
    second sends no new e-mail, and the e-mail does not say which one fired
    (feature 13 has the triage query). It replaces the five in two deploys:
    `auth-failures` is deleted first to free a slot, `health` runs beside
    the other four until it is proven live, then a second PR removes them.
- **Every Monitor reads Workers Logs (`logs.workersLogs`).** Amended (#72,
  2026-12-09). The first design preferred platform datasets to our own
  events, so that failures outside our code would be seen too: the `email()` and
  the provisioning Monitor read `events.workersInvocations`, and dead letters
  and lag read `events.queuesMessages`. On `skeleton`, Monitors on those
  `events.*` datasets never fired, though their queries found the rows,
  while Monitors on Workers Logs did. Workers Logs still holds the
  platform's own view: each invocation's log (`logType` `cf-worker-event`)
  carries its outcome and entrypoint, so the `email()` and the provisioning
  Monitor still see failures outside our code. Dead letters and lag now come
  from our own `dlq.recorded` and `consume.stored` events.

## Considered

- A Discord relay Worker (the house channel for security alerts) and
  PagerDuty (needs a Business zone): e-mail needs nothing and reached the
  inbox end to end in spike 0007.
- Turning invocation logs off: loses per-request status and the outcome of
  calls that never reach our code. The `email-slo` and
  `provisioning-failures` Monitors read only invocation rows, so they could
  never fire (#86). It might not even remove the sender, if our own lines
  keep the platform's event fields (undocumented).
- Head sampling to keep less: see above; it makes every Monitor
  probabilistic.
- Analytics Engine: sampled, so not an audit; none before go-live.
