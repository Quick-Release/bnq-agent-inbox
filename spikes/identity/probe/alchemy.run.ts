/**
 * Spike 0005 probe stack (questions 6–10). workers.dev only: no zone, no DNS,
 * no mail. Fake data only; destroy afterwards. The probe key's SHA-256 comes
 * from the environment (PROBE_KEY_SHA256); the key itself never enters Alchemy.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack } from "alchemy";
import { localState } from "alchemy/State/LocalState";
import { Effect } from "effect";

const PREFIX = "bnq-agent-inbox-spike-identity";
const KEY_HASH = process.env.PROBE_KEY_SHA256 ?? "";

const limiter = (name: string, namespaceId: string) =>
  Cloudflare.RateLimit(name, { namespaceId, simple: { limit: 5, period: 10 } });

export default Stack(
  PREFIX,
  { providers: Cloudflare.providers(), state: localState() },
  Effect.gen(function* () {
    if (!/^[0-9a-f]{64}$/.test(KEY_HASH)) return yield* Effect.die("Set PROBE_KEY_SHA256");
    const db = yield* Cloudflare.D1.Database("Db", { name: `${PREFIX}-db`, jurisdiction: "eu" });
    const replicated = yield* Cloudflare.D1.Database("DbReplicated", {
      name: `${PREFIX}-db-replicated`,
      jurisdiction: "eu",
      readReplication: { mode: "auto" },
    });
    const mail = yield* Cloudflare.R2.Bucket("Mail", { name: `${PREFIX}-mail`, jurisdiction: "eu" });
    const worker = yield* Cloudflare.Worker("Probe", {
      name: PREFIX,
      main: "./src/index.ts",
      compatibility: { date: "2026-11-25", flags: ["nodejs_compat"] },
      workersDev: true,
      observability: { logs: { enabled: true, invocationLogs: true } },
      env: {
        DB: db,
        DB_REPLICATED: replicated,
        MAIL: mail,
        PROBE_DO: { kind: "Cloudflare.DurableObject" as const, name: "ProbeDO", className: "ProbeDO", storage: "sqlite" as const },
        DELETE_INBOX: Cloudflare.Workflow("DeleteInbox", { className: "DeleteInbox", jurisdiction: "eu" }),
        CALLEE: Cloudflare.WorkerEntrypoint("Callee"),
        RL_READ: limiter("RL_READ", "5001"),
        RL_ACT: limiter("RL_ACT", "5002"),
        RL_AUTH_FAIL: limiter("RL_AUTH_FAIL", "5003"),
        RL_INGEST: limiter("RL_INGEST", "5004"),
        RL_SPARE: limiter("RL_SPARE", "5005"),
        PROBE_KEY_SHA256: KEY_HASH,
      },
    });
    // Question 8 across Workers, as Banquinha would call (ADR 0004).
    const caller = yield* Cloudflare.Worker("Caller", {
      name: `${PREFIX}-caller`,
      main: "./src/caller.ts",
      compatibility: { date: "2026-11-25", flags: ["nodejs_compat"] },
      workersDev: true,
      observability: { logs: { enabled: true, invocationLogs: true } },
      env: { CALLEE: Cloudflare.WorkerEntrypoint(worker, "Callee"), PROBE_KEY_SHA256: KEY_HASH },
    });
    return { url: worker.url, workerName: worker.workerName, callerUrl: caller.url };
  }),
);
