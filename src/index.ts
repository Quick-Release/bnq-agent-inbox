import { handleAgentFetch } from "./agent-api.ts";
import { handleMcpFetch, MCP_PATH } from "./agent-mcp.ts";
import { handleDot, isDotPath } from "./dot-oauth.ts";
import type { Env, FeedFetchMessage, IngestMessage } from "./env.ts";
import { handleFeedQueue } from "./feed-consumer.ts";
import { handleEmail, handleQueue } from "./ingest.ts";
import { handleScheduled } from "./scheduled.ts";

export { InboxDeletionWorkflow } from "./inbox-deletion.ts";
export { InboxDO } from "./inbox-do.ts";
export { ProvisioningEntrypoint } from "./provisioning.ts";

export default {
  // The agent API (ADR 0006): MCP on `/mcp`, the HTTP API on everything else.
  // Served on its custom domain, `AGENT_HOSTNAME` (alchemy.run.ts).
  fetch: (request, env, ctx) => {
    const path = new URL(request.url).pathname;
    if (isDotPath(path)) return handleDot(request, env);
    return path === MCP_PATH ? handleMcpFetch(request, env, ctx) : handleAgentFetch(request, env, ctx);
  },
  email: (message, env) => handleEmail(message, env),
  // Two queues and their dead-letter queues; the feed-fetch pair by name.
  queue: (batch, env) =>
    batch.queue === env.FEED_FETCH_QUEUE || batch.queue === env.FEED_DEAD_LETTER_QUEUE
      ? handleFeedQueue(batch as MessageBatch<FeedFetchMessage>, env)
      : handleQueue(batch as MessageBatch<IngestMessage>, env),
  scheduled: (controller, env) => handleScheduled(controller.scheduledTime, env),
} satisfies ExportedHandler<Env, IngestMessage | FeedFetchMessage>;
