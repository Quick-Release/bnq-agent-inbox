/**
 * Spike 0006 probe stack (questions 7–13). workers.dev only: no zone, no DNS,
 * no mail. Synthetic data only; destroy afterwards. The probe key's SHA-256
 * comes from the environment (PROBE_KEY_SHA256); the key itself never enters
 * Alchemy. PLACEMENT=smart redeploys the same Worker with Smart Placement.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack, Stage } from "alchemy";
import { localState } from "alchemy/State/LocalState";
import { Effect } from "effect";

const PREFIX = "bnq-agent-inbox-spike-agent-api";
const KEY_HASH = process.env.PROBE_KEY_SHA256 ?? "";
const SMART = process.env.PLACEMENT === "smart";

export default Stack(
  PREFIX,
  { providers: Cloudflare.providers(), state: localState() },
  Effect.gen(function* () {
    const stage = yield* Stage;
    if (stage !== "spike-agent-api") return yield* Effect.die(`Refusing stage '${stage}'; only spike-agent-api`);
    if (!/^[0-9a-f]{64}$/.test(KEY_HASH)) return yield* Effect.die("Set PROBE_KEY_SHA256");
    // The product's control schema, so the product's authenticate() runs unchanged.
    const control = yield* Cloudflare.D1.Database("Control", {
      name: PREFIX,
      jurisdiction: "eu",
      migrations: "../../../migrations/control",
    });
    const mail = yield* Cloudflare.R2.Bucket("Mail", { name: PREFIX, jurisdiction: "eu" });
    const worker = yield* Cloudflare.Worker("Probe", {
      name: PREFIX,
      main: "./src/index.ts",
      compatibility: { date: "2026-11-25", flags: ["nodejs_compat"] },
      workersDev: true,
      ...(SMART ? { placement: { mode: "smart" as const } } : {}),
      observability: { logs: { enabled: true, invocationLogs: true } },
      env: {
        CONTROL: control,
        MAIL: mail,
        INBOX: { kind: "Cloudflare.DurableObject" as const, name: "ProbeInbox", className: "ProbeInbox", storage: "sqlite" as const },
        // Namespace ids not used elsewhere (4006–4009 product, 5001–5005 spike 0005).
        RL_READ: Cloudflare.RateLimit("RL_READ", { namespaceId: "6001", simple: { limit: 600, period: 60 } }),
        RL_DELTA: Cloudflare.RateLimit("RL_DELTA", { namespaceId: "6002", simple: { limit: 10, period: 60 } }),
        PROBE_KEY_SHA256: KEY_HASH,
      },
    });
    return { url: worker.url, workerName: worker.workerName };
  }),
);
