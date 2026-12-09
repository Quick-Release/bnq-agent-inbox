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
- **Platform invocation logs stay on** (step 10, decision 5). The client IP,
  envelope sender and recipient, and the query string (`q`, `from=`) they
  record are Quick-Release's operational data, kept up to 7 days and disclosed
  (ADR 0010, lawyer/DPO). `observability.redactQueryString` is the fallback if
  the lawyer objects.
- **Alerts are declared in `alchemy.run.ts`, the same on every stage**, to one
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
       counting either;
    4. scheduled-run heartbeat, `scheduled.completed` `< 0.02` over 45 m;
    5. anomaly on `agent_auth_failed`, with a minimum of 50 failures in the
       15 m window (amended in #72: the minimum compares the window's count,
       not a per-minute rate);
    6. failed invocations of the provisioning entrypoint `> 0` in 15 m (#57).
  - Overdue inbox purges (ADR 0010) and R2 or queue deferrals reach Issues as
    error-level events, with no Monitor of their own.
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
  calls that never reach our code.
- Analytics Engine: sampled, so not an audit; none before go-live.
