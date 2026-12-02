/**
 * ADR 0008 probe: bind a Secrets Store secret by reference (no value in
 * Alchemy) and read it at runtime. The Worker returns only a SHA-256 prefix of
 * a throwaway value. Deploy with stage `probe`; destroy afterwards.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack } from "alchemy";
import { localState } from "alchemy/State/LocalState";
import { Effect } from "effect";

const STORE_ID = "<SECRETS_STORE_ID>"; // default_secrets_store

export default Stack(
  "bnq-agent-inbox-secrets-probe",
  { providers: Cloudflare.providers(), state: localState() },
  Effect.gen(function* () {
    const worker = yield* Cloudflare.Worker("Probe", {
      name: "bnq-agent-inbox-secrets-probe",
      main: "./src/index.ts",
      compatibility: { date: "2026-11-25" },
      workersDev: true,
      // Passed unyielded: the Worker resolves the lookup while binding.
      env: { PROBE: Cloudflare.SecretsStore.Secret.lookup({ storeId: STORE_ID, name: "BNQ_AGENT_INBOX_PROBE" }) },
    });
    return { url: worker.url };
  }),
);
