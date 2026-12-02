import type { Env, IngestMessage } from "./env.ts";
import { handleEmail, handleQueue } from "./ingest.ts";
import { reconcileRawMail } from "./reconcile.ts";

export { InboxDO } from "./inbox-do.ts";
export { ProvisioningEntrypoint } from "./provisioning.ts";

export default {
  // No public HTTP surface yet; the agent API (Effect HttpApi) comes later.
  fetch: () => new Response("Not found", { status: 404 }),
  email: (message, env) => handleEmail(message, env),
  queue: (batch, env) => handleQueue(batch, env),
  scheduled: (controller, env) => reconcileRawMail(controller.scheduledTime, env),
} satisfies ExportedHandler<Env, IngestMessage>;
