/**
 * Log minimisation (ADR 0011, #130): the Worker's observability block, the
 * same on every stage.
 */
import { describe, expect, it } from "vitest";
import stack from "../alchemy.run.ts?raw";
import { workerObservability } from "../observability.ts";

describe("the Worker's observability (ADR 0011)", () => {
  const observability = workerObservability();

  it("never logs the query string, so search text `q` and `from=` stay out of Workers Logs", () => {
    expect(observability.redactQueryString).toBe(true);
  });

  it("pins Traces off, so no compatibility date can turn them on", () => {
    expect(observability.traces).toEqual({ enabled: false });
  });

  it("keeps invocation logs on and head sampling at 1, which the Monitors and Issues read", () => {
    expect(observability.enabled).toBe(true);
    expect(observability.headSamplingRate).toBe(1);
    expect(observability.logs).toEqual({ enabled: true, invocationLogs: true, headSamplingRate: 1 });
    expect(observability.issues).toEqual({ enabled: true });
  });
});

describe("the stack", () => {
  it("gives the Worker the shared observability block", () => {
    const worker = stack.match(/Cloudflare\.Worker\("Inbox", \{[\s\S]*?\n {4}\}\);/)?.[0];
    expect(worker).toBeDefined();
    expect(worker).toMatch(/^\s+observability: workerObservability\(\),$/m);
  });
});
