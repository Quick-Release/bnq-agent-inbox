import { describe, expect, it } from "vitest";
import { type AccountListing, moveStage, type StateStorePort, stateStoreCollisions } from "../scripts/alchemy-state-move.ts";
import { checkStateBackend, STATE_STORE_WORKER, stateBackend, stateStoreSecretNames } from "../state-store.ts";

describe("which Alchemy state the stack uses (ADR 0012)", () => {
  it("uses the Cloudflare store by default, since the skeleton state moved there (#64)", () => {
    expect(stateBackend({})).toBe("cloudflare");
    expect(stateBackend({ BNQ_AGENT_INBOX_STATE: "cloudflare" })).toBe("cloudflare");
  });

  it("uses local state only when the operator asks for it", () => {
    expect(stateBackend({ BNQ_AGENT_INBOX_STATE: "local" })).toBe("local");
  });

  it("refuses an unknown value rather than guessing", () => {
    expect(() => stateBackend({ BNQ_AGENT_INBOX_STATE: "remote" })).toThrow(
      "BNQ_AGENT_INBOX_STATE must be 'local' or 'cloudflare', not 'remote'",
    );
  });

  it("lets only skeleton deploy from local state", () => {
    expect(() => checkStateBackend("skeleton", "local")).not.toThrow();
    expect(() => checkStateBackend("skeleton", "cloudflare")).not.toThrow();
    expect(() => checkStateBackend("production", "cloudflare")).not.toThrow();
    expect(() => checkStateBackend("production", "local")).toThrow(
      "Refusing to deploy production on local Alchemy state: unset BNQ_AGENT_INBOX_STATE (ADR 0012)",
    );
  });
});

describe("the state store's Secrets Store names (Alchemy 2.0.0-beta.87, StateStore/Token.ts)", () => {
  it("suffixes both secrets with the Worker name, '-' written as '_'", () => {
    expect(stateStoreSecretNames(STATE_STORE_WORKER)).toEqual({
      authToken: "AlchemyStateStoreToken_bnq_agent_inbox_alchemy_state",
      encryptionKey: "AlchemyStateStoreEncryptionKey_bnq_agent_inbox_alchemy_state",
    });
  });

  it("keeps the bare names for Alchemy's default store, which other projects share", () => {
    expect(stateStoreSecretNames("alchemy-state-store")).toEqual({
      authToken: "AlchemyStateStoreToken",
      encryptionKey: "AlchemyStateStoreEncryptionKey",
    });
  });
});

describe("checking the account before the state store is created (#64)", () => {
  /** An account with Alchemy's default store and this project's stage Workers. */
  const account = (overrides: Partial<AccountListing> = {}): AccountListing => ({
    workerNames: ["alchemy-state-store", "bnq-agent-inbox-skeleton", "banquinha"],
    secretsStores: [
      {
        name: "default_secrets_store",
        secretNames: ["AlchemyStateStoreToken", "AlchemyStateStoreEncryptionKey", "BNQ_AGENT_INBOX_SKELETON_DNS_READ_TOKEN"],
      },
    ],
    ...overrides,
  });

  it("finds no collision in an account without the store's Worker or secrets", () => {
    expect(stateStoreCollisions(STATE_STORE_WORKER, account())).toEqual([]);
  });

  it("reports a Worker that already has the store's name", () => {
    expect(
      stateStoreCollisions(STATE_STORE_WORKER, account({ workerNames: ["bnq-agent-inbox-alchemy-state"] })),
    ).toEqual(["Worker 'bnq-agent-inbox-alchemy-state' already exists"]);
  });

  it("reports a Worker whose name differs only in '-' and '_', which would share the secrets", () => {
    expect(
      stateStoreCollisions(STATE_STORE_WORKER, account({ workerNames: ["bnq_agent_inbox-alchemy_state"] })),
    ).toEqual(["Worker 'bnq_agent_inbox-alchemy_state' would share the store's secrets"]);
  });

  it("reports either secret name already in Secrets Store, which Alchemy would adopt", () => {
    const store = {
      name: "default_secrets_store",
      secretNames: ["AlchemyStateStoreEncryptionKey_bnq_agent_inbox_alchemy_state"],
    };
    expect(stateStoreCollisions(STATE_STORE_WORKER, account({ secretsStores: [store] }))).toEqual([
      "Secret 'AlchemyStateStoreEncryptionKey_bnq_agent_inbox_alchemy_state' already exists in default_secrets_store",
    ]);
  });

  it("reports a single Secrets Store under another name than the stack binds from", () => {
    expect(stateStoreCollisions(STATE_STORE_WORKER, account({ secretsStores: [{ name: "other_store", secretNames: [] }] }))).toEqual([
      "Expected one Secrets Store (default_secrets_store), found other_store",
    ]);
  });

  it("reports an account without exactly one Secrets Store, since Alchemy takes the first it lists", () => {
    expect(stateStoreCollisions(STATE_STORE_WORKER, account({ secretsStores: [] }))).toEqual([
      "Expected one Secrets Store (default_secrets_store), found none",
    ]);
  });
});

/** A state store as plain maps, keyed `stack/stage`, counting writes. */
const fakeStore = (records: Record<string, Record<string, unknown>> = {}, outputs: Record<string, unknown> = {}) => {
  const data = new Map(Object.entries(records).map(([key, value]) => [key, new Map(Object.entries(value))]));
  const out = new Map(Object.entries(outputs));
  let writes = 0;
  const stageOf = (stack: string, stage: string) => {
    const key = `${stack}/${stage}`;
    if (!data.has(key)) data.set(key, new Map());
    return data.get(key)!;
  };
  const port: StateStorePort = {
    list: async (stack, stage) => [...stageOf(stack, stage).keys()],
    get: async (stack, stage, fqn) => stageOf(stack, stage).get(fqn),
    set: async (stack, stage, fqn, value) => {
      writes++;
      stageOf(stack, stage).set(fqn, value);
    },
    getOutput: async (stack, stage) => out.get(`${stack}/${stage}`),
    setOutput: async (stack, stage, value) => {
      writes++;
      out.set(`${stack}/${stage}`, value);
    },
  };
  return { port, records: (key: string) => Object.fromEntries(data.get(key) ?? []), output: (key: string) => out.get(key), writes: () => writes };
};

describe("moving a stage's state into the store (#64)", () => {
  const STAGE = { stack: "bnq-agent-inbox", stage: "skeleton" } as const;
  const RECORDS = {
    Control: { status: "created", attr: { databaseId: "d1-id" } },
    Inbox: { status: "updated", attr: { workerName: "bnq-agent-inbox-skeleton" } },
    "Sending/Records": { status: "created", attr: { records: 3 } },
  };
  const OUTPUT = { workerName: "bnq-agent-inbox-skeleton", d1: "d1-id" };
  const local = () => fakeStore({ "bnq-agent-inbox/skeleton": RECORDS, "bnq-agent-inbox/other": { X: { status: "created" } } }, { "bnq-agent-inbox/skeleton": OUTPUT });

  it("copies every record of the stage and its output, and nothing of other stages", async () => {
    const from = local();
    const to = fakeStore();
    expect(await moveStage({ ...STAGE, from: from.port, to: to.port, apply: true })).toEqual({ records: 3 });
    expect(to.records("bnq-agent-inbox/skeleton")).toEqual(RECORDS);
    expect(to.output("bnq-agent-inbox/skeleton")).toEqual(OUTPUT);
    expect(to.records("bnq-agent-inbox/other")).toEqual({});
    expect(from.writes()).toBe(0);
  });

  it("writes nothing on a dry run", async () => {
    const to = fakeStore();
    expect(await moveStage({ ...STAGE, from: local().port, to: to.port, apply: false })).toEqual({ records: 3 });
    expect(to.writes()).toBe(0);
  });

  it("finishes a move that stopped part way", async () => {
    const to = fakeStore({ "bnq-agent-inbox/skeleton": { Control: RECORDS.Control } });
    await moveStage({ ...STAGE, from: local().port, to: to.port, apply: true });
    expect(to.records("bnq-agent-inbox/skeleton")).toEqual(RECORDS);
  });

  it("refuses a store that already holds different state for the stage", async () => {
    const to = fakeStore({ "bnq-agent-inbox/skeleton": { Control: { status: "created", attr: { databaseId: "another" } } } });
    await expect(moveStage({ ...STAGE, from: local().port, to: to.port, apply: true })).rejects.toThrow(
      "The store already holds other state for bnq-agent-inbox/skeleton (Control); nothing was copied",
    );
    expect(to.writes()).toBe(0);
  });

  it("refuses a store whose stack output for the stage differs", async () => {
    const to = fakeStore({}, { "bnq-agent-inbox/skeleton": { workerName: "another" } });
    await expect(moveStage({ ...STAGE, from: local().port, to: to.port, apply: true })).rejects.toThrow(
      "The store already holds other state for bnq-agent-inbox/skeleton ((stack output)); nothing was copied",
    );
    expect(to.writes()).toBe(0);
  });

  it("refuses when there is no local state for the stage", async () => {
    await expect(moveStage({ ...STAGE, stage: "production", from: local().port, to: fakeStore().port, apply: true })).rejects.toThrow(
      "No local state for bnq-agent-inbox/production; run from the checkout that holds .alchemy/state",
    );
  });
});
