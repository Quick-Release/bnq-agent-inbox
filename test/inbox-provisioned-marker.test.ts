import { createExecutionContext, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { ProvisioningEntrypoint } from "../src/provisioning.ts";
import { accept, authenticatedMime, consume, createAllowlistedInbox, deliver, inboxIdOf } from "./mail-test-helpers.ts";
import { contextFor, listDelivered, orgA, TEST_PURPOSE } from "./provisioning-test-helpers.ts";

const NOT_PROVISIONED = /inbox not provisioned/;
const DELETING = /inbox is being deleted/;
const quota = env.INGESTION_LIMITS.storageQuota;
const actor = { organizationId: "org-a", actorUserId: "user-a", requestId: "request-1" };

/** Everything the object has written: user tables and their rows, the alarm and the database size. */
const storedState = (inboxId: string) =>
  runInDurableObject(env.INBOX.getByName(inboxId), async (_instance, state) => ({
    tables: state.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    ).toArray().map(({ name }) => name),
    alarm: await state.storage.getAlarm(),
  }));

/**
 * An inbox the control plane believes provisioned and routes mail to, whose
 * Durable Object was never initialised (or lost its storage).
 */
const unprovisionedInbox = async (localPart: string) => {
  const inboxId = crypto.randomUUID();
  await env.CONTROL.batch([
    env.CONTROL.prepare(`INSERT INTO inboxes (id, organization_id, purpose, created_at, created_request_id, provisioned_at)
      VALUES (?1, 'org-a', 'fixture', ?2, ?1, ?2)`).bind(inboxId, Date.now()),
    env.CONTROL.prepare("INSERT INTO addresses (local_part, inbox_id) VALUES (?, ?)").bind(localPart, inboxId),
  ]);
  return inboxId;
};

describe("inbox Durable Object provisioned marker", () => {
  it("refuses a stray call to a never-initialised inbox id and writes nothing", async () => {
    const inboxId = crypto.randomUUID();
    const inbox = inboxStub(env, inboxId);

    await expect(inbox.getSenderPolicy()).rejects.toThrow(NOT_PROVISIONED);
    await expect(inbox.changeAllowlist("add", ["sender@outside.test"], actor, quota)).rejects.toThrow(NOT_PROVISIONED);
    await expect(inbox.setPolicyMode("any_authenticated", actor, quota)).rejects.toThrow(NOT_PROVISIONED);
    await expect(inbox.missingMessages(["x"])).rejects.toThrow(NOT_PROVISIONED);
    await expect(inbox.maintain(Date.now(), { retentionDays: 90, messagesPerRun: 200, quarantineExpirySeconds: 1, storageQuota: quota,
      periodsDays: env.RETENTION_LIMITS.servicePeriodsDays, rowsPerRun: 1000, pendingDeletionHours: 24 }))
      .rejects.toThrow(NOT_PROVISIONED);
    await expect(inbox.getMessage("x")).rejects.toThrow(NOT_PROVISIONED);
    // Marking deleting or purging an object that was never provisioned has nothing to do.
    await inbox.markDeleting();
    await inbox.purge();
    await expect(inbox.list()).rejects.toThrow(NOT_PROVISIONED);

    expect(await storedState(inboxId)).toEqual({ tables: [], alarm: null });
  });

  it("initialises idempotently: a second initialise() keeps the inbox's state", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "marker-twice");
    const inbox = inboxStub(env, inboxId);
    await inbox.initialise();
    await inbox.initialise();

    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: ["sender@outside.test"] });
    expect(await deliver("marker-twice@example.test", authenticatedMime("marker-twice@example.test", "Still here", "hi")))
      .toEqual({ rejected: [], retried: false });
    expect(await listDelivered(inboxId)).toMatchObject({ ok: true, messages: [{ subject: "Still here" }] });
  });

  it("refuses ingestion and policy writes once marked deleting; initialise() does not undo it", async () => {
    const to = "marker-deleting@example.test";
    const inboxId = await createAllowlistedInbox(orgA, "marker-deleting");
    const inbox = inboxStub(env, inboxId);
    await inbox.markDeleting();
    await inbox.markDeleting();
    await inbox.initialise();

    const { sent } = await accept(to, authenticatedMime(to, "Too late", "hi"));
    const result = await consume(sent[0]!);
    expect(result.explicitAcks).toEqual([]);
    expect(result.retryMessages).toHaveLength(1);
    await expect(inbox.getMessage(messageIdFromRawKey(sent[0]!.r2Key)!)).rejects.toThrow(DELETING);

    await expect(inbox.changeAllowlist("add", ["other@outside.test"], actor, quota)).rejects.toThrow(DELETING);
    await expect(inbox.setPolicyMode("any_authenticated", actor, quota)).rejects.toThrow(DELETING);
    expect(await orgA.setPolicyMode(inboxId, "any_authenticated")).toEqual({
      ok: false, error: { code: "unavailable", message: "temporarily unavailable; retry" },
    });
  });

  it("purges only after deleting: the object is then empty and refuses every further call", async () => {
    const to = "marker-purge@example.test";
    const inboxId = await createAllowlistedInbox(orgA, "marker-purge");
    expect(await deliver(to, authenticatedMime(to, "Before delete", "hi"))).toEqual({ rejected: [], retried: false });
    const inbox = inboxStub(env, inboxId);

    await expect(inbox.purge()).rejects.toThrow(/inbox must be marked deleting before purge/);
    await inbox.markDeleting();
    // The call that purges succeeds (#58): its reply waits for the deletion to
    // be confirmed, where a reset straight after deleteAll() lost it on the
    // platform. A repeat, on the same stub or a fresh one, finds nothing to do.
    await inbox.purge();
    await inbox.purge();
    await inboxStub(env, inboxId).purge();

    await expect(inbox.getSenderPolicy()).rejects.toThrow(NOT_PROVISIONED);
    await expect(inbox.list()).rejects.toThrow(NOT_PROVISIONED);
    expect(await storedState(inboxId)).toEqual({ tables: [], alarm: null });
  });

  it("fails the queue message so it retries when the inbox's Durable Object was never provisioned", async () => {
    const to = "marker-unprovisioned@example.test";
    const inboxId = await unprovisionedInbox("marker-unprovisioned");

    const { sent, rejected } = await accept(to, authenticatedMime(to, "Early", "hi"));
    expect(rejected).toEqual([]);
    const result = await consume(sent[0]!);
    expect(result.explicitAcks).toEqual([]);
    expect(result.retryMessages).toHaveLength(1);
    expect(await storedState(inboxId)).toEqual({ tables: [], alarm: null });
  });

  it("createInbox initialises the inbox's Durable Object and returns unavailable when it cannot", async () => {
    const created = await orgA.createInbox("marker-created");
    expect(created).toMatchObject({ ok: true });
    expect(await storedState(inboxIdOf(created))).toMatchObject({ tables: expect.arrayContaining(["messages"]) });

    const failing: Env = {
      ...env,
      INBOX: {
        idFromName: (name: string) => env.INBOX.idFromName(name),
        get: () => ({ initialise: () => Promise.reject(new Error("storage down")) }),
      } as unknown as Env["INBOX"],
    };
    const provisioning = new ProvisioningEntrypoint(
      Object.assign(createExecutionContext(), { props: { caller: "banquinha-dashboard" } }),
      failing,
    );
    expect(await provisioning.createInbox(contextFor("org-a"), { schemaVersion: 1, purpose: TEST_PURPOSE, localPart: "marker-failed" })).toEqual({
      ok: false, error: { code: "unavailable", message: "temporarily unavailable; retry" },
    });
  });
});
