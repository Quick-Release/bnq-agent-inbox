/**
 * Inbox schema migrations on first use (ADR 0017, ticket #204): an inbox
 * created on the pre-feeds schema gains a later migration on its next call, and an
 * inbox that is not provisioned or is being deleted is never migrated.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { inboxStub } from "../src/inbox-do.ts";
import { actableInbox, decisionHttp, historyHttp, readLabels, readState, setStateHttp } from "./agent-act-helpers.ts";
import { onPreFeedsSchema, PROBE_ID, probeMigration, withLaterMigration } from "./inbox-schema-helpers.ts";
import { listDelivered } from "./provisioning-test-helpers.ts";

const NOT_PROVISIONED = /inbox not provisioned/;
const DELETING = /inbox is being deleted/;

const maintenancePolicy = () => ({
  retentionDays: 90, messagesPerRun: 200, quarantineExpirySeconds: 1, storageQuota: env.INGESTION_LIMITS.storageQuota,
  periodsDays: env.RETENTION_LIMITS.servicePeriodsDays, rowsPerRun: 1000, pendingDeletionHours: 24,
});

/** The probe migration's runs, as its table recorded them; null when it never ran. */
const probeRuns = (inboxId: string) =>
  runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) => {
    const table = state.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'migration_probe'").toArray();
    return table.length === 0 ? null : state.storage.sql.exec<{ run: number }>("SELECT run FROM migration_probe").toArray().map(({ run }) => run);
  });

/** Our tables (the runtime's own aside). */
const tablesOf = (inboxId: string) =>
  runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) =>
    state.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    ).toArray().map(({ name }) => name));

/**
 * An inbox created on the pre-feeds schema, holding one message with a state
 * change, a label and a decision. The inbox and its mail are written on that
 * schema; the acts come after (their first one migrates it), as act code
 * reads columns of later migrations (agent deletion, ADR 0018).
 */
const inboxOnPreFeedsSchema = async () => {
  const setup = await onPreFeedsSchema(() => actableInbox());
  const { token } = setup.actor;
  expect((await setStateHttp({ token, inboxId: setup.inbox.id, messageId: setup.messageId, state: "needs_human" })).status).toBe(200);
  expect((await decisionHttp({
    token, inboxId: setup.inbox.id, messageId: setup.messageId,
    body: { summary: "Booked invoice 42.", labels: { add: ["booked"] } },
  })).status).toBe(201);
  return setup;
};

type OldSchemaInbox = Awaited<ReturnType<typeof inboxOnPreFeedsSchema>>;

/** What a reader of the inbox sees: the messages, one message's state and labels, and its decisions. */
const readerView = async ({ inbox, actor, messageId }: OldSchemaInbox) => ({
  messages: await listDelivered(inbox.id),
  state: await readState(actor.token, inbox.id, messageId),
  labels: await readLabels(actor.token, inbox.id, messageId),
  decisions: await (await historyHttp(actor.token, inbox.id, messageId)).json(),
});

describe("inbox schema migrations on first use", () => {
  it("applies a later migration on the next read and keeps the mail, state and decisions", async () => {
    const setup = await inboxOnPreFeedsSchema();
    const before = await readerView(setup);
    expect(before).toMatchObject({
      messages: { ok: true, messages: [{ subject: "Hello" }] },
      state: { agent_state: "needs_human" },
      labels: [{ name: "booked" }],
      decisions: { decisions: [{ summary: { value: "Booked invoice 42." } }] },
    });
    expect(await probeRuns(setup.inbox.id)).toBeNull();

    const runs = { count: 0 };
    await withLaterMigration(PROBE_ID, probeMigration(runs), async () => {
      expect(await readerView(setup)).toEqual(before);
      expect(await probeRuns(setup.inbox.id)).toEqual([1]);
      // Later calls find nothing pending.
      expect(await readerView(setup)).toEqual(before);
    });
    expect(runs.count).toBe(1);
  });

  it.each([
    ["an act", async ({ inbox, actor, messageId }: OldSchemaInbox) => {
      expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" })).status).toBe(200);
    }],
    ["the maintenance call", async ({ inbox }: OldSchemaInbox) => {
      await inboxStub(env, inbox.id).maintain(Date.now(), maintenancePolicy());
    }],
  ])("applies a later migration before %s", async (_name, call) => {
    const setup = await inboxOnPreFeedsSchema();
    const runs = { count: 0 };
    await withLaterMigration(PROBE_ID, probeMigration(runs), async () => {
      await call(setup);
      expect(await probeRuns(setup.inbox.id)).toEqual([1]);
    });
  });

  it("applies the migrations once under concurrent first calls; the others wait for them", async () => {
    const { inbox } = await inboxOnPreFeedsSchema();
    const stub = inboxStub(env, inbox.id);
    const runs = { count: 0 };
    const events: string[] = [];
    await withLaterMigration(PROBE_ID, probeMigration(runs, () => events.push("migrated")), async () => {
      const calls = [
        stub.list(), stub.getSenderPolicy(), stub.status(), stub.maintain(Date.now(), maintenancePolicy()), stub.list(),
      ].map((call) => call.then(() => events.push("served")));
      await Promise.all(calls);
    });
    expect(runs.count).toBe(1);
    expect(events).toEqual(["migrated", "served", "served", "served", "served", "served"]);
    expect(await probeRuns(inbox.id)).toEqual([1]);
  });

  it("never migrates an inbox that was never provisioned; it still refuses and writes nothing", async () => {
    const inboxId = crypto.randomUUID();
    const runs = { count: 0 };
    await withLaterMigration(PROBE_ID, probeMigration(runs), async () => {
      await expect(inboxStub(env, inboxId).list()).rejects.toThrow(NOT_PROVISIONED);
      await expect(inboxStub(env, inboxId).maintain(Date.now(), maintenancePolicy())).rejects.toThrow(NOT_PROVISIONED);
    });
    expect(runs.count).toBe(0);
    expect(await tablesOf(inboxId)).toEqual([]);
  });

  it("never migrates an inbox marked deleting; it still refuses", async () => {
    const { inbox, messageId } = await inboxOnPreFeedsSchema();
    const stub = inboxStub(env, inbox.id);
    await stub.markDeleting();
    const runs = { count: 0 };
    await withLaterMigration(PROBE_ID, probeMigration(runs), async () => {
      await expect(stub.getMessage(messageId)).rejects.toThrow(DELETING);
      await expect(stub.maintain(Date.now(), maintenancePolicy())).rejects.toThrow(DELETING);
      await expect(stub.erasuresRecorded([messageId])).rejects.toThrow(DELETING);
      // initialise() never moves an inbox back from deleting, so it does not migrate it either.
      await stub.initialise();
    });
    expect(runs.count).toBe(0);
    expect(await probeRuns(inbox.id)).toBeNull();
  });
});
