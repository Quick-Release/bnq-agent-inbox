import { createExecutionContext, createMessageBatch, createScheduledController, env, getQueueResult } from "cloudflare:test";
import { v7 as uuidv7 } from "uuid";
import { describe, expect, it, vi } from "vitest";
import type { Env, IngestMessage } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { attachmentKey, messageIdFromRawKey, rawKey } from "../src/mail-keys.ts";
import { accept, acceptAndConsume, authenticatedMime, captureEnqueuedMail, consume, createAllowlistedInbox, fakeEmail, mime } from "./mail-test-helpers.ts";
import { listDelivered, orgA } from "./provisioning-test-helpers.ts";

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;
/** The sweep visits every active inbox, and tests share the bucket: look only at one inbox's sends. */
const sentTo = (sent: ReadonlyArray<IngestMessage>, inboxId: string) => sent.filter((pointer) => pointer.inboxId === inboxId);
const sweep = (scheduledTime: number, testEnv: Env) =>
  worker.scheduled(createScheduledController({ cron: "*/5 * * * *", scheduledTime }), testEnv);

describe("scheduled reconciliation", () => {
  it("recovers accepted mail after an hour and stores it once across two sweeps before consumption", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "sweep-orphan");
    const to = "Sweep-Orphan+invoices@example.test";
    const raw = authenticatedMime("header-recipient@outside.test", "Missing delivery", "Olá!");
    const receivedAt = Date.now() - 1500;
    const clock = vi.spyOn(Date, "now").mockReturnValue(receivedAt);
    const { sent: [original] } = await accept(to, raw).finally(() => clock.mockRestore());
    const r2Key = original!.r2Key;
    const id = messageIdFromRawKey(r2Key)!;
    const object = (await env.MAIL.head(r2Key))!;
    const inbox = inboxStub(env, inboxId);
    expect(await inbox.getMessage(id)).toBeNull();

    const { sent, testEnv } = captureEnqueuedMail();
    const exactlyOneHourOld = object.uploaded.getTime() + HOUR_MS;
    await sweep(exactlyOneHourOld - 1, testEnv);
    await sweep(exactlyOneHourOld, testEnv);
    expect(sent).toEqual([]);

    await sweep(exactlyOneHourOld + 1, testEnv);
    const recovered = {
      inboxId,
      localPart: "sweep-orphan",
      r2Key,
      envelopeFrom: "bounce@outside.test",
      envelopeTo: to,
      rawSize: new TextEncoder().encode(raw).length,
      receivedAt,
    };
    expect(sentTo(sent, inboxId)).toEqual([recovered]);
    // Within the hour a second sweep does not re-enqueue; an hour later it does,
    // and both pointers still store the message once.
    await sweep(exactlyOneHourOld + 5 * 60 * 1000, testEnv);
    expect(sentTo(sent, inboxId)).toEqual([recovered]);
    await sweep(exactlyOneHourOld + HOUR_MS + 1, testEnv);
    expect(sentTo(sent, inboxId)).toEqual([recovered, recovered]);
    for (const pointer of sentTo(sent, inboxId)) expect((await consume(pointer)).explicitAcks).toHaveLength(1);
    expect(await inbox.getMessage(id)).toMatchObject({
      envelope_from: "bounce@outside.test",
      envelope_to: to,
      raw_size: object.size,
      received_at: receivedAt,
      delivery_sequence: 1,
    });
    await sweep(exactlyOneHourOld + 3 * HOUR_MS, testEnv);
    expect(sentTo(sent, inboxId)).toHaveLength(2);
    expect(await listDelivered(inboxId)).toMatchObject({ ok: true, messages: [{ id }] });
  });

  it("recovers all eligible messages across R2 pages in one sweep", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "sweep-pages");
    const to = "sweep-pages@example.test";
    const scheduledTime = Date.now() + 2 * HOUR_MS;
    const times = [scheduledTime - WEEK_MS - 1, scheduledTime - WEEK_MS, scheduledTime - HOUR_MS - 1, scheduledTime - HOUR_MS];
    const ids = await Promise.all(times.map(async (receivedAt) => {
      const id = uuidv7({ msecs: receivedAt, seq: 0, random: new Uint8Array(16) });
      await env.MAIL.put(rawKey(inboxId, id), authenticatedMime(to, `Mail from ${receivedAt}`, "hello"), {
        customMetadata: { envelopeFrom: "bounce@outside.test", envelopeTo: to, receivedAt: String(receivedAt) },
      });
      await env.MAIL.put(attachmentKey(inboxId, id, 0), "attachment");
      return id;
    }));

    const { sent, testEnv } = captureEnqueuedMail();
    const mail = {
      list: (options?: R2ListOptions) => env.MAIL.list({ ...options, limit: 1 }),
      head: env.MAIL.head.bind(env.MAIL),
    } as R2Bucket;
    await sweep(scheduledTime, { ...testEnv, MAIL: mail });
    const eligible = ids.slice(1, 3);
    expect(sentTo(sent, inboxId).map((pointer) => messageIdFromRawKey(pointer.r2Key))).toEqual(eligible);
    for (const pointer of sentTo(sent, inboxId)) expect((await consume(pointer)).explicitAcks).toHaveLength(1);
    const inbox = inboxStub(env, inboxId);
    for (const id of eligible) expect(await inbox.getMessage(id)).toMatchObject({ id });
    // Future sweeps in this file use their own clock and share the R2 bucket.
    await env.MAIL.delete([ids[0]!, ids[3]!].flatMap((id) => [rawKey(inboxId, id), attachmentKey(inboxId, id, 0)]));
  });

  it("spaces re-enqueues an hour apart, caps them across overlapping sweeps and reports the cap once", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "sweep-cap");
    const to = "sweep-cap@example.test";
    const pointer = (await accept(to, authenticatedMime(to, "Still missing", "hello"))).sent[0]!;
    const { sent, testEnv } = captureEnqueuedMail();
    const scheduledTime = Date.now() + HOUR_MS + 1000;
    const logs = vi.spyOn(console, "log");
    try {
      // Overlapping sweeps within the hour re-enqueue once.
      await Promise.all([0, 1, 2, 3].map((run) => sweep(scheduledTime + run * 5 * 60 * 1000, testEnv)));
      expect(sentTo(sent, inboxId)).toEqual([pointer]);
      // Later sweeps an hour apart use the remaining attempts, then stop.
      for (const hour of [1, 2, 3, 4]) await sweep(scheduledTime + hour * HOUR_MS, testEnv);
      expect(sentTo(sent, inboxId)).toEqual([pointer, pointer, pointer]);
      expect(logs.mock.calls.filter(([line]) => String(line).includes('"event":"reconcile.retry-limit"') && String(line).includes(inboxId)))
        .toHaveLength(1);
      expect(await inboxStub(env, inboxId).getMessage(messageIdFromRawKey(pointer.r2Key)!)).toBeNull();
    } finally {
      logs.mockRestore();
    }
  });

  it("continues after an enqueue fails and preserves that message's retry budget", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "sweep-queue-failure");
    const to = "sweep-queue-failure@example.test";
    const first = (await accept(to, authenticatedMime(to, "Try later", "hello"))).sent[0]!;
    const second = (await accept(to, authenticatedMime(to, "Try now", "hello"))).sent[0]!;
    const { sent, testEnv } = captureEnqueuedMail();
    const queue = {
      send: async (pointer: IngestMessage) => {
        if (pointer.r2Key === first.r2Key) throw new Error("Queue unavailable for first message");
        await testEnv.INGEST.send(pointer);
      },
    } as unknown as Queue<IngestMessage>;
    const scheduledTime = Date.now() + HOUR_MS + 1000;
    await sweep(scheduledTime, { ...testEnv, INGEST: queue });
    expect(sentTo(sent, inboxId)).toEqual([second]);
    expect((await consume(second)).explicitAcks).toHaveLength(1);
    expect(await inboxStub(env, inboxId).getMessage(messageIdFromRawKey(second.r2Key)!)).toMatchObject({ subject: "Try now" });

    // The failed send gave its attempt back, so the next sweep retries at once;
    // after that, attempts are an hour apart and capped at three.
    await sweep(scheduledTime + 5 * 60 * 1000, testEnv);
    for (let hour = 1; hour <= 3; hour++) await sweep(scheduledTime + 5 * 60 * 1000 + hour * HOUR_MS, testEnv);
    expect(sentTo(sent, inboxId)).toEqual([second, first, first, first]);
  });

  it("recovers other inboxes when one inbox cannot be listed", async () => {
    const brokenInbox = await createAllowlistedInbox(orgA, "sweep-r2-failure");
    const inboxId = await createAllowlistedInbox(orgA, "sweep-r2-healthy");
    const to = "sweep-r2-healthy@example.test";
    const pointer = (await accept(to, authenticatedMime(to, "Recover me", "hello"))).sent[0]!;
    const { sent, testEnv } = captureEnqueuedMail();
    const mail = {
      list: (options?: R2ListOptions) => {
        if (options?.prefix === `${brokenInbox}/`) throw new Error("Inbox unavailable");
        return env.MAIL.list(options);
      },
      head: env.MAIL.head.bind(env.MAIL),
    } as R2Bucket;

    await sweep(Date.now() + HOUR_MS + 1000, { ...testEnv, MAIL: mail });
    expect(sent).toEqual([pointer]);
    expect((await consume(pointer)).explicitAcks).toHaveLength(1);
    expect(await inboxStub(env, inboxId).getMessage(messageIdFromRawKey(pointer.r2Key)!)).toMatchObject({ subject: "Recover me" });
  });

  it("leaves only the sender's retry eligible for storage after an initial enqueue fails", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "sweep-sender-retry");
    const to = "sweep-sender-retry@example.test";
    const raw = authenticatedMime(to, "Retry from sender", "hello");
    const error = new Error("Queue unavailable for initial hand-off");
    const queue = { send: async () => { throw error; } } as unknown as Queue<IngestMessage>;
    await expect(worker.email(fakeEmail(to, raw).message, { ...env, INGEST: queue })).rejects.toBe(error);

    const replacement = await acceptAndConsume(to, raw);
    const { sent, testEnv } = captureEnqueuedMail();
    await sweep(Date.now() + HOUR_MS + 1000, testEnv);
    expect(sent).toEqual([]);
    expect(await listDelivered(inboxId)).toMatchObject({
      ok: true, messages: [{ id: messageIdFromRawKey(replacement.r2Key) }],
    });
  });

  it("reports failed raw cleanup and rethrows the initial enqueue error", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "sweep-cleanup-failure");
    const to = "sweep-cleanup-failure@example.test";
    const raw = authenticatedMime(to, "Cleanup failed", "hello");
    const error = new Error("Queue unavailable for initial hand-off");
    const queue = { send: async () => { throw error; } } as unknown as Queue<IngestMessage>;
    const mail = {
      put: env.MAIL.put.bind(env.MAIL),
      delete: async () => { throw new Error("R2 delete unavailable"); },
    } as unknown as R2Bucket;
    const logs = vi.spyOn(console, "log");
    try {
      await expect(worker.email(fakeEmail(to, raw).message, { ...env, INGEST: queue, MAIL: mail })).rejects.toBe(error);
      expect(logs).toHaveBeenCalledWith(expect.stringContaining('"event":"email.raw-cleanup-failed"'));
    } finally {
      logs.mockRestore();
    }

    const { sent, testEnv } = captureEnqueuedMail();
    await sweep(Date.now() + HOUR_MS + 1000, testEnv);
    expect(sent).toHaveLength(1);
    expect((await consume(sent[0]!)).explicitAcks).toHaveLength(1);
    expect(await inboxStub(env, inboxId).getMessage(messageIdFromRawKey(sent[0]!.r2Key)!))
      .toMatchObject({ subject: "Cleanup failed" });
  });

  it.each(["paused", "deleted"])("leaves raw mail for a %s inbox in R2", async (status) => {
    const localPart = `sweep-${status}`;
    const inboxId = await createAllowlistedInbox(orgA, localPart);
    const to = `${localPart}@example.test`;
    const pointer = (await accept(to, authenticatedMime(to, "Accepted while active", "hello"))).sent[0]!;
    const r2Key = pointer.r2Key;
    const object = (await env.MAIL.head(r2Key))!;
    // pauseInbox is test/provisioning-pause-resume.test.ts; there is no deleteInbox RPC yet. Set the state the sweep reads.
    await env.CONTROL.prepare("UPDATE inboxes SET status = ? WHERE id = ?").bind(status, inboxId).run();

    const { sent, testEnv } = captureEnqueuedMail();
    await sweep(object.uploaded.getTime() + HOUR_MS + 1, testEnv);
    expect(sent).toEqual([]);
    expect(await env.MAIL.head(r2Key)).not.toBeNull();
    expect(await inboxStub(env, inboxId).getMessage(messageIdFromRawKey(r2Key)!)).toBeNull();
  });

  it("leaves a quarantine stub alone when its raw cleanup is interrupted", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "sweep-stub");
    const to = "sweep-stub@example.test";
    const pointer = (await accept(to, mime(to, "Unauthenticated", "hello"))).sent[0]!;
    const r2Key = pointer.r2Key;
    const mail = {
      get: env.MAIL.get.bind(env.MAIL),
      list: env.MAIL.list.bind(env.MAIL),
      delete: async () => { throw new Error("R2 cleanup interrupted"); },
    } as unknown as R2Bucket;
    const noQuarantineSpace = {
      ...env.INGESTION_LIMITS,
      quarantineBudget: { messages: 0, bytes: 0 },
    };
    expect((await consume(pointer, { ...env, MAIL: mail, INGESTION_LIMITS: noQuarantineSpace })).retryMessages)
      .toHaveLength(1);
    const object = (await env.MAIL.head(r2Key))!;
    const inbox = inboxStub(env, inboxId);
    const id = messageIdFromRawKey(r2Key)!;
    expect(await inbox.getMessage(id)).toMatchObject({ body_dropped: true, state: "quarantined" });

    const { sent, testEnv } = captureEnqueuedMail();
    await sweep(object.uploaded.getTime() + HOUR_MS + 1, testEnv);
    expect(sent).toEqual([]);
    expect((await consume(pointer, { ...env, INGESTION_LIMITS: noQuarantineSpace })).explicitAcks).toHaveLength(1);
    expect(await env.MAIL.head(r2Key)).toBeNull();
  });

  it("skips malformed raw metadata and recovers mail with a null envelope sender", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "sweep-metadata");
    const to = "sweep-metadata@example.test";
    const receivedAt = Date.now();
    const validMetadata = { envelopeFrom: "", envelopeTo: to, receivedAt: String(receivedAt) };
    const metadata: Record<string, string>[] = [
      validMetadata,
      { envelopeFrom: "", envelopeTo: to },
      { ...validMetadata, receivedAt: "invalid" },
      { envelopeTo: to, receivedAt: String(receivedAt) },
      { ...validMetadata, envelopeFrom: "invalid" },
      { ...validMetadata, envelopeTo: "invalid" },
    ];
    const ids = await Promise.all(metadata.map(async (customMetadata) => {
      const id = uuidv7({ msecs: receivedAt });
      await env.MAIL.put(rawKey(inboxId, id), authenticatedMime(to, "Check metadata", "hello"), { customMetadata });
      return id;
    }));

    const { sent, testEnv } = captureEnqueuedMail();
    await sweep(Date.now() + HOUR_MS + 1000, testEnv);
    expect(sent.map((pointer) => messageIdFromRawKey(pointer.r2Key))).toEqual(ids.slice(0, 1));
    expect((await consume(sent[0]!)).explicitAcks).toHaveLength(1);
    expect(await inboxStub(env, inboxId).getMessage(ids[0]!)).toMatchObject({
      envelope_from: "", envelope_to: to, received_at: receivedAt,
    });
  });

  it("recovers dead-lettered mail and keeps its failure record", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "sweep-dead-letter");
    const to = "sweep-dead-letter@example.test";
    const pointer = (await accept(to, authenticatedMime(to, "Dead-lettered", "hello"))).sent[0]!;
    const r2Key = pointer.r2Key;
    const queue = env.DEAD_LETTER_QUEUE;
    const batch = createMessageBatch(queue, [{ id: crypto.randomUUID(), timestamp: Date.now(), attempts: 4, body: pointer }]);
    const ctx = createExecutionContext();
    await worker.queue(batch, env);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toHaveLength(1);

    const object = (await env.MAIL.head(r2Key))!;
    const { sent, testEnv } = captureEnqueuedMail();
    await sweep(object.uploaded.getTime() + HOUR_MS + 1, testEnv);
    expect(sent).toEqual([pointer]);
    expect((await consume(sent[0]!)).explicitAcks).toHaveLength(1);
    expect(await listDelivered(inboxId)).toMatchObject({
      ok: true, messages: [{ id: messageIdFromRawKey(r2Key) }],
    });
    const { results } = await env.CONTROL.prepare("SELECT queue, body, attempts FROM dead_letters").all();
    expect(results).toContainEqual(expect.objectContaining({ queue, body: JSON.stringify(pointer), attempts: 4 }));
  });
});
