/**
 * Erasure (ADR 0010, ticket #68): `findMessages` and `eraseMessages` through
 * the provisioning binding, and the erasure ledger in D1, the operator's
 * interface to it. Stubs come from the scheduled run's quarantine expiry, so
 * time moves through its clock as in the retention tests.
 */
import { createScheduledController, env, introspectWorkflowInstance, runDurableObjectAlarm } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { EraseMessagesInputV1, FindMessagesInputV1, ProvisioningContextV1 } from "../src/contract/provisioning.ts";
import type { Env } from "../src/env.ts";
import { pruneExpiredErasures } from "../src/erasure-ledger.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { messageIdFromRawKey, messagePrefix } from "../src/mail-keys.ts";
import { decisionHttp, labelsHttp } from "./agent-act-helpers.ts";
import { agent, freshIp, freshOrganization, HOST, ok } from "./agent-test-helpers.ts";
import { deliverRaw, mailWithAttachments, NOT_FOUND, outward, plainMail, SENDER } from "./agent-mail-helpers.ts";
import { acceptAndConsume, consume, inboxIdOf } from "./mail-test-helpers.ts";
import { contextFor, type TestOrganization } from "./provisioning-test-helpers.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Every test mail's envelope sender (`fakeEmail`). */
const ENVELOPE_SENDER = "bounce@outside.test";
const STRANGER = "stranger@elsewhere.test";

type Input<T> = T extends unknown ? Omit<T, "schemaVersion"> : never;

/** The erasure methods as one organization's user; an admin, not impersonating, unless overridden. */
const erasureOf = (organizationId: string, overrides: Partial<ProvisioningContextV1> = {}) => {
  const ctx = () => contextFor(organizationId, overrides);
  return {
    findMessages: (input: Input<FindMessagesInputV1>) => env.PROVISIONING.findMessages(ctx(), { schemaVersion: 1, ...input }),
    eraseMessages: (input: Input<EraseMessagesInputV1>) =>
      env.PROVISIONING.eraseMessages(ctx(), { schemaVersion: 1, ...input } as EraseMessagesInputV1),
  };
};

/** Stubs quarantine older than a minute in every inbox, as the scheduled run's expiry does. */
const expireQuarantine = (at: number) => {
  const shortExpiry: Env = { ...env, INGESTION_LIMITS: { ...env.INGESTION_LIMITS, quarantineExpirySeconds: 60 } };
  return worker.scheduled(createScheduledController({ scheduledTime: at }), shortExpiry);
};

/** An inbox that delivers mail from `SENDER` and quarantines the rest. */
const erasableInbox = async (org: TestOrganization = freshOrganization()) => {
  const localPart = `erase-${crypto.randomUUID().slice(0, 8)}`;
  const id = inboxIdOf(await org.createInbox(localPart));
  expect(await org.addAllowlistEntries(id, [SENDER])).toEqual({ ok: true });
  return { org, id, address: `${localPart}@example.test`, erasure: erasureOf(org.organizationId) };
};

const get = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));

const searchIds = async (token: string, inboxId: string, q: string) => {
  const response = await get(token, `/v1/inboxes/${inboxId}/search?q=${encodeURIComponent(q)}&sort=newest`);
  expect(response.status).toBe(200);
  return (await response.json() as { messages: ReadonlyArray<{ id: string }> }).messages.map(({ id }) => id);
};

const r2Objects = async (inboxId: string, messageId: string) =>
  (await env.MAIL.list({ prefix: messagePrefix(inboxId, messageId) })).objects.length;

interface LedgerRow {
  readonly at: number;
  readonly organization_id: string;
  readonly inbox_id: string;
  readonly kind: string;
  readonly message_ids: string;
}

/** The inbox's erasure-ledger rows, oldest first, every column but the row id. */
const ledgerOf = async (inboxId: string) =>
  (await env.CONTROL.prepare("SELECT at, organization_id, inbox_id, kind, message_ids FROM erasure_ledger WHERE inbox_id = ? ORDER BY id")
    .bind(inboxId).all<LedgerRow>()).results;

/** One message of each kind, oldest first: a stub and a quarantined message from `STRANGER`, then a delivered one from `SENDER`. */
const oneOfEachKind = async (inbox: Awaited<ReturnType<typeof erasableInbox>>) => {
  const stub = await deliverRaw(inbox.address, plainMail(inbox.address, "Old stranger", "Body", { from: STRANGER }));
  await expireQuarantine(Date.now() + DAY_MS);
  const quarantined = await deliverRaw(inbox.address, plainMail(inbox.address, "New stranger", "Body", { from: STRANGER }));
  const delivered = messageIdFromRawKey((await acceptAndConsume(inbox.address,
    mailWithAttachments(inbox.address, "Invoice", [["invoice.pdf", "application/pdf"]]))).r2Key)!;
  return { stub, quarantined, delivered };
};

describe("findMessages", () => {
  it("returns metadata only, oldest first, across delivered, quarantined and stub messages", async () => {
    const inbox = await erasableInbox();
    const { stub, quarantined, delivered } = await oneOfEachKind(inbox);

    // The envelope sender, in another case, matches all three.
    const page = ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: ENVELOPE_SENDER.toUpperCase() }));
    expect(page).toEqual({
      ok: true,
      messages: [
        { messageId: stub, receivedAt: expect.any(Number), deliveredAt: null, kind: "stub", rawSize: expect.any(Number), attachments: 0, state: null },
        {
          messageId: quarantined, receivedAt: expect.any(Number), deliveredAt: null, kind: "quarantined",
          rawSize: expect.any(Number), attachments: 0, state: null,
        },
        {
          messageId: delivered, receivedAt: expect.any(Number), deliveredAt: expect.any(Number), kind: "delivered",
          rawSize: expect.any(Number), attachments: 1, state: "new",
        },
      ],
      nextCursor: null,
    });
    // The `From:` author: only that author's messages.
    const fromStranger = ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: "Stranger@Elsewhere.TEST" }));
    expect(fromStranger.messages.map(({ messageId }) => messageId)).toEqual([stub, quarantined]);
    expect(ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER })).messages.map(({ messageId }) => messageId))
      .toEqual([delivered]);
    expect(ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: "nobody@elsewhere.test" })).messages).toEqual([]);
  });
});

describe("eraseMessages by id", () => {
  it("removes the messages from agents, search and R2, returns their readers and writes ids alone to the ledger", async () => {
    const inbox = await erasableInbox();
    const reader = await agent(inbox.org);
    const idle = await agent(inbox.org);
    ok(await inbox.org.setGrant(reader.principalId, inbox.id, ["read", "act"]));
    ok(await inbox.org.setGrant(idle.principalId, inbox.id, ["read"]));
    const { stub, quarantined, delivered } = await oneOfEachKind(inbox);
    const kept = await deliverRaw(inbox.address, plainMail(inbox.address, "Invoice kept", "Body"));
    expect(await searchIds(reader.token, inbox.id, "invoice")).toEqual([kept, delivered]);
    expect((await get(reader.token, `/v1/inboxes/${inbox.id}/messages/${delivered}`)).status).toBe(200);
    expect((await get(reader.token, `/v1/inboxes/${inbox.id}/messages/${delivered}`)).status).toBe(200);
    expect(await r2Objects(inbox.id, delivered)).toBe(2);
    const unknown = crypto.randomUUID();
    const before = Date.now();

    const erased = ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, messageIds: [delivered, quarantined, stub, unknown, delivered] }));

    expect(erased).toEqual({
      ok: true, erased: 3, skipped: 1, more: false,
      readers: [{ messageId: delivered, principalId: reader.principalId, firstAt: expect.any(Number), lastAt: expect.any(Number) }],
    });
    expect(erased.readers[0]!.firstAt).toBeLessThanOrEqual(erased.readers[0]!.lastAt);
    expect(await outward(await get(reader.token, `/v1/inboxes/${inbox.id}/messages/${delivered}`))).toEqual(NOT_FOUND);
    expect(await searchIds(reader.token, inbox.id, "invoice")).toEqual([kept]);
    expect(ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: ENVELOPE_SENDER })).messages.map(({ messageId }) => messageId))
      .toEqual([kept]);
    expect(await inbox.org.listQuarantine(inbox.id)).toMatchObject({ messages: [] });
    // R2 content goes with the inbox's cleanup alarm, as for retention.
    expect(await runDurableObjectAlarm(inboxStub(env, inbox.id))).toBe(true);
    for (const id of [delivered, quarantined, stub]) expect(await r2Objects(inbox.id, id), id).toBe(0);
    expect(await r2Objects(inbox.id, kept)).toBe(1);

    // Ids only: no sender, subject or reader; an unknown id is not recorded.
    const [entry, ...rest] = await ledgerOf(inbox.id);
    expect(rest).toEqual([]);
    expect(entry).toEqual({ at: expect.any(Number), organization_id: inbox.org.organizationId, inbox_id: inbox.id, kind: "message", message_ids: expect.any(String) });
    expect(JSON.parse(entry!.message_ids).sort()).toEqual([delivered, quarantined, stub].sort());
    expect(entry!.at).toBeGreaterThanOrEqual(before);
  });
});

describe("eraseMessages and the act audit", () => {
  it("clears label names in the erased messages' audit rows and keeps the rows; other messages keep theirs", async () => {
    const inbox = await erasableInbox();
    const actor = await agent(inbox.org);
    ok(await inbox.org.setGrant(actor.principalId, inbox.id, ["read", "act"]));
    const erasedId = await deliverRaw(inbox.address, plainMail(inbox.address, "Jane", "Body"));
    const keptId = await deliverRaw(inbox.address, plainMail(inbox.address, "Other", "Body"));
    for (const messageId of [erasedId, keptId]) {
      expect((await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, add: ["jane-doe"] })).status).toBe(200);
      expect((await labelsHttp({ token: actor.token, inboxId: inbox.id, messageId, remove: ["jane-doe"] })).status).toBe(200);
      expect((await decisionHttp({
        token: actor.token, inboxId: inbox.id, messageId, body: { summary: "Filed", labels: { add: ["jane-doe"] } },
      })).status).toBe(201);
    }

    ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, messageIds: [erasedId] }));

    const activity = ok(await env.PROVISIONING.listInboxActivity(
      contextFor(inbox.org.organizationId), { schemaVersion: 1, inboxId: inbox.id },
    )).activity;
    const labelsOf = (messageId: string) => activity.filter((row) => row.messageId === messageId)
      .map((row) => ({ operation: row.operation, labels: row.details && "labelsAdded" in row.details
        ? [row.details.labelsAdded, row.details.labelsRemoved] : null }));
    expect(labelsOf(erasedId)).toEqual([
      { operation: "record_decision", labels: [[], []] },
      { operation: "labels", labels: [[], []] },
      { operation: "labels", labels: [[], []] },
    ]);
    expect(labelsOf(keptId)).toEqual([
      { operation: "record_decision", labels: [["jane-doe"], []] },
      { operation: "labels", labels: [[], ["jane-doe"]] },
      { operation: "labels", labels: [["jane-doe"], []] },
    ]);
  });
});

describe("who may find and erase", () => {
  it.each([
    ["a member", { actorRole: "member" }, "role cannot"],
    ["a viewer", { actorRole: "viewer" }, "role cannot"],
    ["an impersonated owner", { actorRole: "owner", impersonating: true }, "impersonated sessions cannot"],
  ] as const)("refuses %s, and finds or erases nothing", async (_who, overrides, refusal) => {
    const inbox = await erasableInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Kept", "Body"));
    const refused = erasureOf(inbox.org.organizationId, overrides);
    const forbidden = (what: string) => ({ ok: false, error: { code: "forbidden", message: `${refusal} ${what}` } });

    expect(await refused.findMessages({ inboxId: inbox.id, sender: SENDER })).toEqual(forbidden("look up messages"));
    expect(await refused.eraseMessages({ inboxId: inbox.id, messageIds: [id] })).toEqual(forbidden("make changes"));
    expect(await refused.eraseMessages({ inboxId: inbox.id, sender: SENDER })).toEqual(forbidden("make changes"));
    expect(ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER })).messages.map(({ messageId }) => messageId)).toEqual([id]);
  });

  it("lets an owner erase, and answers another organization's inbox as not found", async () => {
    const inbox = await erasableInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Mine", "Body"));
    const stranger = erasureOf(`org-${crypto.randomUUID()}`);
    const notFound = { ok: false, error: { code: "not_found", message: "inbox not found" } };
    expect(await stranger.findMessages({ inboxId: inbox.id, sender: SENDER })).toEqual(notFound);
    expect(await stranger.eraseMessages({ inboxId: inbox.id, messageIds: [id] })).toEqual(notFound);

    const owner = erasureOf(inbox.org.organizationId, { actorRole: "owner" });
    expect(ok(await owner.eraseMessages({ inboxId: inbox.id, messageIds: [id] }))).toMatchObject({ erased: 1 });
  });
});

describe("a deleted inbox", () => {
  it("is invalid_state for both methods", async () => {
    const inbox = await erasableInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Gone", "Body"));
    // Let the purge finish, so no later scheduled run in this file restarts it.
    await using deletion = await introspectWorkflowInstance(env.INBOX_DELETION, inbox.id);
    await deletion.modify(async (m) => {
      await m.disableSleeps();
    });
    ok(await inbox.org.deleteInbox(inbox.id));
    await deletion.waitForStatus("complete");
    const deleted = { ok: false, error: { code: "invalid_state", message: "inbox is deleted" } };
    expect(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER })).toEqual(deleted);
    expect(await inbox.erasure.eraseMessages({ inboxId: inbox.id, messageIds: [id] })).toEqual(deleted);
  });
});

describe("the erasure audit", () => {
  it("records counts in the control audit, never an address", async () => {
    const inbox = await erasableInbox();
    const ids = [await deliverRaw(inbox.address, plainMail(inbox.address, "One", "Body"))];
    ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER, limit: 10 }));
    ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, sender: SENDER }));
    ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, messageIds: [...ids, crypto.randomUUID()] }));
    expect(await erasureOf(inbox.org.organizationId, { actorRole: "member" }).findMessages({ inboxId: inbox.id, sender: SENDER }))
      .toMatchObject({ ok: false });

    const entries = ok(await env.PROVISIONING.listControlAudit(contextFor(inbox.org.organizationId), { schemaVersion: 1 }))
      .entries.filter(({ method }) => method === "findMessages" || method === "eraseMessages");
    expect(entries.map(({ method, outcome, targetType, details }) => ({ method, outcome, targetType, details }))).toEqual([
      { method: "findMessages", outcome: "forbidden", targetType: null, details: null },
      { method: "eraseMessages", outcome: "ok", targetType: "inbox", details: { by: "ids", requested: 2, erased: 0, skipped: 2, readers: 0, more: false } },
      { method: "eraseMessages", outcome: "ok", targetType: "inbox", details: { by: "sender", erased: 1, skipped: 0, readers: 0, more: false } },
      { method: "findMessages", outcome: "ok", targetType: "inbox", details: { limit: 10, found: 1 } },
    ]);
    expect(JSON.stringify(entries)).not.toContain("@");
  });
});

describe("a replayed queue pointer after erasure", () => {
  it("stores nothing again, though the raw mail waits in R2 for the cleanup alarm, and finishes the cleanup", async () => {
    const inbox = await erasableInbox();
    const pointer = await acceptAndConsume(inbox.address, plainMail(inbox.address, "Jane", "Body"));
    const id = messageIdFromRawKey(pointer.r2Key)!;
    expect(ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, messageIds: [id] }))).toMatchObject({ erased: 1 });
    expect(await r2Objects(inbox.id, id)).toBe(1);
    // Being deleted is not missing: the reconciliation sweep must not re-enqueue it.
    expect(await inboxStub(env, inbox.id).missingMessages([id])).toEqual([]);

    expect((await consume(pointer)).explicitAcks).toHaveLength(1);

    expect(ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER })).messages).toEqual([]);
    expect(await inbox.org.getInboxStatus(inbox.id)).toMatchObject({ delivered: { messages: 0, bytes: 0 } });
    expect(await r2Objects(inbox.id, id)).toBe(0);
  });
});

describe("a sender that is not an address", () => {
  it.each(["   ", "", "no-at-sign", " @ "])("refuses %j for both methods", async (sender) => {
    const inbox = await erasableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "Kept", "Body"));
    const invalid = { ok: false, error: { code: "invalid_input" } };
    expect(await inbox.erasure.findMessages({ inboxId: inbox.id, sender })).toMatchObject(invalid);
    expect(await inbox.erasure.eraseMessages({ inboxId: inbox.id, sender })).toMatchObject(invalid);
    expect(ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER })).messages).toHaveLength(1);
  });
});

describe("repeating an erasure", () => {
  it("erases nothing more, skips what is gone and writes no second ledger entry", async () => {
    const inbox = await erasableInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Once", "Body"));
    expect(ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, messageIds: [id] }))).toMatchObject({ erased: 1, skipped: 0 });

    expect(ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, messageIds: [id] })))
      .toEqual({ ok: true, erased: 0, skipped: 1, readers: [], more: false });
    expect(ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, sender: SENDER })))
      .toEqual({ ok: true, erased: 0, skipped: 0, readers: [], more: false });
    expect((await ledgerOf(inbox.id)).map(({ message_ids }) => JSON.parse(message_ids))).toEqual([[id]]);
    expect(await inbox.org.getInboxStatus(inbox.id)).toMatchObject({ delivered: { messages: 0, bytes: 0 } });
  });
});

describe("paging", () => {
  it("pages findMessages oldest first with no message twice or missed", async () => {
    const inbox = await erasableInbox();
    const sent: string[] = [];
    for (const subject of ["One", "Two", "Three"]) sent.push(await deliverRaw(inbox.address, plainMail(inbox.address, subject, "Body")));

    const first = ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER, limit: 2 }));
    expect(first.messages.map(({ messageId }) => messageId)).toEqual(sent.slice(0, 2));
    expect(first.nextCursor).toEqual({ receivedAt: first.messages[1]!.receivedAt, messageId: sent[1] });
    const second = ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER, limit: 2, cursor: first.nextCursor! }));
    expect(second).toEqual({ ok: true, messages: [expect.objectContaining({ messageId: sent[2] })], nextCursor: null });
  });

  it("erases a sender's mail 500 at a time, oldest first, with `more` until none is left", async () => {
    const inbox = await erasableInbox();
    const unlimited: Env = { ...env, INBOX_RATE_LIMIT: { limit: async () => ({ success: true }) } };
    const sent: string[] = [];
    for (let i = 0; i < 501; i++) {
      sent.push(messageIdFromRawKey((await acceptAndConsume(inbox.address, plainMail(inbox.address, `Mail ${i}`, "Body"), unlimited)).r2Key)!);
    }

    expect(ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, sender: SENDER }))).toMatchObject({ erased: 500, more: true });
    expect(ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER })).messages.map(({ messageId }) => messageId))
      .toEqual([sent[500]]);
    expect(ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, sender: SENDER }))).toMatchObject({ erased: 1, more: false });

    // A by-sender erasure stores the ids it resolved to, one entry per call.
    expect((await ledgerOf(inbox.id)).map(({ message_ids }) => JSON.parse(message_ids))).toEqual([sent.slice(0, 500), [sent[500]]]);
  }, 120_000);
});

describe("a failed ledger write", () => {
  it("answers unavailable after the erasure, and the repeated call records the ids it erased and returns their readers", async () => {
    const inbox = await erasableInbox();
    const reader = await agent(inbox.org);
    ok(await inbox.org.setGrant(reader.principalId, inbox.id, ["read"]));
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Jane", "Body"));
    expect((await get(reader.token, `/v1/inboxes/${inbox.id}/messages/${id}`)).status).toBe(200);
    // The ledger is unwritable for the first call only.
    await env.CONTROL.exec("ALTER TABLE erasure_ledger RENAME TO erasure_ledger_away");
    const failed = await inbox.erasure.eraseMessages({ inboxId: inbox.id, sender: SENDER })
      .finally(() => env.CONTROL.exec("ALTER TABLE erasure_ledger_away RENAME TO erasure_ledger"));
    expect(failed).toEqual({ ok: false, error: { code: "unavailable", message: "temporarily unavailable; retry" } });
    // Erased all the same: live storage never waits on the ledger.
    expect(ok(await inbox.erasure.findMessages({ inboxId: inbox.id, sender: SENDER })).messages).toEqual([]);
    expect(await ledgerOf(inbox.id)).toEqual([]);

    // The by-sender retry resolves to nothing, yet records what the first call
    // erased and returns its readers, whose access records went with the mail.
    expect(ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, sender: SENDER }))).toEqual({
      ok: true, erased: 0, skipped: 0, more: false,
      readers: [{ messageId: id, principalId: reader.principalId, firstAt: expect.any(Number), lastAt: expect.any(Number) }],
    });
    expect((await ledgerOf(inbox.id)).map(({ message_ids }) => JSON.parse(message_ids))).toEqual([[id]]);
    // Once recorded, never again, and its readers are not returned again.
    expect(ok(await inbox.erasure.eraseMessages({ inboxId: inbox.id, sender: SENDER })))
      .toEqual({ ok: true, erased: 0, skipped: 0, readers: [], more: false });
    expect(await ledgerOf(inbox.id)).toHaveLength(1);
  });
});

describe("erasure ledger pruning", () => {
  it("prunes entries older than the ledger period at the scheduled run and keeps younger ones", async () => {
    const inboxId = crypto.randomUUID();
    const runAt = Date.now() + DAY_MS;
    const period = env.RETENTION_LIMITS.erasureLedgerDays * DAY_MS;
    expect(env.RETENTION_LIMITS.erasureLedgerDays).toBe(60);
    const write = (at: number, ids: ReadonlyArray<string>) =>
      env.CONTROL.prepare("INSERT INTO erasure_ledger (at, organization_id, inbox_id, kind, message_ids) VALUES (?, 'org-p', ?, 'message', ?)")
        .bind(at, inboxId, JSON.stringify(ids)).run();
    await write(runAt - period - 60_000, ["old"]);
    await write(runAt - period + 60_000, ["young"]);

    await worker.scheduled(createScheduledController({ scheduledTime: runAt }), env);

    expect((await ledgerOf(inboxId)).map(({ message_ids }) => JSON.parse(message_ids))).toEqual([["young"]]);
  });

  it("prunes at most rowsPerRun entries per run, oldest first", async () => {
    const inboxId = crypto.randomUUID();
    const now = Date.now();
    const old = now - env.RETENTION_LIMITS.erasureLedgerDays * DAY_MS - 60_000;
    for (const [offset, id] of [[2, "c"], [0, "a"], [1, "b"]] as const) {
      await env.CONTROL.prepare("INSERT INTO erasure_ledger (at, organization_id, inbox_id, kind, message_ids) VALUES (?, 'org-p', ?, 'message', ?)")
        .bind(old - 3_000 + offset, inboxId, JSON.stringify([id])).run();
    }
    const twoPerRun: Env = { ...env, RETENTION_LIMITS: { ...env.RETENTION_LIMITS, rowsPerRun: 2 } };

    expect(await pruneExpiredErasures(now, twoPerRun)).toBe(2);
    expect((await ledgerOf(inboxId)).map(({ message_ids }) => JSON.parse(message_ids))).toEqual([["c"]]);
    expect(await pruneExpiredErasures(now, twoPerRun)).toBe(1);
    expect(await ledgerOf(inboxId)).toEqual([]);
  });
});
