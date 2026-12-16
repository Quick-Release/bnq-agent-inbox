/**
 * The stage's alerts (ADR 0011): Monitors (`CustomAlert`) on Workers Logs
 * (`logs.workersLogs`), declared in `alchemy.run.ts` on the stages whose
 * `monitors` flag is on (`stageMonitors`, #131).
 * Only Workers Logs: on `skeleton` (2026-12-09, #72) Monitors on
 * `events.queuesMessages` and `events.workersInvocations` never fired, though
 * their queries found the rows, while Monitors on Workers Logs did.
 * Only type imports, so the tests read it without Alchemy's runtime.
 */
import type { CustomAlertTrigger } from "@alchemy.run/cloudflare/Alerting/CustomAlert";
import type { LogEvent } from "./src/log.ts";
import type { StageConfig } from "./stages.ts";

/**
 * A Monitor threshold for `count` events in a window of `windowMinutes`.
 *
 * A Monitor compares a per-minute rate, not the window's count: three events
 * in a 5-minute window read as `0.6` (spike 0007, question 3). So a heartbeat
 * "fewer than one run in 45 minutes" is `< perMinute(1, 45)`, not `< 1`.
 *
 * The rate is cut to one significant digit, never rounded up: one run in
 * 45 minutes gives `0.02`, at or below any reading of the true `0.0222…`
 * that keeps a significant digit (`0.02`, `0.022`, `0.0222`), so
 * `< perMinute(1, 45)` stays false when that one run arrived.
 */
export const perMinute = (count: number, windowMinutes: number): number => {
  if (!Number.isInteger(windowMinutes) || windowMinutes <= 0) {
    throw new Error(`windowMinutes must be a positive whole number, got ${windowMinutes}`);
  }
  if (!(count >= 0)) throw new Error(`count must be zero or more, got ${count}`);
  const rate = count / windowMinutes;
  if (rate === 0) return 0;
  const decimals = -Math.floor(Math.log10(rate));
  const scale = 10 ** decimals;
  // The epsilon absorbs float error in `rate * scale` (0.6 * 10 = 5.999…).
  const cut = Math.floor(rate * scale + 1e-9) / scale;
  return Number(cut.toFixed(Math.max(decimals, 0)));
};

/**
 * What a Monitor query names. They are known only once Alchemy has created
 * the Worker, so `alchemy.run.ts` passes them as Outputs; neither is committed.
 */
export interface MonitorTargets {
  /** The Cloudflare account id; every SQL API query must scope itself to it. */
  readonly accountTag: string;
  /** The stage's Worker. */
  readonly scriptName: string;
}

export interface Monitor {
  /** Stable per stage: the Alchemy resource id and the Monitor's name derive from it. */
  readonly key: string;
  readonly description: string;
  /** Windows are short where the query counts: long ones read sampled data (spike 0007). */
  readonly trigger: CustomAlertTrigger;
  readonly query: (targets: MonitorTargets) => string;
}

/** Ids and names go into SQL string literals; refuse anything that could leave one. */
const SAFE_LITERAL = /^[A-Za-z0-9_-]+$/;

const literal = (targets: MonitorTargets, name: keyof MonitorTargets): string => {
  const value = targets[name];
  if (!SAFE_LITERAL.test(value)) throw new Error(`Refusing ${name} for a Monitor query: ${value}`);
  return `'${value}'`;
};

/** The stage's Worker in the account: its `logs.workersLogs` rows. */
const worker = (targets: MonitorTargets) => `accountTag = ${literal(targets, "accountTag")} AND scriptName = ${literal(targets, "scriptName")}`;

/** Our log event by name (ADR 0011): `attributes['event']` (spike 0007, question 2). */
const logEvent = (targets: MonitorTargets, event: LogEvent) =>
  `SELECT COUNT(*) AS value FROM logs.workersLogs WHERE ${worker(targets)} AND attributes['event'] = '${event}'`;

/**
 * The platform's invocation logs, one per invocation (`logType`
 * `cf-worker-event`). A failed invocation's log has level `error` (an `email()`
 * killed for CPU, a Workflow step that threw). Its outcome and entrypoint are
 * in `attributes`, which the SQL API lets a query compare but not aggregate.
 */
const invocationLogs = (targets: MonitorTargets) =>
  `FROM logs.workersLogs WHERE ${worker(targets)} AND logType = 'cf-worker-event'`;

const INGEST_LAG_LIMIT_MS = 30 * 60 * 1000;

/**
 * Custom analytics alert policies (Monitors) the account allows: 5, found by
 * the first `skeleton` deploy (2026-12-09). It is per account, and every
 * stage deploys to the same account, so the stages share it: only stages with
 * `monitors` on deploy any (`stageMonitors`, #131). At the limit, a
 * deploy that swaps a Monitor must delete the outgoing one first: Alchemy
 * creates before it deletes (docs/features/14-infrastructure.md).
 */
export const ACCOUNT_MONITOR_LIMIT = 5;

/** Any event at all in 15 minutes. */
const ANY_IN_15_MINUTES: CustomAlertTrigger = { type: "threshold", operator: ">", value: perMinute(0, 15), window: "15m" };

/**
 * The Monitors of ADR 0011: five, the account's limit, with dead letters
 * and ingest lag sharing one. Thresholds are per-minute rates from
 * `perMinute`; an ungrouped `COUNT` over an empty window reads `0`
 * (spike 0007), so `> 0` and `<` triggers both work.
 */
export const MONITORS: ReadonlyArray<Monitor> = [
  {
    key: "email-failures",
    description:
      "An email() invocation failed in 15 minutes (mail turned away at the edge with a retry), a rate-limit deferral included",
    // Was an `slo` trigger (99 % over 15 m and 6 h). On 2026-12-09 Cloudflare
    // reported an incident on that policy and then refused to create any `slo`
    // custom alert ("invalid field: selectors"), while the same query with a
    // threshold was accepted. A failed invocation's log has level `error`; a
    // rate-limit deferral is one too, so a burst over the inbox limit fires
    // this, read as "an inbox is flooded or something failed" (#93).
    trigger: ANY_IN_15_MINUTES,
    query: (targets) => `SELECT COUNT(*) AS value ${invocationLogs(targets)} AND invocationType = 'email' AND level = 'error'`,
  },
  {
    key: "ingest-trouble",
    description:
      "Accepted mail or a feed fetch went to a dead-letter queue, or a message was stored more than 30 minutes after it was accepted",
    // Three signals in one Monitor: the account allows 5 Monitors (first
    // deploy, 2026-12-09). Our own events, because the queue dataset never
    // drove a Monitor: the dead-letter consumers' `dlq.recorded` and
    // `feed.dlq-recorded` (ADR 0014), and the lag `consume.stored` carries. A consumer that reads nothing logs neither;
    // see feature 13, "Known limit".
    trigger: ANY_IN_15_MINUTES,
    query: (targets) =>
      `SELECT COUNT(*) AS value FROM logs.workersLogs WHERE ${worker(targets)} AND (` +
      "attributes['event'] = 'dlq.recorded' OR attributes['event'] = 'feed.dlq-recorded' OR " +
      `(attributes['event'] = 'consume.stored' AND attributes['lagMs'] > ${INGEST_LAG_LIMIT_MS}))`,
  },
  {
    key: "heartbeat",
    description: "No scheduled run completed in 45 minutes (the cron runs every 15)",
    trigger: { type: "threshold", operator: "<", value: perMinute(1, 45), window: "45m" },
    query: (targets) => logEvent(targets, "scheduled.completed"),
  },
  {
    key: "auth-failures",
    description: "A spike of failed agent authentications (credential stuffing or a broken client)",
    trigger: {
      type: "anomaly",
      direction: "spike",
      zScore: 3,
      window: "15m",
      baselineWindow: "2h",
      // 50 failures in 15 minutes, as a count: the minimum compares the
      // window's count, not a per-minute rate. On `skeleton` (2026-12-09) a
      // minimum of 3 fired on 5 failures, which read per minute would be 0.33.
      minimumThreshold: 50,
    },
    query: (targets) => logEvent(targets, "agent_auth_failed"),
  },
  {
    key: "provisioning-failures",
    description: "A provisioning call failed, even one that never reached our code (#57)",
    // The invocation logs name the entrypoint, so Durable Object calls (whose
    // client aborts are routine) are not counted. Any outcome but `ok`
    // counts, a caller's cancel included.
    trigger: ANY_IN_15_MINUTES,
    query: (targets) =>
      `SELECT COUNT(*) AS value ${invocationLogs(targets)} ` +
      "AND attributes['$workers.entrypoint'] = 'ProvisioningEntrypoint' AND attributes['$workers.outcome'] != 'ok'",
  },
];

/** The Monitors a stage deploys: all of them with `monitors` on, none otherwise. */
export const stageMonitors = (config: Pick<StageConfig, "monitors">): ReadonlyArray<Monitor> => (config.monitors ? MONITORS : []);
