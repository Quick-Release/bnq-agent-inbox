/**
 * Infrastructure (ADR 0003, ADR 0012). The stages are the table in
 * `stages.ts`: `skeleton` on the test zone quickcloud.dev, `production` on
 * bnq.pt, which deploys only from a clean `main` whose CI passed
 * (`production-guard.ts`). Zone-wide Email Routing (MX/SPF) is switched on
 * and off outside this stack: destroying Alchemy's `Email.Routing` resource
 * disables routing for the whole zone.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack, Stage } from "alchemy";
import * as Output from "alchemy/Output";
import { localState } from "alchemy/State/LocalState";
import { Config, Effect, Redacted } from "effect";
import { MONITORS } from "./alerts.ts";
import { agentActionLimits, agentRateLimits, identityLimits } from "./identity-limits.ts";
import { INBOX_RATE_LIMIT_NAMESPACE_ID, ingestionLimits } from "./ingestion-limits.ts";
import { mailBackstopRule, retentionLimits } from "./retention-limits.ts";
import { guardRelease } from "./production-guard.ts";
import { gitReleaseChecks } from "./production-guard-git.ts";
import { resolveStage } from "./stages.ts";
import { checkStateBackend, STATE_STORE_WORKER, stateBackend } from "./state-store.ts";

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

/**
 * ADR 0012: encrypted state in our account, under its own Worker
 * (`state-store.ts`). Local until the `skeleton` state is moved there;
 * `BNQ_AGENT_INBOX_STATE=cloudflare` switches (docs/features/14-infrastructure.md).
 * Any other stage refuses local state (`checkStateBackend`).
 * Pinned to `CLOUDFLARE_ACCOUNT_ID` when set, so another login can't reach another account's store.
 */
const state = () =>
  stateBackend(process.env) === "cloudflare"
    ? Cloudflare.state({
        workerName: STATE_STORE_WORKER,
        ...(process.env.CLOUDFLARE_ACCOUNT_ID ? { accountId: process.env.CLOUDFLARE_ACCOUNT_ID } : {}),
      })
    : localState();

export default Stack(
  "bnq-agent-inbox",
  { providers: Cloudflare.providers(), state: state() },
  Effect.gen(function* () {
    const stage = yield* Stage;
    // Refuses an unknown stage, or a missing zone id or alert address (from the stage's Sigillo env).
    const config = yield* Effect.sync(() => resolveStage(stage, process.env));
    // Only `skeleton` may still run on local state (ADR 0012).
    yield* Effect.sync(() => checkStateBackend(config.name, stateBackend(process.env)));
    if (config.releaseGuard) yield* Effect.sync(() => guardRelease(gitReleaseChecks));
    /**
     * AGENT_HOSTNAME is the agent API's hostname (`/v1` and `/mcp`), bound to
     * the Worker as a Cloudflare custom domain (Cloudflare creates its DNS
     * record and certificate). The name `agent-inbox` is reserved in the
     * address rules.
     */
    const { mailDomain: MAIL_DOMAIN, zoneId: ZONE_ID, prefix: PREFIX, agentHostname: AGENT_HOSTNAME } = config;

    const control = yield* Cloudflare.D1.Database("Control", {
      name: `${PREFIX}-control`,
      jurisdiction: "eu",
      migrations: "./migrations/control",
    });
    const mail = yield* Cloudflare.R2.Bucket("Mail", {
      name: `${PREFIX}-mail`,
      jurisdiction: "eu",
      // A backstop only (ADR 0010): retention deletes through each inbox's cleanup alarm; this catches what that missed.
      lifecycleRules: [mailBackstopRule],
    });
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
      RETENTION_LIMITS: retentionLimits,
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
        // Workers Issues: error-level events and failed invocations (ADR 0011).
        issues: { enabled: true },
        redactQueryString: config.redactQueryString,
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
      name: `bnq-agent-inbox ${stage}`,
      actions: [{ type: "worker", value: [worker.workerName] }],
    });

    // Sending domain for self-sent test mail; records live under send.<mail domain> only. Never on production.
    const sending = config.testSendingSubdomain
      ? yield* Cloudflare.Email.SendingSubdomain("Sending", { zoneId: ZONE_ID, name: `send.${MAIL_DOMAIN}` })
      : undefined;

    // Alerts as code (ADR 0011), the same on every stage, all e-mailed to the
    // stage's alert address (from Sigillo, never committed).
    const alertMail = { email: [{ id: config.alertEmail }] };
    const issuePolicy = yield* Cloudflare.Alerting.NotificationPolicy("IssuePolicy", {
      name: `${PREFIX} issues`,
      alertType: "workers_observability_real_time_issue",
      mechanisms: alertMail,
    });
    yield* Cloudflare.Workers.IssueAutomation("IssueAutomation", {
      name: `${PREFIX} new issue`,
      policyId: issuePolicy.policyId,
      service: worker.workerName,
      afterOccurrences: 1,
    });
    // The queries name ids Cloudflare assigns, so they are built once those exist.
    const monitorTargets = Output.all(worker.accountId, worker.workerName, ingest.queueId, deadLetter.queueId);
    for (const monitor of MONITORS) {
      yield* Cloudflare.Alerting.CustomAlert(`Monitor-${monitor.key}`, {
        name: `${PREFIX} ${monitor.key}`,
        description: monitor.description,
        query: monitorTargets.pipe(
          Output.map(([accountTag, scriptName, ingestQueueId, deadLetterQueueId]) =>
            monitor.query({ accountTag, scriptName, ingestQueueId, deadLetterQueueId }),
          ),
        ),
        trigger: monitor.trigger,
        every: "1m",
        mechanisms: alertMail,
      });
    }

    return {
      workerName: worker.workerName,
      d1: control.databaseId,
      sendingSubdomain: sending?.name,
      agentUrl: worker.url,
    };
  }),
);
