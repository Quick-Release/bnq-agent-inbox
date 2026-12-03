// Spike 0005 local probes: the repo's test pool, with the spike's tests only.
// Run from the repo root: npx vitest run --config spikes/identity/vitest.config.ts
import base from "../../vitest.config.ts";
import { defineConfig } from "vitest/config";

export default defineConfig(async (env) => {
  const resolved: any = typeof base === "function" ? await (base as any)(env) : base;
  return { ...resolved, test: { ...resolved.test, include: ["spikes/identity/**/*.test.ts"] } };
});
