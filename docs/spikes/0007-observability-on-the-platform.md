# Spike 0007 — Observability on the platform

**Status:** planned (2026-12-08). **Needs a go-ahead before anything touches
Cloudflare.** Research order step 10 (feature 13).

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
- The email address for test notifications.
