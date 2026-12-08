import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { INBOX_RATE_LIMIT_NAMESPACE_ID, ingestionLimits } from "./ingestion-limits.ts";
import { agentRateLimits, identityLimits } from "./identity-limits.ts";
import { fakeDoh } from "./test/fake-doh.ts";

/** `InboxRefusalCode` in `src/inbox-do.ts`, which this Node-side config cannot import (it needs `cloudflare:workers`). */
const INBOX_REFUSALS: ReadonlySet<string> = new Set(["inbox_not_provisioned", "inbox_deleting", "inbox_not_deleting"]);

/**
 * An error the inbox Durable Object raises on purpose, as vitest receives it:
 * a coded refusal, or the reset `purge()` ends with (`ctx.abort("inbox purged")`).
 */
const isExpectedInboxError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const { code, message, durableObjectReset } = error as { readonly code?: unknown; readonly message?: unknown; readonly durableObjectReset?: unknown };
  return INBOX_REFUSALS.has(code as string) || (durableObjectReset === true && message === "inbox purged");
};

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations/control");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.test.jsonc" },
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations, INGESTION_LIMITS: ingestionLimits, IDENTITY_LIMITS: identityLimits },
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
      // reports each refusal it throws across RPC, and the abort that ends a
      // purge, as an uncaught exception. The tests assert those at the caller;
      // ignore only them.
      onUnhandledError: (error) => !isExpectedInboxError(error),
    },
  };
});
