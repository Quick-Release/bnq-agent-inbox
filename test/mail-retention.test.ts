/**
 * Mail retention (ADR 0010, ticket #66): the scheduled run's maintenance
 * call deletes delivered mail and quarantine stubs past the inbox's retention
 * period. Time moves through the clock the scheduled run already takes
 * (`scheduledTime`). The scheduled run visits every inbox in this file's
 * storage, so these tests live apart from the other scheduled jobs.
 */
import { createScheduledController, env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { messageIdFromRawKey, messagePrefix } from "../src/mail-keys.ts";
import { agent, freshIp, freshOrganization, HOST, ok } from "./agent-test-helpers.ts";
import { deliverRaw, mailWithAttachments, NOT_FOUND, outward, plainMail, SENDER } from "./agent-mail-helpers.ts";
import { acceptAndConsume, captureEnqueuedMail, fakeEmail, inboxIdOf, withQuota } from "./mail-test-helpers.ts";
import { listDelivered, type TestOrganization } from "./provisioning-test-helpers.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const runScheduled = (scheduledTime: number, testEnv: Env = env) =>
  worker.scheduled(createScheduledController({ scheduledTime }), testEnv);

/** An inbox with `retentionDays` that delivers mail from `SENDER`, and a reader on it. */
const retainingInbox = async (retentionDays?: number, org: TestOrganization = freshOrganization()) => {
  const localPart = `retain-${crypto.randomUUID().slice(0, 8)}`;
  const id = inboxIdOf(await org.createInbox(localPart, retentionDays === undefined ? {} : { retentionDays }));
  expect(await org.addAllowlistEntries(id, [SENDER])).toEqual({ ok: true });
  const reader = await agent(org);
  ok(await org.setGrant(reader.principalId, id, ["read", "act"]));
  return { org, id, address: `${localPart}@example.test`, reader };
};

const get = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));

const feed = async (token: string, inboxId: string, cursor?: string) => {
  const response = await get(token, `/v1/inboxes/${inboxId}/feed${cursor === undefined ? "" : `?cursor=${cursor}`}`);
  expect(response.status).toBe(200);
  return await response.json() as { messages: ReadonlyArray<{ id: string }>; cursor: string; expired_since_cursor: boolean };
};

const deliveredIds = async (inboxId: string) => (await listDelivered(inboxId)).messages.map(({ id }) => id).sort();

const messageIdOf = (pointer: { readonly r2Key: string }) => messageIdFromRawKey(pointer.r2Key)!;

/** Rows derived from messages; an idempotency key outlives its message, its replay content does not. */
const DERIVED_ROWS = {
  decisions: "SELECT count(*) AS n FROM decisions",
  message_labels: "SELECT count(*) AS n FROM message_labels",
  message_access: "SELECT count(*) AS n FROM message_access",
  messages_fts: "SELECT count(*) AS n FROM messages_fts",
  replay_responses: "SELECT count(*) AS n FROM idempotency_keys WHERE response IS NOT NULL",
};

const derivedRows = (inboxId: string) =>
  runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) =>
    Object.fromEntries(Object.entries(DERIVED_ROWS).map(([name, query]) => [name, state.storage.sql.exec<{ n: number }>(query).one().n])));

const r2Objects = async (inboxId: string, messageId: string) =>
  (await env.MAIL.list({ prefix: messagePrefix(inboxId, messageId) })).objects.length;

describe("mail retention", () => {
  it("deletes delivered mail past a short period: 404 to agents, a feed gap, R2 after the alarm, usage and quota", async () => {
    const inbox = await retainingInbox(7);
    const quotaEnv = withQuota(env, { bytes: 1024 ** 3, messages: 1 });
    const start = await feed(inbox.reader.token, inbox.id);
    const old = messageIdOf(await acceptAndConsume(inbox.address,
      mailWithAttachments(inbox.address, "Invoice", [["invoice.pdf", "application/pdf"]]), quotaEnv));
    messageIdOf(await acceptAndConsume(inbox.address, plainMail(inbox.address, "Second", "Body"), quotaEnv));
    expect(await r2Objects(inbox.id, old)).toBe(2);
    expect(await inbox.org.getInboxStatus(inbox.id)).toMatchObject({ overQuota: true, delivered: { messages: 2 } });
    // Over quota: new mail is deferred.
    await expect(worker.email(fakeEmail(inbox.address, plainMail(inbox.address, "Third", "Body")).message, captureEnqueuedMail(quotaEnv).testEnv))
      .rejects.toThrow("Inbox storage quota exceeded");

    // Six days on, nothing has expired.
    await runScheduled(Date.now() + 6 * DAY_MS, quotaEnv);
    expect(await outward(await get(inbox.reader.token, `/v1/inboxes/${inbox.id}/messages/${old}`))).toMatchObject({ status: 200 });

    await runScheduled(Date.now() + 7 * DAY_MS + 60_000, quotaEnv);

    expect(await outward(await get(inbox.reader.token, `/v1/inboxes/${inbox.id}/messages/${old}`))).toEqual(NOT_FOUND);
    expect(await feed(inbox.reader.token, inbox.id, start.cursor)).toMatchObject({ messages: [], expired_since_cursor: true });
    // R2 content goes with the inbox's cleanup alarm, not the scheduled run itself.
    expect(await r2Objects(inbox.id, old)).toBe(2);
    expect(await runDurableObjectAlarm(inboxStub(env, inbox.id))).toBe(true);
    expect(await r2Objects(inbox.id, old)).toBe(0);
    expect(await inbox.org.getInboxStatus(inbox.id)).toMatchObject({ overQuota: false, delivered: { messages: 0, bytes: 0 } });
    // The published quota state lets mail in again.
    expect(await acceptAndConsume(inbox.address, plainMail(inbox.address, "After", "Body"), quotaEnv)).toMatchObject({ inboxId: inbox.id });
  });

  it("ages quarantine stubs from arrival, whatever their expiry time", async () => {
    const inbox = await retainingInbox(7);
    const shortExpiry: Env = { ...env, INGESTION_LIMITS: { ...env.INGESTION_LIMITS, quarantineExpirySeconds: 60 } };
    await acceptAndConsume(inbox.address, plainMail(inbox.address, "Stranger", "Body", { from: "stranger@elsewhere.test" }));
    // Expiry stubs it three days after arrival; retention leaves the young stub.
    await runScheduled(Date.now() + 3 * DAY_MS, shortExpiry);
    expect(await inbox.org.listQuarantine(inbox.id)).toMatchObject({
      messages: [{ author_mailbox: "stranger@elsewhere.test", body_dropped: true }],
    });
    await runScheduled(Date.now() + 6 * DAY_MS, shortExpiry);
    expect(await inbox.org.listQuarantine(inbox.id)).toMatchObject({ messages: [{ body_dropped: true }] });

    // Seven days after arrival, four after it became a stub.
    await runScheduled(Date.now() + 7 * DAY_MS + 60_000, shortExpiry);
    expect(await inbox.org.listQuarantine(inbox.id)).toMatchObject({ messages: [] });
  });

  it("takes the oldest first across stubs and delivered mail", async () => {
    const inbox = await retainingInbox(7);
    const oneAtATime: Env = {
      ...env,
      INGESTION_LIMITS: { ...env.INGESTION_LIMITS, quarantineExpirySeconds: 60 },
      RETENTION_LIMITS: { ...env.RETENTION_LIMITS, messagesPerRun: 1 },
    };
    const arrival = Date.now();
    await acceptAndConsume(inbox.address, plainMail(inbox.address, "Stranger", "Body", { from: "stranger@elsewhere.test" }));
    const dayLater = vi.spyOn(Date, "now").mockReturnValue(arrival + DAY_MS);
    const delivered = await deliverRaw(inbox.address, plainMail(inbox.address, "Later", "Body")).finally(() => dayLater.mockRestore());

    // The stub, a day older, goes first; the delivered message waits for the next run.
    await runScheduled(arrival + 10 * DAY_MS, oneAtATime);
    expect(await inbox.org.listQuarantine(inbox.id)).toMatchObject({ messages: [] });
    expect(await deliveredIds(inbox.id)).toEqual([delivered]);
    await runScheduled(arrival + 10 * DAY_MS, oneAtATime);
    expect(await deliveredIds(inbox.id)).toEqual([]);
  });

  it("ages a released message from its release, not its arrival", async () => {
    const inbox = await retainingInbox(7);
    const stranger = "late@elsewhere.test";
    const released = messageIdOf(await acceptAndConsume(inbox.address, plainMail(inbox.address, "Late", "Body", { from: stranger })));
    const delivered = await deliverRaw(inbox.address, plainMail(inbox.address, "On time", "Body"));
    const releaseClock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * DAY_MS);
    const releasedAt = Date.now();
    await inbox.org.addAllowlistEntries(inbox.id, [stranger]).finally(() => releaseClock.mockRestore());
    expect(await deliveredIds(inbox.id)).toEqual([delivered, released].sort());

    // Eight days after arrival, three after release.
    await runScheduled(releasedAt + 3 * DAY_MS);
    expect(await deliveredIds(inbox.id)).toEqual([released]);

    await runScheduled(releasedAt + 7 * DAY_MS + 60_000);
    expect(await deliveredIds(inbox.id)).toEqual([]);
  });

  it("deletes at most a batch per inbox per run, oldest first, and drains the rest on later runs", async () => {
    const inbox = await retainingInbox(7);
    const smallBatch: Env = { ...env, RETENTION_LIMITS: { ...env.RETENTION_LIMITS, messagesPerRun: 2 } };
    const sent: string[] = [];
    for (const subject of ["One", "Two", "Three"]) sent.push(await deliverRaw(inbox.address, plainMail(inbox.address, subject, "Body")));
    const later = Date.now() + 8 * DAY_MS;

    await runScheduled(later, smallBatch);
    expect(await deliveredIds(inbox.id)).toEqual([sent[2]]);
    await runScheduled(later, smallBatch);
    expect(await deliveredIds(inbox.id)).toEqual([]);
  });

  it("maintains paused inboxes too", async () => {
    const inbox = await retainingInbox(7);
    await deliverRaw(inbox.address, plainMail(inbox.address, "Paused", "Body"));
    expect(await inbox.org.pauseInbox(inbox.id)).toEqual({ ok: true });

    await runScheduled(Date.now() + 8 * DAY_MS);
    expect(await deliveredIds(inbox.id)).toEqual([]);
  });

  it("applies a lowered period to stored mail at the next run", async () => {
    const inbox = await retainingInbox();
    const id = await deliverRaw(inbox.address, plainMail(inbox.address, "Kept", "Body"));
    const later = Date.now() + 10 * DAY_MS;
    await runScheduled(later);
    expect(await deliveredIds(inbox.id)).toEqual([id]);

    ok(await inbox.org.updateInbox(inbox.id, "Shorter", { retentionDays: 7 }));
    await runScheduled(later);
    expect(await deliveredIds(inbox.id)).toEqual([]);
  });
});

describe("a full retention batch", () => {
  it("deletes 200 messages with decisions, labels and access records in one run, within a sane time", async () => {
    const inbox = await retainingInbox(7);
    const unlimited: Env = { ...env, INBOX_RATE_LIMIT: { limit: async () => ({ success: true }) } };
    const stub = inboxStub(env, inbox.id);
    const { messagesPerRun } = env.RETENTION_LIMITS;
    const ids: string[] = [];
    for (let i = 0; i < messagesPerRun; i++) {
      const id = messageIdOf(await acceptAndConsume(inbox.address, plainMail(inbox.address, `Invoice ${i}`, "Body"), unlimited));
      // The act seam the agent API calls, without its per-principal rate limit.
      const outcome = await stub.recordDecision({
        principalId: inbox.reader.principalId, keyId: inbox.reader.keyId, idempotencyKey: `k-${i}`,
        fingerprint: `f-${i}`, messageId: id, limits: env.AGENT_ACTION_LIMITS,
      }, { summary: "Paid", data: { amount: i }, labels: { add: ["paid", "2026"], remove: [] }, state: "needs_human" });
      expect(outcome).toMatchObject({ ok: true, replayed: false });
      ids.push(id);
    }
    expect(await stub.readMessage(ids[0]!, { principalId: inbox.reader.principalId, operation: "get_message" })).not.toBeNull();
    expect(await inbox.org.getInboxStatus(inbox.id)).toMatchObject({ needsHuman: messagesPerRun });
    expect(await derivedRows(inbox.id)).toEqual({
      decisions: messagesPerRun, message_labels: 2 * messagesPerRun, message_access: 1, messages_fts: messagesPerRun, replay_responses: messagesPerRun,
    });

    const started = Date.now();
    await runScheduled(Date.now() + 8 * DAY_MS);
    const elapsedMs = Date.now() - started;

    // Expired whatever its state: `needs_human` is no archive.
    expect(await deliveredIds(inbox.id)).toEqual([]);
    expect(await inbox.org.getInboxStatus(inbox.id)).toMatchObject({ needsHuman: 0 });
    // What cascades from a message has no reader once the message is gone: count it in storage.
    expect(await derivedRows(inbox.id)).toEqual({ decisions: 0, message_labels: 0, message_access: 0, messages_fts: 0, replay_responses: 0 });
    // Locally a full batch takes tens of milliseconds; a second means a scan or a quadratic step crept in.
    expect(elapsedMs).toBeLessThan(1_000);
  }, 60_000);
});
