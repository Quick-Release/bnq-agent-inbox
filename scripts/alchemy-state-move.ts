/**
 * Moving the stack's Alchemy state into the Cloudflare State Store (ADR 0012,
 * #64), in two steps:
 *
 * 1. check that the account has nothing the store would collide with: a
 *    Worker of its name, a Worker that would share its secrets, or a secret
 *    of its secrets' names, which Alchemy would adopt;
 * 2. copy one stage's records and output from local state into the store.
 *
 * The account and both stores are ports, so tests run against fakes
 * (`test/alchemy-state.test.ts`); `scripts/move-alchemy-state.mjs` wires the
 * Cloudflare API and Alchemy's stores.
 */
import { stateStoreSecretNames } from "../state-store.ts";

/** The account's Secrets Store, as in `alchemy.run.ts`. */
const SECRETS_STORE = "default_secrets_store";

/** What the check reads from the account: Workers Scripts Read and Secrets Store Read. */
export interface AccountListing {
  readonly workerNames: ReadonlyArray<string>;
  readonly secretsStores: ReadonlyArray<{ readonly name: string; readonly secretNames: ReadonlyArray<string> }>;
}

/** Everything in the account the store `worker` would collide with; empty when it is safe to create. */
export const stateStoreCollisions = (worker: string, account: AccountListing): string[] => {
  const ours = stateStoreSecretNames(worker);
  const collisions: string[] = [];
  for (const name of account.workerNames) {
    if (name === worker) collisions.push(`Worker '${name}' already exists`);
    else if (stateStoreSecretNames(name).authToken === ours.authToken) collisions.push(`Worker '${name}' would share the store's secrets`);
  }
  if (account.secretsStores.length !== 1 || account.secretsStores[0]?.name !== SECRETS_STORE) {
    collisions.push(`Expected one Secrets Store (${SECRETS_STORE}), found ${account.secretsStores.length === 0 ? "none" : account.secretsStores.map((s) => s.name).join(", ")}`);
  }
  for (const store of account.secretsStores) {
    for (const name of [ours.authToken, ours.encryptionKey]) {
      if (store.secretNames.includes(name)) collisions.push(`Secret '${name}' already exists in ${store.name}`);
    }
  }
  return collisions;
};

/**
 * One Alchemy state store (local or Cloudflare), as the move uses it. Values
 * are in Alchemy's JSON encoding (`encodeState` in `alchemy/State`), so they
 * compare as JSON; the adapter decodes them again before writing.
 */
export interface StateStorePort {
  list(stack: string, stage: string): Promise<ReadonlyArray<string>>;
  get(stack: string, stage: string, fqn: string): Promise<unknown>;
  set(stack: string, stage: string, fqn: string, value: unknown): Promise<void>;
  getOutput(stack: string, stage: string): Promise<unknown>;
  setOutput(stack: string, stage: string, value: unknown): Promise<void>;
}

export interface MoveRequest {
  readonly stack: string;
  readonly stage: string;
  readonly from: StateStorePort;
  readonly to: StateStorePort;
  /** Without it, only count what would be copied. */
  readonly apply: boolean;
}

/** JSON with sorted keys, so two stores' copies of a record compare equal whatever their key order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

/**
 * Copies the stage's records and output from `from` to `to`, then reads them
 * back. `from` is never written. Refuses a destination holding any record of
 * the stage, or a stack output, that `from` lacks or holds differently, so it can't mix two
 * states; a destination holding an identical part (a move that stopped part
 * way) is finished.
 */
export const moveStage = async ({ stack, stage, from, to, apply }: MoveRequest): Promise<{ records: number }> => {
  const path = `${stack}/${stage}`;
  const fqns = [...(await from.list(stack, stage))].sort();
  if (fqns.length === 0) throw new Error(`No local state for ${path}; run from the checkout that holds .alchemy/state`);
  const records = new Map<string, unknown>();
  for (const fqn of fqns) records.set(fqn, await from.get(stack, stage, fqn));
  const conflicting: string[] = [];
  for (const fqn of await to.list(stack, stage)) {
    if (!records.has(fqn) || canonical(records.get(fqn)) !== canonical(await to.get(stack, stage, fqn))) conflicting.push(fqn);
  }
  const output = await from.getOutput(stack, stage);
  const theirOutput = await to.getOutput(stack, stage);
  if (theirOutput !== undefined && canonical(theirOutput) !== canonical(output)) conflicting.push("(stack output)");
  if (conflicting.length > 0) {
    throw new Error(`The store already holds other state for ${path} (${conflicting.sort().join(", ")}); nothing was copied`);
  }
  if (!apply) return { records: fqns.length };

  for (const [fqn, value] of records) await to.set(stack, stage, fqn, value);
  if (output !== undefined) await to.setOutput(stack, stage, output);

  const differing: string[] = [];
  for (const [fqn, value] of records) if (canonical(await to.get(stack, stage, fqn)) !== canonical(value)) differing.push(fqn);
  if (canonical(await to.getOutput(stack, stage)) !== canonical(output)) differing.push("(stack output)");
  if (differing.length > 0) throw new Error(`Read back differs for ${path}: ${differing.join(", ")}`);
  return { records: fqns.length };
};
