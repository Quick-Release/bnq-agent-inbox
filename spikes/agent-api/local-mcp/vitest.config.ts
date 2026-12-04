// Spike 0006, question 6 (MCP) local probes: the repo's workerd test pool
// (same bindings, migrations and rate limiters), with only these tests.
// Run from the repo root: npx vitest run --config spikes/agent-api/local-mcp/vitest.config.ts
import base from "../../../vitest.config.ts";
import { defineConfig } from "vitest/config";

export default defineConfig(async (env) => {
  const resolved: any = typeof base === "function" ? await (base as any)(env) : base;
  return { ...resolved, test: { ...resolved.test, testTimeout: 30_000, include: ["spikes/agent-api/local-mcp/**/*.test.ts"] } };
});
