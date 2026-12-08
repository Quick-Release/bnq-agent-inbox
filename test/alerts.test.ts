import { describe, expect, it } from "vitest";
import { MONITORS, perMinute } from "../alerts.ts";

describe("perMinute (ADR 0011: Monitors compare per-minute rates)", () => {
  it("turns three events in a 5-minute window into the 0.6 a Monitor reads (spike 0007)", () => {
    expect(perMinute(3, 5)).toBe(0.6);
  });

  it("puts the heartbeat at one scheduled run in 45 minutes at 0.02 (ADR 0011)", () => {
    expect(perMinute(1, 45)).toBe(0.02);
  });

  it("cuts to one significant digit, never rounding up, so `< perMinute(1, w)` stays false when one event arrived", () => {
    // 2/3 = 0.666…, 1/7 = 0.1428…, 50/15 = 3.33…
    expect(perMinute(2, 3)).toBe(0.6);
    expect(perMinute(1, 7)).toBe(0.1);
    expect(perMinute(50, 15)).toBe(3);
  });

  it("keeps a significant digit for rates below 0.01", () => {
    expect(perMinute(1, 360)).toBe(0.002);
  });

  it("is zero for no events, the `> 0` threshold", () => {
    expect(perMinute(0, 15)).toBe(0);
  });

  it("refuses a window that is not a whole number of minutes", () => {
    expect(() => perMinute(1, 0)).toThrow("windowMinutes must be a positive whole number, got 0");
    expect(() => perMinute(1, 1.5)).toThrow("windowMinutes must be a positive whole number, got 1.5");
  });

  it("refuses a negative count", () => {
    expect(() => perMinute(-1, 15)).toThrow("count must be zero or more, got -1");
  });
});

const targets = {
  accountTag: "account-1",
  scriptName: "bnq-agent-inbox-skeleton",
  ingestQueueId: "queue-ingest",
  deadLetterQueueId: "queue-dlq",
};
const scope = "accountTag = 'account-1' AND scriptName = 'bnq-agent-inbox-skeleton'";

const monitor = (key: string) => {
  const found = MONITORS.find((m) => m.key === key);
  if (found === undefined) throw new Error(`no Monitor ${key}`);
  return { trigger: found.trigger, query: found.query(targets) };
};

describe("the stage's Monitors (ADR 0011, spec #60 Alerts)", () => {
  it("declares the six Monitors of the spec, each once", () => {
    expect(MONITORS.map((m) => m.key)).toEqual([
      "email-slo",
      "dead-letters",
      "ingest-lag",
      "heartbeat",
      "auth-failures",
      "provisioning-failures",
    ]);
  });

  it("holds email() invocations to 99 % success over 15 minutes and 6 hours", () => {
    expect(monitor("email-slo")).toEqual({
      trigger: { type: "slo", target: 99, shortWindow: "15m", longWindow: "6h" },
      query:
        "SELECT if(count() = 0, 100, 100 * countIf(status = 'success') / count()) AS value " +
        `FROM events.workersInvocations WHERE ${scope} AND invocationType = 'email'`,
    });
  });

  it("fires on any write to the dead-letter queue in 15 minutes", () => {
    expect(monitor("dead-letters")).toEqual({
      trigger: { type: "threshold", operator: ">", value: 0, window: "15m" },
      query:
        "SELECT COUNT(*) AS value FROM events.queuesMessages " +
        "WHERE accountTag = 'account-1' AND queueId = 'queue-dlq' AND actionType = 'WriteMessage'",
    });
  });

  it("fires when an ingest message waited more than 30 minutes", () => {
    expect(monitor("ingest-lag")).toEqual({
      trigger: { type: "threshold", operator: ">", value: 0, window: "15m" },
      query:
        "SELECT COUNT(*) AS value FROM events.queuesMessages " +
        "WHERE accountTag = 'account-1' AND queueId = 'queue-ingest' AND lagTimeMs > 1800000",
    });
  });

  it("fires when no scheduled run completed in 45 minutes", () => {
    expect(monitor("heartbeat")).toEqual({
      trigger: { type: "threshold", operator: "<", value: 0.02, window: "45m" },
      query: `SELECT COUNT(*) AS value FROM logs.workersLogs WHERE ${scope} AND attributes['event'] = 'scheduled.completed'`,
    });
  });

  it("fires on a spike of failed agent authentications, from 50 in 15 minutes against a 2-hour baseline", () => {
    expect(monitor("auth-failures")).toEqual({
      trigger: { type: "anomaly", direction: "spike", zScore: 3, window: "15m", baselineWindow: "2h", minimumThreshold: 3 },
      query: `SELECT COUNT(*) AS value FROM logs.workersLogs WHERE ${scope} AND attributes['event'] = 'agent_auth_failed'`,
    });
  });

  it("fires on any RPC invocation of the Worker that did not succeed in 15 minutes (#57)", () => {
    expect(monitor("provisioning-failures")).toEqual({
      trigger: { type: "threshold", operator: ">", value: 0, window: "15m" },
      query:
        "SELECT COUNT(*) AS value FROM events.workersInvocations " +
        `WHERE ${scope} AND invocationType = 'rpc' AND status != 'success'`,
    });
  });

  it("refuses a target that would break out of its SQL string", () => {
    const [first] = MONITORS;
    expect(() => first!.query({ ...targets, scriptName: "x' OR '1'='1" })).toThrow(
      "Refusing scriptName for a Monitor query: x' OR '1'='1",
    );
  });
});
