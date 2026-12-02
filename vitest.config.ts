import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { ingestionLimits } from "./ingestion-limits.ts";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations/control");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.test.jsonc" },
        miniflare: { bindings: { TEST_MIGRATIONS: migrations, INGESTION_LIMITS: ingestionLimits } },
      }),
    ],
    test: { include: ["test/**/*.test.ts"], setupFiles: ["test/setup.ts"] },
  };
});
