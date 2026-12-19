import { describe, expect, it } from "vitest";
import { HEALTH_AUTH_FAILURE_LIMIT, MONITORS, perMinute } from "../alerts.ts";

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
};
const scope = "accountTag = 'account-1' AND scriptName = 'bnq-agent-inbox-skeleton'";

const monitor = (key: string) => {
  const found = MONITORS.find((m) => m.key === key);
  if (found === undefined) throw new Error(`no Monitor ${key}`);
  return { trigger: found.trigger, query: found.query(targets) };
};

describe("the stage's Monitors (ADR 0011, spec #60 Alerts)", () => {
  it("declares health alone, the one Monitor for every condition (#205, #207)", () => {
    expect(MONITORS.map((m) => m.key)).toEqual(["health"]);
  });

  it("fires health when any condition holds: each in its own window, sorted by plain columns inside one 45-minute window", () => {
    const last15 = "timestamp > NOW() - INTERVAL '15' MINUTE";
    const heartbeat = "logType = 'cf-worker' AND invocationType = 'scheduled'";
    const auth = "logType = 'cf-worker' AND invocationType = 'fetch'";
    expect(monitor("health")).toEqual({
      trigger: { type: "threshold", operator: ">", value: 0, window: "45m" },
      query:
        "SELECT " +
        `SUM(if(NOT (${heartbeat}) AND NOT (${auth}) AND ${last15}, 1, 0))` +
        ` + if(countIf(${auth} AND ${last15}) >= 50, 1, 0)` +
        ` + if(countIf(${heartbeat}) = 0, 1, 0) AS value ` +
        `FROM logs.workersLogs WHERE ${scope} AND (` +
        "(logType = 'cf-worker-event' AND invocationType = 'email' AND level = 'error')" +
        " OR (attributes['event'] = 'dlq.recorded' OR attributes['event'] = 'feed.dlq-recorded')" +
        " OR (attributes['event'] = 'consume.stored' AND attributes['lagMs'] > 1800000)" +
        " OR (logType = 'cf-worker-event' AND attributes['$workers.entrypoint'] = 'ProvisioningEntrypoint'" +
        " AND attributes['$workers.outcome'] != 'ok')" +
        " OR attributes['event'] = 'agent_auth_failed' OR attributes['event'] = 'scheduled.completed')",
    });
  });

  it("fires on 50 failed agent authentications in 15 minutes, the old anomaly Monitor's minimum", () => {
    expect(HEALTH_AUTH_FAILURE_LIMIT).toBe(50);
  });

  it("refuses a target that would break out of its SQL string", () => {
    const [first] = MONITORS;
    expect(() => first!.query({ ...targets, scriptName: "x' OR '1'='1" })).toThrow(
      "Refusing scriptName for a Monitor query: x' OR '1'='1",
    );
  });
});
