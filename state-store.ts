/**
 * Where the stack's Alchemy state lives (ADR 0012): Alchemy's Cloudflare
 * State Store under its own Worker name, in our account, encrypted.
 *
 * The `skeleton` state moved there on 2026-12-09 (#64;
 * docs/features/14-infrastructure.md, "Moving the state"), so the store is
 * the default. `BNQ_AGENT_INBOX_STATE=local` is an explicit fallback for a
 * store that is down, for `skeleton` only.
 *
 * Plain TypeScript with no imports: `alchemy.run.ts`, the tests and the
 * state move script (run by Node, which strips the types) all read it.
 */

/**
 * The account's Secrets Store (ADR 0008), found by name so no id is committed.
 * Cloudflare allows one store per account; the runtime secrets and the state
 * store's two secrets both live in it.
 */
export const SECRETS_STORE = "default_secrets_store";

/** The state store's Worker; no other project's store shares it or its secrets. */
export const STATE_STORE_WORKER = "bnq-agent-inbox-alchemy-state";

/** Alchemy's default store's Worker, which any project in the account may share. */
const DEFAULT_STORE_WORKER = "alchemy-state-store";

/**
 * The two secrets the store keeps in the account's Secrets Store, named as
 * Alchemy 2.0.0-beta.87 names them (`stateStoreSecretName` in
 * `@alchemy.run/cloudflare/src/StateStore/Token.ts`): the default store's
 * are bare, a named store's carry its name with every character other than a
 * letter, digit or `_` written as `_`. Alchemy adopts a secret that already
 * has the name, so a name another project uses is a collision. Recheck on
 * every Alchemy upgrade.
 */
export const stateStoreSecretNames = (worker: string) => {
  const suffix = worker === DEFAULT_STORE_WORKER ? "" : `_${worker.replace(/[^A-Za-z0-9_]/g, "_")}`;
  return { authToken: `AlchemyStateStoreToken${suffix}`, encryptionKey: `AlchemyStateStoreEncryptionKey${suffix}` };
};

export type StateBackend = "local" | "cloudflare";

/** The backend `alchemy.run.ts` uses; throws for a value it doesn't know. */
export const stateBackend = (env: Readonly<Record<string, string | undefined>>): StateBackend => {
  const value = env.BNQ_AGENT_INBOX_STATE ?? "cloudflare";
  if (value === "local" || value === "cloudflare") return value;
  throw new Error(`BNQ_AGENT_INBOX_STATE must be 'local' or 'cloudflare', not '${value}'`);
};

/**
 * Stages that may deploy from local state when the operator asks for it:
 * `skeleton`, as a fallback for a store that is down. Every other stage only
 * ever uses the Cloudflare store (ADR 0012).
 */
const LOCAL_STATE_STAGES: ReadonlyArray<string> = ["skeleton"];

/** Throws when `stage` would deploy from local state it is not allowed. */
export const checkStateBackend = (stage: string, backend: StateBackend): void => {
  if (backend === "local" && !LOCAL_STATE_STAGES.includes(stage)) {
    throw new Error(`Refusing to deploy ${stage} on local Alchemy state: unset BNQ_AGENT_INBOX_STATE (ADR 0012)`);
  }
};
