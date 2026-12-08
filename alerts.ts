/**
 * The stage's alerts (ADR 0011): Monitors (`CustomAlert`) on the platform's
 * SQL API datasets, declared in `alchemy.run.ts` the same on every stage.
 *
 * Plain TypeScript with no imports, like `stages.ts`: the stack and the
 * tests both read it.
 */

const SIGNIFICANT_DIGITS = 2;

/**
 * A Monitor threshold for `count` events in a window of `windowMinutes`.
 *
 * A Monitor compares a per-minute rate, not the window's count: three events
 * in a 5-minute window read as `0.6` (spike 0007, question 3). So a heartbeat
 * "fewer than one run in 45 minutes" is `< perMinute(1, 45)`, not `< 1`.
 *
 * The rate is cut (never rounded up) to two significant digits: one run in
 * 45 minutes gives `0.022`, below the true `0.0222…`, so `< perMinute(1, 45)`
 * stays false when that one run arrived, whatever precision Cloudflare
 * reports the reading with.
 */
export const perMinute = (count: number, windowMinutes: number): number => {
  if (!Number.isInteger(windowMinutes) || windowMinutes <= 0) {
    throw new Error(`windowMinutes must be a positive whole number, got ${windowMinutes}`);
  }
  if (!(count >= 0)) throw new Error(`count must be zero or more, got ${count}`);
  const rate = count / windowMinutes;
  if (rate === 0) return 0;
  const decimals = SIGNIFICANT_DIGITS - 1 - Math.floor(Math.log10(rate));
  const scale = 10 ** decimals;
  // The epsilon absorbs float error in `rate * scale` (0.6 * 10 = 5.999…).
  const cut = Math.floor(rate * scale + 1e-9) / scale;
  return Number(cut.toFixed(Math.max(decimals, 0)));
};

/**
 * A time window as Alchemy's `CustomAlert` takes it. Long windows read
 * sampled data (spike 0007, question 2), so counts use short ones.
 */
export type AlertWindow = `${number}m` | `${number}h`;

/** The triggers of Alchemy's `CustomAlert` (beta.87), restated so this file needs no import. */
export type MonitorTrigger =
  | {
      readonly type: "threshold";
      readonly operator: "<" | ">";
      readonly value: number;
      readonly window: AlertWindow;
    }
  | {
      readonly type: "anomaly";
      readonly direction: "spike" | "drop" | "both";
      readonly zScore: number;
      readonly window: AlertWindow;
      readonly baselineWindow: AlertWindow;
      readonly minimumThreshold: number;
    }
  | {
      readonly type: "slo";
      readonly target: number;
      readonly shortWindow: AlertWindow;
      readonly longWindow: AlertWindow;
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
  readonly trigger: MonitorTrigger;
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
const worker = (t: MonitorTargets) => `accountTag = ${literal(t, "accountTag")} AND scriptName = ${literal(t, "scriptName")}`;

/** One queue in the account: `events.queuesMessages` rows. */
const queue = (t: MonitorTargets, name: "ingestQueueId" | "deadLetterQueueId") =>
  `accountTag = ${literal(t, "accountTag")} AND queueId = ${literal(t, name)}`;

/** Our log event by name (ADR 0011): `attributes['event']` (spike 0007, question 2). */
const logEvent = (t: MonitorTargets, event: string) =>
  `SELECT COUNT(*) AS value FROM logs.workersLogs WHERE ${worker(t)} AND attributes['event'] = '${event}'`;

const INGEST_LAG_LIMIT_MS = 30 * 60 * 1000;

/**
 * The six Monitors of ADR 0011, the same on every stage. Thresholds are
 * per-minute rates from `perMinute`; an ungrouped `COUNT` over an empty
 * window reads `0` (spike 0007), so `> 0` and `<` triggers both work.
 */
export const MONITORS: ReadonlyArray<Monitor> = [
  {
    key: "email-slo",
    description: "email() invocations that succeed, held to 99 % over 15 m and 6 h (mail turned away at the edge)",
    // A window with no mail reads 100, not a division by zero.
    trigger: { type: "slo", target: 99, shortWindow: "15m", longWindow: "6h" },
    query: (t) =>
      "SELECT if(count() = 0, 100, 100 * countIf(status = 'success') / count()) AS value " +
      `FROM events.workersInvocations WHERE ${worker(t)} AND invocationType = 'email'`,
  },
  {
    key: "dead-letters",
    description: "Accepted mail went to the dead-letter queue instead of being stored",
    trigger: { type: "threshold", operator: ">", value: perMinute(0, 15), window: "15m" },
    query: (t) =>
      `SELECT COUNT(*) AS value FROM events.queuesMessages WHERE ${queue(t, "deadLetterQueueId")} AND actionType = 'WriteMessage'`,
  },
  {
    key: "ingest-lag",
    description: "An ingest message waited more than 30 minutes for the consumer",
    // Counts late messages rather than comparing the lag itself, so the
    // per-minute reading of a `> 0` trigger does not matter.
    trigger: { type: "threshold", operator: ">", value: perMinute(0, 15), window: "15m" },
    query: (t) =>
      `SELECT COUNT(*) AS value FROM events.queuesMessages WHERE ${queue(t, "ingestQueueId")} AND lagTimeMs > ${INGEST_LAG_LIMIT_MS}`,
  },
  {
    key: "heartbeat",
    description: "No scheduled run completed in 45 minutes (the cron runs every 15)",
    trigger: { type: "threshold", operator: "<", value: perMinute(1, 45), window: "45m" },
    query: (t) => logEvent(t, "scheduled.completed"),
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
      minimumThreshold: perMinute(50, 15),
    },
    query: (t) => logEvent(t, "agent_auth_failed"),
  },
  {
    key: "provisioning-failures",
    description: "A provisioning call failed, even one that never reached our code (#57)",
    // `events.workersInvocations` is not known to name the entrypoint, so
    // this counts every RPC invocation of the Worker (spec #60's fallback).
    trigger: { type: "threshold", operator: ">", value: perMinute(0, 15), window: "15m" },
    query: (t) =>
      `SELECT COUNT(*) AS value FROM events.workersInvocations WHERE ${worker(t)} AND invocationType = 'rpc' AND status != 'success'`,
  },
];
