import { describe, expect, it } from "vitest";
import stack from "../alchemy.run.ts?raw";
import { stageCatchAll } from "../catch-all.ts";
import { resolveStage } from "../stages.ts";

const env = { MAIL_ZONE_ID: "zone-123", ALERT_EMAIL: "alerts@example.test" };

describe("catch-all stage flag (#132)", () => {
  it("declares the catch-all to the Worker with the flag on, as skeleton always has", () => {
    expect(stageCatchAll(resolveStage("skeleton", env), "bnq-agent-inbox-skeleton-worker")).toEqual({
      zone: "zone-123",
      name: "bnq-agent-inbox skeleton",
      actions: [{ type: "worker", value: ["bnq-agent-inbox-skeleton-worker"] }],
    });
  });

  it("declares no catch-all with the flag off, as on production's first deploy", () => {
    expect(stageCatchAll({ ...resolveStage("production", env), catchAll: false }, "bnq-agent-inbox-production-worker")).toBeUndefined();
  });

  it("declares the rule on production once the cutover turns the flag on", () => {
    const cutover = resolveStage("production", env);
    expect(stageCatchAll(cutover, "w")).toEqual({
      zone: "zone-123",
      name: "bnq-agent-inbox production",
      actions: [{ type: "worker", value: ["w"] }],
    });
  });

  it("declares the catch-all only through stageCatchAll, under its existing logical id", () => {
    expect(stack).toContain('Cloudflare.Email.CatchAll("CatchAll", ');
    expect(stack).toContain("stageCatchAll(config, worker.workerName)");
    expect(stack).not.toContain("config.catchAll");
  });
});
