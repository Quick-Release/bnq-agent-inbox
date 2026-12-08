/**
 * Infrastructure (ADR 0003). Spike 0002 deploys only the `skeleton` stage, on
 * the test zone quickcloud.dev. Zone-wide Email Routing (MX/SPF) is switched on
 * and off outside this stack: destroying Alchemy's `Email.Routing` resource
 * disables routing for the whole zone.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack, Stage } from "alchemy";
import { localState } from "alchemy/State/LocalState";
import { Config, Effect, Redacted } from "effect";
import { agentActionLimits, agentRateLimits, identityLimits } from "./identity-limits.ts";
import { INBOX_RATE_LIMIT_NAMESPACE_ID, ingestionLimits } from "./ingestion-limits.ts";

const ALLOWED_STAGES = ["skeleton"] as const;
/**
 * Per stage: drop query strings (search text `q`, `from=`) from invocation
 * logs and traces. Off by default; invocation logs stay on either way (ADR
 * 0011). The switch to flip if the lawyer/DPO objects to keeping them 7 days.
 */
const REDACT_QUERY_STRING: Record<(typeof ALLOWED_STAGES)[number], boolean> = { skeleton: false };
const MAIL_DOMAIN = "quickcloud.dev";
/** The mail domain's zone id, from the environment (docs/agents/cloudflare-credentials.md). */
const ZONE_ID = process.env.MAIL_ZONE_ID ?? "";
const PREFIX = "bnq-agent-inbox-skeleton";
/**
 * The agent API's hostname (`/v1` and `/mcp`), bound to the Worker as a
 * Cloudflare custom domain (Cloudflare creates its DNS record and
 * certificate). The name `agent-inbox` is reserved in the address rules.
 * Production is `agent-inbox.bnq.pt`.
 */
const AGENT_HOSTNAME = `agent-inbox.${MAIL_DOMAIN}`;
/**
 * The account's Secrets Store (ADR 0008), found by name so no id is committed.
 * Cloudflare allows one store per account.
 */
const SECRETS_STORE = "default_secrets_store";
/**
 * The Secrets Store name of a stage's host-check API token (ADR 0001, amended
 * 2026-12-08): non-expiring, account-owned, DNS Read on the stage's mail zone
 * only, one per stage (ADR 0008's named exception); `skeleton` reads
 * `BNQ_AGENT_INBOX_SKELETON_DNS_READ_TOKEN`. CREATE THIS SECRET IN SECRETS
 * STORE BEFORE DEPLOYING: the deploy fails when the lookup finds no secret of
 * this name.
 */
const dnsReadTokenSecret = (stage: string) => `BNQ_AGENT_INBOX_${stage.toUpperCase()}_DNS_READ_TOKEN`;

/**
 * ADR 0008: secret values never enter Alchemy, because Alchemy writes them in
 * plaintext to its state. Secrets live in Secrets Store and are bound with
 * `Cloudflare.SecretsStore.Secret.lookup(...)`, which carries no value.
 */
const assertNoSecretValues = (env: Record<string, unknown>) => {
  const offending = Object.entries(env)
    .filter(([, value]) => Config.isConfig(value) || Redacted.isRedacted(value))
    .map(([name]) => name);
  return offending.length === 0
    ? Effect.void
    : Effect.die(`Secret values in Worker env (${offending.join(", ")}); bind them from Secrets Store instead (ADR 0008)`);
};

/** The agent API's Rate Limiting bindings (ADR 0006), from the same configuration as the tests. */
const agentRateLimitBindings = () => ({
  AGENT_READ_LIMIT: rateLimit("AGENT_READ_LIMIT"),
  AGENT_ACT_LIMIT: rateLimit("AGENT_ACT_LIMIT"),
  AUTH_FAIL_LIMIT: rateLimit("AUTH_FAIL_LIMIT"),
});

const rateLimit = (name: keyof typeof agentRateLimits) => {
  const { namespaceId, limit, period } = agentRateLimits[name];
  return Cloudflare.RateLimit(name, { namespaceId, simple: { limit, period } });
};

export default Stack(
  "bnq-agent-inbox",
  { providers: Cloudflare.providers(), state: localState() },
  Effect.gen(function* () {
    const stage = yield* Stage;
    if (!(ALLOWED_STAGES as ReadonlyArray<string>).includes(stage)) {
      return yield* Effect.die(`Refusing to deploy stage '${stage}'; allowed: ${ALLOWED_STAGES.join(", ")}`);
    }
    if (ZONE_ID === "") return yield* Effect.die(`Set MAIL_ZONE_ID to the zone id of ${MAIL_DOMAIN}`);

    const control = yield* Cloudflare.D1.Database("Control", {
      name: `${PREFIX}-control`,
      jurisdiction: "eu",
      migrations: "./migrations/control",
    });
    const mail = yield* Cloudflare.R2.Bucket("Mail", { name: `${PREFIX}-mail`, jurisdiction: "eu" });
    const ingest = yield* Cloudflare.Queues.Queue("Ingest", { name: `${PREFIX}-ingest`, jurisdiction: "eu" });
    const deadLetter = yield* Cloudflare.Queues.Queue("IngestDeadLetter", {
      name: `${PREFIX}-ingest-dlq`,
      jurisdiction: "eu",
    });

    const secretsStore = Cloudflare.SecretsStore.Store.lookup({ name: SECRETS_STORE });

    const workerEnv = {
      CONTROL: control,
      MAIL: mail,
      INGEST: ingest,
      INBOX_RATE_LIMIT: Cloudflare.RateLimit("INBOX_RATE_LIMIT", {
        namespaceId: INBOX_RATE_LIMIT_NAMESPACE_ID,
        simple: { limit: ingestionLimits.rateLimit.requests, period: ingestionLimits.rateLimit.periodSeconds },
      }),
      ...agentRateLimitBindings(),
      INBOX: {
        kind: "Cloudflare.DurableObject" as const,
        name: "InboxDO",
        className: "InboxDO",
        storage: "sqlite" as const,
      },
      // The deletion Workflow (ADR 0005): instance id = inbox id, so a repeated delete starts no second run.
      INBOX_DELETION: Cloudflare.Workflow("InboxDeletion", {
        workflowName: `${PREFIX}-inbox-deletion`,
        className: "InboxDeletionWorkflow",
        jurisdiction: "eu",
      }),
      MAIL_DOMAIN,
      // The host check (ADR 0001) lists this zone's DNS records; a zone id is not a secret.
      MAIL_ZONE_ID: ZONE_ID,
      // By reference: Alchemy holds only the secret's id and name, never its value (ADR 0008).
      DNS_READ_TOKEN: Cloudflare.SecretsStore.Secret.lookup({ storeId: secretsStore.storeId, name: dnsReadTokenSecret(stage) }),
      AGENT_HOSTNAME,
      DEAD_LETTER_QUEUE: `${PREFIX}-ingest-dlq`,
      INGESTION_LIMITS: ingestionLimits,
      IDENTITY_LIMITS: identityLimits,
      AGENT_ACTION_LIMITS: agentActionLimits,
    };
    yield* assertNoSecretValues(workerEnv);

    const worker = yield* Cloudflare.Worker("Inbox", {
      name: PREFIX,
      main: "./src/index.ts",
      compatibility: { date: "2026-11-25", flags: ["nodejs_compat"] },
      workersDev: false,
      // The agent API's only public entry; the zone is pinned so no zone lookup is needed.
      domain: { name: AGENT_HOSTNAME, zoneId: ZONE_ID },
      // Mail is swept only after an hour, so every 15 minutes is enough.
      crons: ["*/15 * * * *"],
      observability: {
        logs: { enabled: true, invocationLogs: true },
        redactQueryString: REDACT_QUERY_STRING[stage as (typeof ALLOWED_STAGES)[number]],
      },
      env: workerEnv,
    });

    yield* Cloudflare.Queues.Consumer("IngestConsumer", {
      queueId: ingest.queueId,
      scriptName: worker.workerName,
      deadLetterQueue: deadLetter.queueName,
      settings: { batchSize: 1, maxRetries: 3, maxWaitTimeMs: 1000 },
    });
    yield* Cloudflare.Queues.Consumer("DeadLetterConsumer", {
      queueId: deadLetter.queueId,
      scriptName: worker.workerName,
      settings: { batchSize: 1 },
    });

    // Points the zone's catch-all at the Worker. On destroy Alchemy restores
    // the catch-all to its state before it managed it.
    yield* Cloudflare.Email.CatchAll("CatchAll", {
      zone: ZONE_ID,
      name: "bnq-agent-inbox skeleton",
      actions: [{ type: "worker", value: [worker.workerName] }],
    });

    // Sending domain for self-sent test mail; records live under send.quickcloud.dev only.
    const sending = yield* Cloudflare.Email.SendingSubdomain("Sending", {
      zoneId: ZONE_ID,
      name: `send.${MAIL_DOMAIN}`,
    });

    return {
      workerName: worker.workerName,
      d1: control.databaseId,
      sendingSubdomain: sending.name,
      agentUrl: worker.url,
    };
  }),
);
