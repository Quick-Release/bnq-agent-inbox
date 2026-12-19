/**
 * The erasure of agent-deleted messages (ADR 0018, ticket #215): the
 * scheduled run's maintenance call erases a message pending deletion for
 * more than 24 hours, through the erasure-by-ids path (ADR 0010). Time moves
 * through the clock the scheduled run takes (`scheduledTime`); a deletion
 * happens at real time. The scheduled run visits every inbox in this file's
 * storage, so these tests live apart from the other scheduled jobs.
 */
import { createScheduledController, env, introspectWorkflowInstance, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import worker from "../src/index.ts";
import { messagePrefix } from "../src/mail-keys.ts";
import { actableInbox, deleteHttp, deliver, labelsHttp, setStateHttp } from "./agent-act-helpers.ts";
import { deliverRaw, mailWithAttachments } from "./agent-mail-helpers.ts";
import { agent, freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { contextFor } from "./provisioning-test-helpers.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const runScheduled = (scheduledTime: number, testEnv: Env = env) =>
  worker.scheduled(createScheduledController({ scheduledTime }), testEnv);

/** An inbox whose agent may delete, and one delivered message with an attachment. */
const deletableInbox = async () => {
  const setup = await actableInbox(["read", "act", "delete"]);
  const messageId = await deliverRaw(setup.inbox.address, mailWithAttachments(setup.inbox.address, "Press release", [["release.pdf", "application/pdf"]]));
  return { ...setup, messageId };
};

/** Marks the message processed and deletes it as `token`'s agent; it is then pending deletion. */
const finishAndDelete = async (token: string, inboxId: string, messageId: string) => {
  const finished = await setStateHttp({ token, inboxId, messageId, state: "processed" });
  expect(finished.status).toBe(200);
  const { version } = await finished.json() as { version: number };
  expect((await deleteHttp({ token, inboxId, messageId, expectedVersion: version })).status).toBe(200);
};

/** Reads the message's body as `token`'s agent, which records it among the message's readers. */
const read = async (token: string, inboxId: string, messageId: string) => {
  const response = await exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages/${messageId}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));
  expect(response.status).toBe(200);
};

const withMessagesPerRun = (messagesPerRun: number): Env =>
  ({ ...env, RETENTION_LIMITS: { ...env.RETENTION_LIMITS, messagesPerRun } });

/** The organization's control-audit rows for erased agent deletions, oldest first. */
const agentDeletionAudit = async (organizationId: string) =>
  ok(await env.PROVISIONING.listControlAudit(contextFor(organizationId), { schemaVersion: 1, method: "eraseAgentDeletions" }))
    .entries.map(({ caller, actorUserId, targetType, targetId, outcome, details }) => ({ caller, actorUserId, targetType, targetId, outcome, details }))
    .reverse();

/** The ledger made unwritable while `run` runs, as a D1 outage would. */
const withLedgerAway = async (run: () => Promise<void>) => {
  await env.CONTROL.exec("ALTER TABLE erasure_ledger RENAME TO erasure_ledger_away");
  try {
    await run();
  } finally {
    await env.CONTROL.exec("ALTER TABLE erasure_ledger_away RENAME TO erasure_ledger");
  }
};

/** The message's row and attachment rows still stored in the inbox, whatever their state. */
const storedRows = (inboxId: string, messageId: string) =>
  runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) => ({
    messages: state.storage.sql.exec("SELECT count(*) AS n FROM messages WHERE id = ?", messageId).one()["n"],
    attachments: state.storage.sql.exec("SELECT count(*) AS n FROM attachments WHERE message_id = ?", messageId).one()["n"],
  }));

const r2Objects = async (inboxId: string, messageId: string) =>
  (await env.MAIL.list({ prefix: messagePrefix(inboxId, messageId) })).objects.length;

/** The inbox's erasure-ledger entries, oldest first: kind, message ids and the deleting principal. */
const ledgerOf = async (inboxId: string) =>
  (await env.CONTROL.prepare("SELECT kind, message_ids, principal_id FROM erasure_ledger WHERE inbox_id = ? ORDER BY id")
    .bind(inboxId).all<{ kind: string; message_ids: string; principal_id: string | null }>()).results
    .map(({ kind, message_ids, principal_id }) => ({ kind, messageIds: JSON.parse(message_ids) as Array<string>, principalId: principal_id }));

describe("erasing a message 24 hours after an agent deleted it", () => {
  it("keeps it under 24 hours, then erases it with its attachments and R2 objects and releases its quota", async () => {
    const { org, inbox, actor, messageId } = await deletableInbox();
    const delivered = ok(await org.getInboxStatus(inbox.id));
    expect(delivered).toMatchObject({ delivered: { messages: 2 } });
    const deletedAt = Date.now();
    await finishAndDelete(actor.token, inbox.id, messageId);

    await runScheduled(deletedAt + 23 * HOUR_MS);
    expect(await storedRows(inbox.id, messageId)).toEqual({ messages: 1, attachments: 1 });
    expect(await ledgerOf(inbox.id)).toEqual([]);

    await runScheduled(deletedAt + 25 * HOUR_MS);
    expect(await storedRows(inbox.id, messageId)).toEqual({ messages: 0, attachments: 0 });
    await runDurableObjectAlarm(env.INBOX.getByName(inbox.id));
    expect(await r2Objects(inbox.id, messageId)).toBe(0);
    expect(ok(await org.getInboxStatus(inbox.id))).toMatchObject({ delivered: { messages: 1 } });
    expect(await ledgerOf(inbox.id)).toEqual([{ kind: "message", messageIds: [messageId], principalId: actor.principalId }]);
  });
});

describe("the record of an erased agent deletion", () => {
  it("writes the ids to the erasure ledger per deleting principal and counts their readers in the control audit", async () => {
    const { org, inbox, actor, messageId } = await deletableInbox();
    const other = await agent(org);
    ok(await org.setGrant(other.principalId, inbox.id, ["read", "act", "delete"]));
    const otherMessage = await deliver(inbox.address);
    await read(actor.token, inbox.id, messageId);
    await read(other.token, inbox.id, messageId);
    const deletedAt = Date.now();
    await finishAndDelete(actor.token, inbox.id, messageId);
    await finishAndDelete(other.token, inbox.id, otherMessage);

    await runScheduled(deletedAt + 25 * HOUR_MS);

    expect(await ledgerOf(inbox.id)).toEqual([
      { kind: "message", messageIds: [messageId], principalId: actor.principalId },
      { kind: "message", messageIds: [otherMessage], principalId: other.principalId },
    ]);
    expect(await agentDeletionAudit(org.organizationId)).toEqual([{
      caller: "scheduled", actorUserId: null, targetType: "inbox", targetId: inbox.id, outcome: "ok",
      details: { erased: 2, readers: 2, principals: [actor.principalId, other.principalId] },
    }]);
    // Recorded once: a later run writes nothing more.
    await runScheduled(deletedAt + 26 * HOUR_MS);
    expect(await ledgerOf(inbox.id)).toHaveLength(2);
    expect(await agentDeletionAudit(org.organizationId)).toHaveLength(1);
  });

  it("is logged as one closed event with counts and ids only", async () => {
    const { inbox, actor, messageId } = await deletableInbox();
    await read(actor.token, inbox.id, messageId);
    const deletedAt = Date.now();
    await finishAndDelete(actor.token, inbox.id, messageId);
    const info = vi.spyOn(console, "info");
    try {
      await runScheduled(deletedAt + 25 * HOUR_MS);
      const events = info.mock.calls.map(([entry]) => entry as Record<string, unknown>)
        .filter((entry) => entry["event"] === "agent-deletions.erased" && entry["inboxId"] === inbox.id);
      expect(events).toEqual([{ event: "agent-deletions.erased", inboxId: inbox.id, erased: 1, readers: 1, more: false, messageIds: [messageId] }]);
    } finally {
      info.mockRestore();
    }
  });
});

describe("a backlog of agent deletions", () => {
  it("is erased at most messagesPerRun per run, oldest deletion first, and finishes over later runs", async () => {
    const { inbox, actor, messageId: first } = await deletableInbox();
    const second = await deliver(inbox.address);
    const third = await deliver(inbox.address);
    const deletedAt = Date.now();
    for (const id of [third, first, second]) await finishAndDelete(actor.token, inbox.id, id);
    const smallBatches = withMessagesPerRun(2);
    const info = vi.spyOn(console, "info");

    await runScheduled(deletedAt + 25 * HOUR_MS, smallBatches);
    expect(info.mock.calls.map(([entry]) => entry as Record<string, unknown>)
      .filter((entry) => entry["event"] === "agent-deletions.erased" && entry["inboxId"] === inbox.id))
      .toEqual([expect.objectContaining({ erased: 2, more: true, messageIds: [third, first] })]);
    info.mockRestore();
    expect(await ledgerOf(inbox.id)).toEqual([{ kind: "message", messageIds: [third, first], principalId: actor.principalId }]);
    expect((await storedRows(inbox.id, second)).messages).toBe(1);

    await runScheduled(deletedAt + 25 * HOUR_MS + 15 * 60 * 1000, smallBatches);
    expect((await ledgerOf(inbox.id)).map(({ messageIds }) => messageIds)).toEqual([[third, first], [second]]);
    expect((await storedRows(inbox.id, second)).messages).toBe(0);
  });
});

describe("a pending message whose retention period ends first", () => {
  it("is deleted by retention, and the erasure due later is a no-op", async () => {
    const { inbox, actor, messageId } = await deletableInbox();
    await finishAndDelete(actor.token, inbox.id, messageId);
    // Deleted an hour before its retention period (90 days by default) ends.
    const deliveredAt = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      const { delivered_at } = state.storage.sql.exec<{ delivered_at: number }>("SELECT delivered_at FROM messages WHERE id = ?", messageId).one();
      state.storage.sql.exec("UPDATE messages SET pending_deletion_at = ? WHERE id = ?", delivered_at + 90 * DAY_MS - HOUR_MS, messageId);
      return delivered_at;
    });

    await runScheduled(deliveredAt + 90 * DAY_MS + 60 * 1000);
    expect(await storedRows(inbox.id, messageId)).toEqual({ messages: 0, attachments: 0 });

    await runScheduled(deliveredAt + 92 * DAY_MS);
    expect(await ledgerOf(inbox.id)).toEqual([]);
  });
});

describe("a failed ledger write", () => {
  it("erases all the same and records the ids, principal and readers on a later run", async () => {
    const { org, inbox, actor, messageId } = await deletableInbox();
    await read(actor.token, inbox.id, messageId);
    const deletedAt = Date.now();
    await finishAndDelete(actor.token, inbox.id, messageId);
    const error = vi.spyOn(console, "error");

    // The ledger is unwritable for the first run only.
    await withLedgerAway(() => runScheduled(deletedAt + 25 * HOUR_MS));
    expect((await storedRows(inbox.id, messageId)).messages).toBe(0);
    expect(await ledgerOf(inbox.id)).toEqual([]);
    expect(await agentDeletionAudit(org.organizationId)).toEqual([]);
    expect(error.mock.calls.map(([entry]) => entry as Record<string, unknown>)
      .filter((entry) => entry["event"] === "agent-deletions.record-failed" && entry["inboxId"] === inbox.id))
      .toEqual([expect.objectContaining({ unrecorded: 1 })]);
    error.mockRestore();

    await runScheduled(deletedAt + 25 * HOUR_MS + 15 * 60 * 1000);
    expect(await ledgerOf(inbox.id)).toEqual([{ kind: "message", messageIds: [messageId], principalId: actor.principalId }]);
    expect(await agentDeletionAudit(org.organizationId)).toEqual([
      expect.objectContaining({ details: { erased: 1, readers: 1, principals: [actor.principalId] } }),
    ]);
    await runScheduled(deletedAt + 26 * HOUR_MS);
    expect(await ledgerOf(inbox.id)).toHaveLength(1);
  });
});

describe("an inbox deleted before a failed ledger write is retried", () => {
  it("has its deletion Workflow record the held erasure before the purge", async () => {
    const { org, inbox, actor, messageId } = await deletableInbox();
    await read(actor.token, inbox.id, messageId);
    const deletedAt = Date.now();
    await finishAndDelete(actor.token, inbox.id, messageId);
    await withLedgerAway(() => runScheduled(deletedAt + 25 * HOUR_MS));
    expect(await ledgerOf(inbox.id)).toEqual([]);
    await using deletion = await introspectWorkflowInstance(env.INBOX_DELETION, inbox.id);
    await deletion.modify(async (m) => {
      await m.disableSleeps();
    });

    ok(await org.deleteInbox(inbox.id));
    await deletion.waitForStatus("complete");

    expect(await ledgerOf(inbox.id)).toEqual([
      { kind: "message", messageIds: [messageId], principalId: actor.principalId },
      { kind: "inbox", messageIds: [], principalId: null },
    ]);
    expect(await agentDeletionAudit(org.organizationId)).toEqual([
      expect.objectContaining({ details: { erased: 1, readers: 1, principals: [actor.principalId] } }),
    ]);
  });
});

describe("a ledger that stays unwritable", () => {
  it("leaves at most one batch erased but unrecorded; the rest stay pending until the ledger is back", async () => {
    const { inbox, actor, messageId: first } = await deletableInbox();
    const second = await deliver(inbox.address);
    const deletedAt = Date.now();
    for (const id of [first, second]) await finishAndDelete(actor.token, inbox.id, id);
    const oneAtATime = withMessagesPerRun(1);

    await withLedgerAway(async () => {
      await runScheduled(deletedAt + 25 * HOUR_MS, oneAtATime);
      await runScheduled(deletedAt + 25 * HOUR_MS + 15 * 60 * 1000, oneAtATime);
    });
    expect((await storedRows(inbox.id, first)).messages).toBe(0);
    expect((await storedRows(inbox.id, second)).messages).toBe(1);

    await runScheduled(deletedAt + 26 * HOUR_MS, oneAtATime);
    await runScheduled(deletedAt + 26 * HOUR_MS + 15 * 60 * 1000, oneAtATime);
    expect((await ledgerOf(inbox.id)).map(({ messageIds }) => messageIds)).toEqual([[first], [second]]);
    expect((await storedRows(inbox.id, second)).messages).toBe(0);
  });
});

describe("the act audit of an erased agent deletion", () => {
  it("keeps the rows and clears their label names, as an erasure does", async () => {
    const { org, inbox, actor, messageId } = await deletableInbox();
    expect((await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, add: ["jane-doe"] })).status).toBe(200);
    const deletedAt = Date.now();
    await finishAndDelete(actor.token, inbox.id, messageId);

    await runScheduled(deletedAt + 25 * HOUR_MS);

    const activity = ok(await env.PROVISIONING.listInboxActivity(contextFor(org.organizationId), { schemaVersion: 1, inboxId: inbox.id }))
      .activity.filter((row) => row.messageId === messageId);
    expect(activity.map(({ operation }) => operation)).toEqual(["delete_message", "set_state", "labels"]);
    expect(activity.find(({ operation }) => operation === "labels")?.details).toEqual({ labelsAdded: [], labelsRemoved: [] });
  });
});
