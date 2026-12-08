import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { INBOX_RATE_LIMIT_NAMESPACE_ID, ingestionLimits } from "./ingestion-limits.ts";
import { agentActionLimits, agentRateLimits, identityLimits } from "./identity-limits.ts";
import { fakeDoh } from "./test/fake-doh.ts";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations/control");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.test.jsonc" },
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations, INGESTION_LIMITS: ingestionLimits, IDENTITY_LIMITS: identityLimits, AGENT_ACTION_LIMITS: agentActionLimits },
          // Tests never reach a real resolver: DNS-over-HTTPS answers come from a fake.
          serviceBindings: { DNS_RESOLVER: fakeDoh },
          // The same limiter as the Alchemy stack, from the same configuration.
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
      include: ["test/**/*.test.ts"],
      setupFiles: ["test/setup.ts"],
      // The inbox Durable Object runs in the test's isolate, so workerd also
      // reports each refusal it throws across RPC as an uncaught exception.
      // The tests assert those refusals at the caller; ignore only them.
      onUnhandledError: (error) => !isInboxRefusal(error),
    },
  };
});
