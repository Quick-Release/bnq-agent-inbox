import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { INBOX_RATE_LIMIT_NAMESPACE_ID, ingestionLimits } from "./ingestion-limits.ts";
import { feedLimits } from "./feed-limits.ts";
import { agentActionLimits, agentRateLimits, identityLimits } from "./identity-limits.ts";
import { retentionLimits } from "./retention-limits.ts";
import { TEST_DNS_READ_TOKEN, TEST_ZONE_ID, TEST_ZONE_RECORDS } from "./test/dns-zone.ts";
import { fakeDnsRecordsApi } from "./test/fake-dns-records.ts";
import { fakeFeedHost } from "./test/fake-feed-host.ts";

/** `InboxRefusalCode` in `src/inbox-do.ts`, which this Node-side config cannot import (it needs `cloudflare:workers`). */
const INBOX_REFUSALS: ReadonlySet<string> = new Set(["inbox_not_provisioned", "inbox_deleting", "inbox_not_deleting"]);

/** An error the inbox Durable Object raises on purpose, as vitest receives it: a coded refusal. */
const isExpectedInboxError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && INBOX_REFUSALS.has((error as { readonly code?: unknown }).code as string);

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations/control");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.test.jsonc" },
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations, INGESTION_LIMITS: ingestionLimits, IDENTITY_LIMITS: identityLimits, AGENT_ACTION_LIMITS: agentActionLimits, RETENTION_LIMITS: retentionLimits, FEED_LIMITS: feedLimits },
          // Tests never reach Cloudflare: the host check asks a fake DNS records API (test/dns-zone.ts).
          // Seam A (spec #195): every other outbound fetch, the feed fetcher's included, goes to a scripted fake feed host.
          outboundService: fakeFeedHost(),
          serviceBindings: { DNS_RECORDS_API: fakeDnsRecordsApi({ zoneId: TEST_ZONE_ID, token: TEST_DNS_READ_TOKEN, records: TEST_ZONE_RECORDS }) },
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
      // With the on-disk module cache, a pool worker's runner asks Vitest for a
      // "warm modules" snapshot of every already-transformed module, and
      // @cloudflare/vitest-plugin inlines all their code (twice: url and id)
      // into one WebSocket message to workerd. Once a file starts after others
      // have loaded the graph (more files than workers, or a reused worker),
      // that message is ~38 MB, workerd refuses it (1009 "Message is too
      // large"), the worker exits, and that file's tests silently never run.
      // Without the cache the snapshot is empty and modules are fetched one by one.
      fsModuleCache: false,
      // The inbox Durable Object runs in the test's isolate, so workerd also
      // reports each refusal it throws across RPC as an uncaught exception.
      // The tests assert those at the caller; ignore only them.
      onUnhandledError: (error) => !isExpectedInboxError(error),
    },
  };
});
