// Spike 0006 local probes (questions 1–5): the repo's test pool, but with the
// probe Worker (`worker.ts`: the product Worker plus probe Durable Objects) and
// only the spike's tests.
// Run from the repo root: npx vitest run --config spikes/agent-api/local-read-actions/vitest.config.ts
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { agentRateLimits, identityLimits } from "../../../identity-limits.ts";
import { INBOX_RATE_LIMIT_NAMESPACE_ID, ingestionLimits } from "../../../ingestion-limits.ts";
import { fakeDoh } from "../../../test/fake-doh.ts";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations/control");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./spikes/agent-api/local-read-actions/wrangler.jsonc" },
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations, INGESTION_LIMITS: ingestionLimits, IDENTITY_LIMITS: identityLimits },
          serviceBindings: { DNS_RESOLVER: fakeDoh },
          ratelimits: {
            INBOX_RATE_LIMIT: {
              namespace_id: INBOX_RATE_LIMIT_NAMESPACE_ID,
              simple: { limit: ingestionLimits.rateLimit.requests, period: ingestionLimits.rateLimit.periodSeconds },
            },
            ...Object.fromEntries(
              Object.entries(agentRateLimits).map(([name, { namespaceId, limit, period }]) => [
                name,
                { namespace_id: namespaceId, simple: { limit, period } },
              ]),
            ),
          },
        },
      }),
    ],
    test: {
      include: ["spikes/agent-api/local-read-actions/**/*.test.ts"],
      setupFiles: ["test/setup.ts"],
      testTimeout: 600_000,
      // As the repo config: refusals thrown across RPC also surface as uncaught.
      onUnhandledError: (error: { code?: unknown }) =>
        !(error && typeof error === "object" && typeof error.code === "string" && error.code.startsWith("inbox_")),
    },
  };
});
