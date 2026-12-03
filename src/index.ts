import { handleAgentFetch } from "./agent-api.ts";
import type { Env, IngestMessage } from "./env.ts";
import { handleEmail, handleQueue } from "./ingest.ts";
import { handleScheduled } from "./scheduled.ts";

export { InboxDeletionWorkflow } from "./inbox-deletion.ts";
export { InboxDO } from "./inbox-do.ts";
export { ProvisioningEntrypoint } from "./provisioning.ts";

export default {
  // The agent API (ADR 0006). Its public hostname and route are feature 14.
  fetch: (request, env, ctx) => handleAgentFetch(request, env, ctx),
  email: (message, env) => handleEmail(message, env),
  queue: (batch, env) => handleQueue(batch, env),
  scheduled: (controller, env) => handleScheduled(controller.scheduledTime, env),
} satisfies ExportedHandler<Env, IngestMessage>;
