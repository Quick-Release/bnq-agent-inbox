/**
 * The stage's alerts (ADR 0011): Monitors (`CustomAlert`) on the platform's
 * SQL API datasets, declared in `alchemy.run.ts` the same on every stage.
 * Only type imports, so the tests read it without Alchemy's runtime.
 */
import type { CustomAlertTrigger } from "@alchemy.run/cloudflare/Alerting/CustomAlert";
import type { LogEvent } from "./src/log.ts";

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
 * What a Monitor query names. The ids are known only once Alchemy has
 * created the resources, so `alchemy.run.ts` passes them as Outputs; none is
 * committed.
 */
export interface MonitorTargets {
  /** The Cloudflare account id; every SQL API query must scope itself to it. */
  readonly accountTag: string;
  /** The stage's Worker. */
  readonly scriptName: string;
  readonly ingestQueueId: string;
  readonly deadLetterQueueId: string;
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

/** The stage's Worker in the account: `events.workersInvocations` and `logs.workersLogs` rows. */
const worker = (targets: MonitorTargets) => `accountTag = ${literal(targets, "accountTag")} AND scriptName = ${literal(targets, "scriptName")}`;

/** Our log event by name (ADR 0011): `attributes['event']` (spike 0007, question 2). */
const logEvent = (targets: MonitorTargets, event: LogEvent) =>
  `SELECT COUNT(*) AS value FROM logs.workersLogs WHERE ${worker(targets)} AND attributes['event'] = '${event}'`;

const INGEST_LAG_LIMIT_MS = 30 * 60 * 1000;

/** Any event at all in 15 minutes. */
const ANY_IN_15_MINUTES: CustomAlertTrigger = { type: "threshold", operator: ">", value: perMinute(0, 15), window: "15m" };

/**
 * The Monitors of ADR 0011, the same on every stage: five, the account's
 * limit, with dead letters and ingest lag sharing one. Thresholds are
 * per-minute rates from `perMinute`; an ungrouped `COUNT` over an empty
 * window reads `0` (spike 0007), so `> 0` and `<` triggers both work.
 */
export const MONITORS: ReadonlyArray<Monitor> = [
  {
    key: "email-slo",
    description: "email() invocations that succeed, held to 99 % over 15 m and 6 h (mail turned away at the edge)",
    // A window with no mail reads 100, not a division by zero. A whole
    // percentage, rounded down: Cloudflare refuses a decimal result when it
    // saves the alert, and `100` beside a division is a type error on the SQL
    // API (no casts there). Rounding down fires no later. UNCONFIRMED:
    // whether an SLO trigger divides this percentage per minute as a
    // threshold does a COUNT (spike 0007 proved that for thresholds only). If
    // it does, 99 can never be met and this fires at once: check on `skeleton`
    // first (feature 13).
    trigger: { type: "slo", target: 99, shortWindow: "15m", longWindow: "6h" },
    query: (targets) =>
      "SELECT if(count() = 0, 100, intDiv(100 * countIf(status = 'success'), count())) AS value " +
      `FROM events.workersInvocations WHERE ${worker(targets)} AND invocationType = 'email'`,
  },
  {
    key: "ingest-trouble",
    description: "Accepted mail went to the dead-letter queue, or an ingest message waited more than 30 minutes for the consumer",
    // Two signals in one Monitor: the account allows 5 Monitors (first
    // deploy, 2026-12-09), and both read `events.queuesMessages` with the same
    // trigger. The lag is counted, not compared, so the per-minute reading of
    // a `> 0` trigger does not matter. A consumer that reads nothing writes no
    // lag; see feature 13, "Known limit".
    trigger: ANY_IN_15_MINUTES,
    query: (targets) =>
      `SELECT COUNT(*) AS value FROM events.queuesMessages WHERE accountTag = ${literal(targets, "accountTag")} AND (` +
      `(queueId = ${literal(targets, "deadLetterQueueId")} AND actionType = 'WriteMessage') OR ` +
      `(queueId = ${literal(targets, "ingestQueueId")} AND lagTimeMs > ${INGEST_LAG_LIMIT_MS}))`,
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
      // 50 failures in 15 minutes, written per minute on the UNCONFIRMED
      // assumption that an anomaly trigger reads a per-minute value too
      // (feature 13); if it reads the window's count, this minimum is 3.
      minimumThreshold: perMinute(50, 15),
    },
    query: (targets) => logEvent(targets, "agent_auth_failed"),
  },
  {
    key: "provisioning-failures",
    description: "A provisioning call failed, even one that never reached our code (#57)",
    // `events.workersInvocations` is not known to name the entrypoint, so
    // this counts every RPC invocation of the Worker (spec #60's fallback).
    trigger: ANY_IN_15_MINUTES,
    query: (targets) =>
      `SELECT COUNT(*) AS value FROM events.workersInvocations WHERE ${worker(targets)} AND invocationType = 'rpc' AND status != 'success'`,
  },
];
