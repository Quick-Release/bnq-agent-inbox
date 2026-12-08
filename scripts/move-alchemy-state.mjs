#!/usr/bin/env node
// Moves a stage's Alchemy state from local state (`.alchemy/state`) into the
// Cloudflare State Store `bnq-agent-inbox-alchemy-state` (ADR 0012, #64).
// The steps live in `alchemy-state-move.ts`; this file wires them to the
// Cloudflare API and Alchemy's stores. The runbook is "Moving the state" in
// docs/features/14-infrastructure.md.
//
//   node scripts/move-alchemy-state.mjs check
//       Read-only. Lists the account's Workers and Secrets Store secrets and
//       reports anything the store would collide with; exits 1 if it finds any.
//   node scripts/move-alchemy-state.mjs move --stage skeleton
//       Dry run: the check, then counts the stage's local records. Writes
//       nothing and doesn't touch the state store.
//   node scripts/move-alchemy-state.mjs move --stage skeleton --yes
//       The check (refuses on any collision), then creates the state store
//       (its Worker and two secrets), copies the stage's records and output,
//       and reads them back. Local state is left as it was.
//   … move --stage skeleton --yes --resume
//       Finishes a move of ours that stopped part way: skips the check, which
//       now finds our own Worker and secrets. The copy still refuses a store
//       that holds different state for the stage.
//
// Run from the checkout that holds `.alchemy/state`. Needs CLOUDFLARE_API_TOKEN
// and CLOUDFLARE_ACCOUNT_ID (Sigillo `dev`); the token needs Workers Scripts
// Read and Secrets Store Read for the check, and the skeleton deploy token's
// permissions (`scripts/mint-skeleton-token.mjs`) for the move. No secret
// value is read or printed: the store creates its token and key itself.
import { parseArgs } from "node:util";
import * as Alchemist from "alchemy/Alchemist";
import { encodeState, reviveState } from "alchemy/State";
import { Effect } from "effect";
import { STATE_STORE_WORKER, stateStoreSecretNames } from "../state-store.ts";
import { moveStage, stateStoreCollisions } from "./alchemy-state-move.ts";

const STACK = "bnq-agent-inbox";
const ENTRYPOINT = "alchemy.run.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    stage: { type: "string" },
    yes: { type: "boolean", default: false },
    resume: { type: "boolean", default: false },
  },
});
const [command] = positionals;
if (command !== "check" && command !== "move") throw new Error("usage: move-alchemy-state.mjs check | move --stage <stage> [--yes [--resume]]");
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: accountId } = process.env;
if (!token || !accountId) throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required");

const API = `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
/** Every page of a Cloudflare list call. */
const list = async (path) => {
  const items = [];
  for (let page = 1; ; page++) {
    const separator = path.includes("?") ? "&" : "?";
    const response = await fetch(`${API}${path}${separator}page=${page}&per_page=100`, { headers: { authorization: `Bearer ${token}` } });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.success) throw new Error(`GET ${path} failed (${response.status}): ${JSON.stringify(body?.errors ?? [])}`);
    items.push(...body.result);
    const info = body.result_info;
    if (!info || body.result.length === 0 || page >= (info.total_pages ?? Math.ceil((info.total_count ?? 0) / 100))) return items;
  }
};

/** The collision check (read-only). Prints what it read, so the result can be recorded. */
const check = async () => {
  const workerNames = (await fetch(`${API}/workers/scripts`, { headers: { authorization: `Bearer ${token}` } })
    .then((r) => r.json())
    .then((body) => {
      if (!body?.success) throw new Error(`GET /workers/scripts failed: ${JSON.stringify(body?.errors ?? [])}`);
      return body.result;
    })).map((script) => script.id);
  const secretsStores = [];
  for (const store of await list("/secrets_store/stores")) {
    secretsStores.push({ name: store.name, secretNames: (await list(`/secrets_store/stores/${store.id}/secrets`)).map((s) => s.name) });
  }
  const names = stateStoreSecretNames(STATE_STORE_WORKER);
  const otherStores = secretsStores.flatMap((s) => s.secretNames).filter((n) => n.startsWith("AlchemyStateStore") && n !== names.authToken && n !== names.encryptionKey);
  console.log(`Collision check for the state store '${STATE_STORE_WORKER}' (${new Date().toISOString()}):
  read ${workerNames.length} Workers and ${secretsStores.map((s) => `${s.secretNames.length} secrets in ${s.name}`).join(", ") || "no Secrets Store"};
  looked for Worker '${STATE_STORE_WORKER}', Workers that would share its secrets, and secrets ${names.authToken}, ${names.encryptionKey};
  other Alchemy state-store secrets in the account (not a collision): ${otherStores.join(", ") || "none"}.`);
  const collisions = stateStoreCollisions(STATE_STORE_WORKER, { workerNames, secretsStores });
  for (const collision of collisions) console.log(`  COLLISION: ${collision}`);
  console.log(collisions.length === 0 ? "No collision." : "Stop: resolve or report these before creating the store.");
  return collisions.length === 0;
};

/** An Alchemy state store as `StateStorePort`: values in Alchemy's JSON encoding. */
const port = (store) => {
  const run = (effect) => Effect.runPromise(effect);
  const decode = (value) => JSON.parse(JSON.stringify(value), reviveState);
  const encode = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(encodeState(value))));
  return {
    list: (stack, stage) => run(store.list({ stack, stage })),
    get: async (stack, stage, fqn) => encode(await run(store.get({ stack, stage, fqn }))),
    set: async (stack, stage, fqn, value) => void (await run(store.set({ stack, stage, fqn, value: decode(value) }))),
    getOutput: async (stack, stage) => encode(await run(store.getOutput({ stack, stage }))),
    setOutput: async (stack, stage, value) => void (await run(store.setOutput({ stack, stage, value: decode(value) }))),
  };
};

/** Runs `body(localStore)` under Alchemy's services, with the stores open. */
const withStores = (body) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = port(yield* Alchemist.State.store({ type: "local" }));
      return yield* Effect.tryPromise({ try: () => body(local), catch: (error) => error });
    }).pipe(Effect.scoped, Effect.provide(Alchemist.layer())),
  );

try {
  if (command === "check") process.exit((await check()) ? 0 : 1);

  const stage = values.stage;
  if (!stage) throw new Error("--stage is required");
  if (values.resume) console.log("--resume: skipping the collision check.");
  else if (!(await check())) process.exit(1);

  if (!values.yes) {
    const empty = { list: async () => [], get: async () => undefined, set: async () => {}, getOutput: async () => undefined, setOutput: async () => {} };
    const { records } = await withStores((local) => moveStage({ stack: STACK, stage, from: local, to: empty, apply: false }));
    console.log(`Dry run: would create the store '${STATE_STORE_WORKER}' and copy ${records} records and the output of ${STACK}/${stage}. Nothing was written. Rerun with --yes.`);
    process.exit(0);
  }

  // The stack's configured store is the Cloudflare one only with this set.
  process.env.BNQ_AGENT_INBOX_STATE = "cloudflare";
  const source = { type: "configured", entrypoint: ENTRYPOINT, stage };
  console.log(`Creating (or adopting) the state store '${STATE_STORE_WORKER}'…`);
  await Effect.runPromise(Alchemist.State.bootstrapConfigured(source).pipe(Effect.scoped, Effect.provide(Alchemist.layer())));
  const { records } = await Effect.runPromise(
    Effect.gen(function* () {
      const local = port(yield* Alchemist.State.store({ type: "local" }));
      const remote = port(yield* Alchemist.State.store(source));
      return yield* Effect.tryPromise({ try: () => moveStage({ stack: STACK, stage, from: local, to: remote, apply: true }), catch: (error) => error });
    }).pipe(Effect.scoped, Effect.provide(Alchemist.layer())),
  );
  console.log(`Copied ${records} records and the output of ${STACK}/${stage}, and read them back. Local state is unchanged.`);
  console.log(`Next: a deploy with BNQ_AGENT_INBOX_STATE=cloudflare from a worktree without .alchemy/state must plan no changes.`);
} catch (error) {
  console.error(`Failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
