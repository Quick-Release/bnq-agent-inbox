/**
 * Restoring agent deletions (ADR 0018, ticket #216): `restoreMessages` and
 * the `pending_deletion` kind of `findMessages`, through the provisioning
 * binding, with the agent API to see what agents get back. The erasure 24
 * hours later runs through the scheduled run's clock (`scheduledTime`), as in
 * `agent-deletion-erasure.test.ts`.
 */
import { createScheduledController, env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { ProvisioningContextV1 } from "../src/contract/provisioning.ts";
import worker from "../src/index.ts";
import { actableInbox, decisionHttp, deleteHttp, deliver, labelsHttp, setStateHttp } from "./agent-act-helpers.ts";
import { deliverRaw, plainMail, SENDER } from "./agent-mail-helpers.ts";
import { agent, freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { contextFor, notFound } from "./provisioning-test-helpers.ts";

const HOUR_MS = 60 * 60 * 1000;

const runScheduled = (scheduledTime: number) => worker.scheduled(createScheduledController({ scheduledTime }), env);

/** The restore and lookup methods as one organization's user; an admin, not impersonating, unless overridden. */
const restoringAs = (organizationId: string, overrides: Partial<ProvisioningContextV1> = {}) => {
  const ctx = () => contextFor(organizationId, overrides);
  return {
    restoreMessages: (inboxId: string, messageIds: ReadonlyArray<string>) =>
      env.PROVISIONING.restoreMessages(ctx(), { schemaVersion: 1, inboxId, messageIds }),
    findMessages: (inboxId: string) => env.PROVISIONING.findMessages(ctx(), { schemaVersion: 1, inboxId, sender: SENDER }),
  };
};

const get = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() } }));

const json = async (token: string, path: string) => {
  const response = await get(token, path);
  expect(response.status, path).toBe(200);
  return await response.json() as Record<string, unknown>;
};

const idsOf = (page: Record<string, unknown>) => (page["messages"] as ReadonlyArray<{ id: string }>).map(({ id }) => id);

/**
 * An inbox whose agent may delete, one message it labelled, decided on and
 * marked processed, and a second message it left alone.
 */
const deletableInbox = async () => {
  const setup = await actableInbox(["read", "act", "delete"]);
  const { inbox, actor, messageId } = setup;
  const token = actor.token;
  expect((await labelsHttp({ token, inboxId: inbox.id, messageId, add: ["press"] })).status).toBe(200);
  expect((await decisionHttp({ token, inboxId: inbox.id, messageId, body: { summary: "Not worth a post" } })).status).toBe(201);
  const finished = await setStateHttp({ token, inboxId: inbox.id, messageId, state: "processed" });
  expect(finished.status).toBe(200);
  const { version } = await finished.json() as { version: number };
  const other = await deliver(inbox.address, "Another");
  return { ...setup, version, other, restore: restoringAs(setup.org.organizationId) };
};

/** Deletes the message as `token`'s agent at `expectedVersion`; returns the deletion's reply. */
const deleteAs = async (token: string, inboxId: string, messageId: string, expectedVersion: number) => {
  const response = await deleteHttp({ token, inboxId, messageId, expectedVersion });
  expect(response.status).toBe(200);
  return await response.json() as { version: number; deleted_at: string; deleted_by: string };
};

describe("restoring a message an agent deleted", () => {
  it("returns it to agents with its state, labels, decisions, version and delivery sequence", async () => {
    const { inbox, actor, messageId, version, other, restore } = await deletableInbox();
    const path = `/v1/inboxes/${inbox.id}/messages/${messageId}`;
    const before = await json(actor.token, path);
    const deleted = await deleteAs(actor.token, inbox.id, messageId, version);
    expect((await get(actor.token, path)).status).toBe(404);

    expect(await restore.restoreMessages(inbox.id, [messageId])).toEqual({ ok: true, restored: 1, skipped: 0 });

    // The version stays the deletion's: a restore is no agent change.
    expect(await json(actor.token, path)).toEqual({ ...before, version: deleted.version });
    expect(await json(actor.token, `${path}/decisions`))
      .toMatchObject({ decisions: [expect.objectContaining({ summary: { value: "Not worth a post", flags: [] } })] });
    const base = `/v1/inboxes/${inbox.id}`;
    expect(idsOf(await json(actor.token, `${base}/messages`))).toEqual([other, messageId]);
    expect(idsOf(await json(actor.token, `${base}/messages?label=press`))).toEqual([messageId]);
    expect(idsOf(await json(actor.token, `${base}/search?q=Hello&sort=newest`))).toEqual([messageId]);
    expect(idsOf(await json(actor.token, `${base}/feed`))).toEqual([messageId, other]);
  });

  it("is not delivered again to a feed position already past it, nor listed as a change past its deletion", async () => {
    const { inbox, actor, messageId, version, other, restore } = await deletableInbox();
    const base = `/v1/inboxes/${inbox.id}`;
    const first = await json(actor.token, `${base}/feed`);
    expect(idsOf(first)).toEqual([messageId, other]);
    const deleted = await deleteAs(actor.token, inbox.id, messageId, version);

    ok(await restore.restoreMessages(inbox.id, [messageId]));

    const next = await json(actor.token, `${base}/feed?cursor=${first["cursor"] as string}`);
    expect(idsOf(next)).toEqual([]);
    // Its version is still the deletion's: a change for a position before it, none after.
    expect(idsOf(await json(actor.token, `${base}/messages?changed_since=${deleted.version - 1}`))).toEqual([messageId]);
    expect(idsOf(await json(actor.token, `${base}/messages?changed_since=${deleted.version}`))).toEqual([]);
  });

  it("is not erased by the maintenance call after it", async () => {
    const { inbox, actor, messageId, version, restore } = await deletableInbox();
    const deletedAt = Date.now();
    await deleteAs(actor.token, inbox.id, messageId, version);
    ok(await restore.restoreMessages(inbox.id, [messageId]));

    await runScheduled(deletedAt + 25 * HOUR_MS);

    expect((await get(actor.token, `/v1/inboxes/${inbox.id}/messages/${messageId}`)).status).toBe(200);
  });

  it("hides it from its copies' duplicate_of while pending, copies before and after the deletion alike, and restores the reference", async () => {
    const { org, inbox, actor } = await actableInbox(["read", "act", "delete"]);
    const raw = plainMail(inbox.address, "Press release", "Body", { messageId: `<${crypto.randomUUID()}@example.com>` });
    const original = await deliverRaw(inbox.address, raw);
    const earlier = await deliverRaw(inbox.address, raw);
    const finished = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId: original, state: "processed" });
    const { version } = await finished.json() as { version: number };
    const base = `/v1/inboxes/${inbox.id}`;
    const duplicateOf = async (id: string) => {
      const listed = (await json(actor.token, `${base}/messages`))["messages"] as ReadonlyArray<{ id: string; duplicate_of: string | null }>;
      const found = (await json(actor.token, `${base}/search?q=Press&sort=newest`))["messages"] as ReadonlyArray<{ id: string; duplicate_of: string | null }>;
      return [
        (await json(actor.token, `${base}/messages/${id}`))["duplicate_of"],
        listed.find((message) => message.id === id)?.duplicate_of,
        found.find((message) => message.id === id)?.duplicate_of,
      ];
    };
    expect(await duplicateOf(earlier)).toEqual([original, original, original]);

    await deleteAs(actor.token, inbox.id, original, version);
    const later = await deliverRaw(inbox.address, raw);

    expect(await duplicateOf(earlier)).toEqual([null, null, null]);
    expect(await duplicateOf(later)).toEqual([null, null, null]);
    ok(await restoringAs(org.organizationId).restoreMessages(inbox.id, [original]));

    expect(await duplicateOf(earlier)).toEqual([original, original, original]);
    expect(await duplicateOf(later)).toEqual([original, original, original]);
  });

  it("stays restored when the deletion is retried under its first key, which replays the first result", async () => {
    const { inbox, actor, messageId, version, restore } = await deletableInbox();
    const call = { token: actor.token, inboxId: inbox.id, messageId, expectedVersion: version, key: crypto.randomUUID() };
    const first = await deleteHttp(call);
    expect(first.status).toBe(200);
    const firstBody = await first.json() as Record<string, unknown>;
    ok(await restore.restoreMessages(inbox.id, [messageId]));

    const replay = await deleteHttp(call);

    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    expect(await replay.json()).toEqual({ ...firstBody, replayed: true });
    expect((await get(actor.token, `/v1/inboxes/${inbox.id}/messages/${messageId}`)).status).toBe(200);
  });

  it("lets the agent delete it again under the usual rules", async () => {
    const { inbox, actor, messageId, version, restore } = await deletableInbox();
    const deleted = await deleteAs(actor.token, inbox.id, messageId, version);
    ok(await restore.restoreMessages(inbox.id, [messageId]));

    const stale = await deleteHttp({ token: actor.token, inboxId: inbox.id, messageId, expectedVersion: version });
    expect(stale.status).toBe(409);
    const again = await deleteAs(actor.token, inbox.id, messageId, deleted.version);
    expect(again.version).toBeGreaterThan(deleted.version);
    expect((await get(actor.token, `/v1/inboxes/${inbox.id}/messages/${messageId}`)).status).toBe(404);
  });

  it("skips erased, unknown and not-pending ids, each counted once", async () => {
    const { inbox, actor, messageId, version, other, restore } = await deletableInbox();
    const erased = await deliver(inbox.address, "Erased");
    const finished = await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId: erased, state: "ignored" });
    const deletedAt = Date.now();
    await deleteAs(actor.token, inbox.id, erased, (await finished.json() as { version: number }).version);
    await runScheduled(deletedAt + 25 * HOUR_MS);
    await deleteAs(actor.token, inbox.id, messageId, version);

    expect(await restore.restoreMessages(inbox.id, [messageId, messageId, erased, other, crypto.randomUUID()]))
      .toEqual({ ok: true, restored: 1, skipped: 3 });
    expect(await restore.restoreMessages(inbox.id, [messageId])).toEqual({ ok: true, restored: 0, skipped: 1 });
  });

  it("settles a race with the erasure: the message is either back or erased, never both", async () => {
    const { inbox, actor, messageId, version, restore } = await deletableInbox();
    const deletedAt = Date.now();
    await deleteAs(actor.token, inbox.id, messageId, version);

    const [result] = await Promise.all([restore.restoreMessages(inbox.id, [messageId]), runScheduled(deletedAt + 25 * HOUR_MS)]);

    const { restored } = ok(result);
    const status = (await get(actor.token, `/v1/inboxes/${inbox.id}/messages/${messageId}`)).status;
    expect(status).toBe(restored === 1 ? 200 : 404);
    const stored = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec("SELECT count(*) AS n FROM messages WHERE id = ?", messageId).one()["n"]);
    expect(stored).toBe(restored);
    const ledger = await env.CONTROL.prepare("SELECT count(*) AS n FROM erasure_ledger WHERE inbox_id = ?").bind(inbox.id).first<{ n: number }>();
    expect(ledger?.n).toBe(1 - restored);
  });
});

describe("who may restore", () => {
  it("is not_found for another organization's inbox and invalid_state for a deleted inbox", async () => {
    const { org, inbox, actor, messageId, version } = await deletableInbox();
    await deleteAs(actor.token, inbox.id, messageId, version);
    const stranger = await deletableInbox();

    expect(await stranger.restore.restoreMessages(inbox.id, [messageId])).toEqual(notFound);
    expect(await stranger.restore.findMessages(inbox.id)).toEqual(notFound);
    ok(await org.deleteInbox(inbox.id));
    expect(await restoringAs(org.organizationId).restoreMessages(inbox.id, [messageId]))
      .toEqual({ ok: false, error: { code: "invalid_state", message: expect.any(String) } });
  });

  it.each([
    ["a member", { actorRole: "member" }, "role cannot"],
    ["a viewer", { actorRole: "viewer" }, "role cannot"],
    ["an impersonated owner", { actorRole: "owner", impersonating: true }, "impersonated sessions cannot"],
  ] as const)("is forbidden to %s", async (_who, overrides, refusal) => {
    const { org, inbox, actor, messageId, version } = await deletableInbox();
    await deleteAs(actor.token, inbox.id, messageId, version);

    expect(await restoringAs(org.organizationId, overrides).restoreMessages(inbox.id, [messageId]))
      .toEqual({ ok: false, error: { code: "forbidden", message: `${refusal} make changes` } });
    expect((await get(actor.token, `/v1/inboxes/${inbox.id}/messages/${messageId}`)).status).toBe(404);
  });

  it("is audited with the acting user, counts and restored ids, and refusals are audited too", async () => {
    const { org, inbox, actor, messageId, version } = await deletableInbox();
    await deleteAs(actor.token, inbox.id, messageId, version);
    await restoringAs(org.organizationId, { actorRole: "viewer" }).restoreMessages(inbox.id, [messageId]);

    ok(await restoringAs(org.organizationId, { actorUserId: "user-restoring" }).restoreMessages(inbox.id, [messageId, crypto.randomUUID()]));

    const entries = ok(await env.PROVISIONING.listControlAudit(contextFor(org.organizationId), { schemaVersion: 1, method: "restoreMessages" }))
      .entries.map(({ actorUserId, actorRole, targetType, targetId, outcome, details }) => ({ actorUserId, actorRole, targetType, targetId, outcome, details }));
    expect(entries).toEqual([
      { actorUserId: "user-restoring", actorRole: "admin", targetType: "inbox", targetId: inbox.id, outcome: "ok", details: { requested: 2, restored: 1, skipped: 1, restoredIds: [messageId] } },
      { actorUserId: "user-a", actorRole: "viewer", targetType: null, targetId: null, outcome: "forbidden", details: null },
    ]);
  });

  it("is logged as one closed event with ids only", async () => {
    const { inbox, actor, messageId, version, restore } = await deletableInbox();
    await deleteAs(actor.token, inbox.id, messageId, version);
    const info = vi.spyOn(console, "info");
    try {
      ok(await restore.restoreMessages(inbox.id, [messageId, crypto.randomUUID()]));
      ok(await restore.restoreMessages(inbox.id, [messageId]));
      const events = info.mock.calls.map(([entry]) => entry as Record<string, unknown>)
        .filter((entry) => entry["event"] === "agent-deletions.restored" && entry["inboxId"] === inbox.id);
      expect(events).toEqual([{ event: "agent-deletions.restored", inboxId: inbox.id, restored: 1, skipped: 1, messageIds: [messageId] }]);
    } finally {
      info.mockRestore();
    }
  });
});

describe("pending deletions in findMessages", () => {
  it("lists a pending message with its deleting principal and time, and as delivered again after a restore", async () => {
    const { org, inbox, actor, messageId, version, other, restore } = await deletableInbox();
    const second = await agent(org);
    ok(await org.setGrant(second.principalId, inbox.id, ["read", "act", "delete"]));
    const reader = await get(second.token, `/v1/inboxes/${inbox.id}/messages/${messageId}`);
    expect(reader.status).toBe(200);
    const deleted = await deleteAs(actor.token, inbox.id, messageId, version);

    const found = ok(await restore.findMessages(inbox.id)).messages;
    expect(found.map(({ messageId: id, kind }) => [id, kind])).toEqual([[messageId, "pending_deletion"], [other, "delivered"]]);
    expect(found[0]).toMatchObject({
      state: "processed",
      labels: ["press"],
      decisions: 1,
      readers: [expect.objectContaining({ principalId: second.principalId })],
      pendingDeletion: { principalId: actor.principalId, deletedAt: Date.parse(deleted.deleted_at) },
    });
    expect(found[1]).not.toHaveProperty("pendingDeletion");

    ok(await restore.restoreMessages(inbox.id, [messageId]));

    const after = ok(await restore.findMessages(inbox.id)).messages[0]!;
    expect(after).toMatchObject({ messageId, kind: "delivered", state: "processed" });
    expect(after).not.toHaveProperty("pendingDeletion");
  });
});
