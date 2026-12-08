import { readdirSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { INBOX_RATE_LIMIT_NAMESPACE_ID, ingestionLimits } from "./ingestion-limits.ts";
import { agentActionLimits, agentRateLimits, identityLimits } from "./identity-limits.ts";
import { fakeDoh } from "./test/fake-doh.ts";

/**
 * `InboxRefusalCode` in `src/inbox-do.ts`, which this Node-side config cannot
 * import (it needs `cloudflare:workers`), and the error a purged object aborts with.
 */
const INBOX_REFUSALS: ReadonlySet<string> = new Set(["inbox_not_provisioned", "inbox_deleting", "inbox_not_deleting"]);
const isInboxRefusal = (error: unknown) => {
  const { code, message } = (error ?? {}) as { readonly code?: unknown; readonly message?: unknown };
  return INBOX_REFUSALS.has(code as string) || message === "inbox purged";
};

/**
 * `@cloudflare/vitest-plugin` 1.10.2 cannot reuse a pool worker for a second
 * file: the reused worker "exited unexpectedly" and its file never runs. One
 * worker per test file avoids reuse (Vitest's default is one per CPU less one).
 */
const testFiles = readdirSync(new URL("./test/", import.meta.url), { recursive: true })
  .filter((name) => String(name).endsWith(".test.ts")).length;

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
      maxWorkers: testFiles,
      setupFiles: ["test/setup.ts"],
      // The inbox Durable Object runs in the test's isolate, so workerd also
      // reports each refusal it throws across RPC as an uncaught exception.
      // The tests assert those refusals at the caller; ignore only them.
      onUnhandledError: (error) => !isInboxRefusal(error),
    },
  };
});
