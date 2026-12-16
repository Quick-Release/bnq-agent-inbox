// Spike 0009 local probes: feed parsing inside workerd (the Workers vitest pool).
// Run from the repo root: npx vitest run --config spikes/feeds/local/vitest.config.ts
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./spikes/feeds/local/wrangler.jsonc" } })],
  test: { include: ["spikes/feeds/local/**/*.test.ts"], testTimeout: 600_000 },
});
