/**
 * Infrastructure (ADR 0003, ADR 0012). The stages are the table in
 * `stages.ts`: `skeleton` on the test zone quickcloud.dev, `production` on
 * bnq.pt, which deploys only from a clean `main` whose CI passed
 * (`production-guard.ts`). Zone-wide Email Routing (MX/SPF) is switched on
 * and off outside this stack: destroying Alchemy's `Email.Routing` resource
 * disables routing for the whole zone.
 */
import { createHash } from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack, Stage } from "alchemy";
import * as Output from "alchemy/Output";
import { localState } from "alchemy/State/LocalState";
import { Config, Effect, Redacted } from "effect";
import { stageMonitors } from "./alerts.ts";
import { stageCatchAll } from "./catch-all.ts";
import { feedLimits } from "./feed-limits.ts";
import { agentActionLimits, agentRateLimits, identityLimits } from "./identity-limits.ts";
import { INBOX_RATE_LIMIT_NAMESPACE_ID, ingestionLimits } from "./ingestion-limits.ts";
import { workerObservability } from "./observability.ts";
import { mailBackstopRule, privacyProofRules, retentionLimits } from "./retention-limits.ts";
import { guardRelease } from "./production-guard.ts";
import { gitReleaseChecks } from "./production-guard-git.ts";
import { resolveStage } from "./stages.ts";
import { checkStateBackend, SECRETS_STORE, STATE_STORE_WORKER, stateBackend } from "./state-store.ts";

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
 * (`state-store.ts`), the default since the `skeleton` state moved there (#64).
 * `BNQ_AGENT_INBOX_STATE=local` falls back to local state for `skeleton` only
 * (docs/features/14-infrastructure.md); any other stage refuses it (`checkStateBackend`).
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
    // Proof of privacy requests (ADR 0019): apart from the mail, no public access, write-once.
    const privacyProof = yield* Cloudflare.R2.Bucket("PrivacyProof", {
      name: `${PREFIX}-privacy-proof`,
      jurisdiction: "eu",
      ...privacyProofRules(config.privacyProofDays),
    });
    const ingest = yield* Cloudflare.Queues.Queue("Ingest", { name: `${PREFIX}-ingest`, jurisdiction: "eu" });
    const deadLetter = yield* Cloudflare.Queues.Queue("IngestDeadLetter", {
      name: `${PREFIX}-ingest-dlq`,
      jurisdiction: "eu",
    });

    // Feeds (ADR 0016): one message per due subscription, with its own dead-letter queue.
    const feedFetch = yield* Cloudflare.Queues.Queue("FeedFetch", { name: `${PREFIX}-feed-fetch`, jurisdiction: "eu" });
    const feedDeadLetter = yield* Cloudflare.Queues.Queue("FeedFetchDeadLetter", {
      name: `${PREFIX}-feed-fetch-dlq`,
      jurisdiction: "eu",
    });

    const secretsStore = Cloudflare.SecretsStore.Store.lookup({ name: SECRETS_STORE });

    // Pin the owner-approved inbox independently of the OAuth credentials.
    // Only its digest enters the stack. The live address stays in Banquinha.
    const dotInbox = stage === "production" ? process.env.DOT_INBOX_ID : process.env.DOT_TEST_INBOX_ID;
    const dotEnabled = process.env.DOT_OAUTH_STAGE === stage;
    if (dotEnabled && !dotInbox) return yield* Effect.die("Missing approved Dot inbox ID for this stage");

    const workerEnv = {
      CONTROL: control,
      MAIL: mail,
      PRIVACY_PROOF: privacyProof,
      INGEST: ingest,
      FEED_FETCH: feedFetch,
      // Any recipient, as the public writes in, but only from the attended addresses (ADR 0019).
      STAFF_EMAIL: Cloudflare.Email.SendEmail("STAFF_EMAIL", { allowedSenderAddresses: [...config.attendedAddresses] }),
      STAFF_SCREEN_URL: config.staffScreenUrl,
      // Workers AI directly, never through an AI Gateway, whose logs would keep the mail (ADR 0020).
      AI: Cloudflare.Workers.AI(),
      ASSISTED_ADDRESSES: [...config.assistedAddresses],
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
      // Operator registration refuses an older Worker, even if D1 migrated first.
      CUSTOM_MAIL_DOMAINS_VERSION: "1",
      // The host check (ADR 0001) lists this zone's DNS records; a zone id is not a secret.
      MAIL_ZONE_ID: ZONE_ID,
      // By reference: Alchemy holds only the secret's id and name, never its value (ADR 0008).
      DNS_READ_TOKEN: Cloudflare.SecretsStore.Secret.lookup({ storeId: secretsStore.storeId, name: dnsReadTokenSecret(stage) }),
      ...(dotEnabled && dotInbox ? {
        DOT_INBOX_DIGEST: createHash("sha256").update(dotInbox).digest("base64url"),
        DOT_OAUTH: Cloudflare.SecretsStore.Secret.lookup({
          storeId: secretsStore.storeId, name: `BNQ_AGENT_INBOX_${stage.toUpperCase()}_DOT_OAUTH`,
        }),
      } : {}),
      AGENT_HOSTNAME,
      DEAD_LETTER_QUEUE: `${PREFIX}-ingest-dlq`,
      FEED_FETCH_QUEUE: `${PREFIX}-feed-fetch`,
      FEED_DEAD_LETTER_QUEUE: `${PREFIX}-feed-fetch-dlq`,
      INGESTION_LIMITS: ingestionLimits,
      IDENTITY_LIMITS: identityLimits,
      AGENT_ACTION_LIMITS: agentActionLimits,
      RETENTION_LIMITS: retentionLimits,
      FEED_LIMITS: feedLimits,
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
      // ADR 0011; what each setting is for is in observability.ts.
      observability: workerObservability(),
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

    yield* Cloudflare.Queues.Consumer("FeedFetchConsumer", {
      queueId: feedFetch.queueId,
      scriptName: worker.workerName,
      deadLetterQueue: feedDeadLetter.queueName,
      settings: { batchSize: 1, maxRetries: 3, maxWaitTimeMs: 1000 },
    });
    yield* Cloudflare.Queues.Consumer("FeedFetchDeadLetterConsumer", {
      queueId: feedDeadLetter.queueId,
      scriptName: worker.workerName,
      settings: { batchSize: 1 },
    });

    // Points the zone's catch-all at the Worker where the stage's `catchAll`
    // flag is on (#132). Removing it, by destroy or by turning the flag off,
    // restores the catch-all to its state before Alchemy managed it.
    const catchAll = stageCatchAll(config, worker.workerName);
    if (catchAll !== undefined) yield* Cloudflare.Email.CatchAll("CatchAll", catchAll);

    // Sending domain for self-sent test mail; records live under send.<mail domain> only. Never on production.
    const sending = config.testSendingSubdomain
      ? yield* Cloudflare.Email.SendingSubdomain("Sending", { zoneId: ZONE_ID, name: `send.${MAIL_DOMAIN}` })
      : undefined;

    // Alerts as code (ADR 0011), all e-mailed to the stage's alert address
    // (from Sigillo, never committed), and on `skeleton` optionally to an inbox
    // an agent reads (`agentAlertEmail`). Workers Issues on every stage; the
    // Monitors only where the stage's `monitors` flag is on (#131).
    const alertAddresses = config.agentAlertEmail === undefined ? [config.alertEmail] : [config.alertEmail, config.agentAlertEmail];
    const alertMail = { email: alertAddresses.map((id) => ({ id })) };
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
    // The queries name the account and the Worker, known once the Worker exists.
    const monitorTargets = Output.all(worker.accountId, worker.workerName);
    for (const monitor of stageMonitors(config)) {
      yield* Cloudflare.Alerting.CustomAlert(`Monitor-${monitor.key}`, {
        name: `${PREFIX} ${monitor.key}`,
        description: monitor.description,
        query: monitorTargets.pipe(Output.map(([accountTag, scriptName]) => monitor.query({ accountTag, scriptName }))),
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
