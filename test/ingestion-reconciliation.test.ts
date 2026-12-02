import { createExecutionContext, createMessageBatch, createScheduledController, env, getQueueResult } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { Env, IngestMessage } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { attachmentKey, messageIdFromRawKey, rawKey } from "../src/mail-keys.ts";
import { accept, authenticatedMime, captureEnqueuedMail, consume, createAllowlistedInbox, mime } from "./mail-test-helpers.ts";

const HOUR_MS = 60 * 60 * 1000;
const sweep = (scheduledTime: number, testEnv: Env) =>
  worker.scheduled(createScheduledController({ cron: "*/5 * * * *", scheduledTime }), testEnv);

describe("scheduled reconciliation", () => {
  it("recovers accepted mail after the upload is an hour old and stores it once", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "sweep-orphan");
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
    expect(sent).toEqual([{
      inboxId,
      localPart: "sweep-orphan",
      r2Key,
      envelopeFrom: "bounce@outside.test",
      envelopeTo: to,
      rawSize: new TextEncoder().encode(raw).length,
      receivedAt,
    }]);
    expect((await consume(sent[0]!)).explicitAcks).toHaveLength(1);
    expect(await inbox.getMessage(id)).toMatchObject({
      envelope_from: "bounce@outside.test",
      envelope_to: to,
      raw_size: object.size,
      received_at: receivedAt,
      delivery_sequence: 1,
    });
    await sweep(exactlyOneHourOld + 5 * 60 * 1000, testEnv);
    expect(sent).toHaveLength(1);
    expect(await env.CLIENT_A.listMessages(inboxId)).toMatchObject({ ok: true, messages: [{ id }] });
  });

  it("resumes after a short R2 page and retries an interrupted enqueue", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "sweep-pages");
    const to = "sweep-pages@example.test";
    const pointer = (await accept(to, authenticatedMime(to, "After a page break", "hello"))).sent[0]!;
    const id = messageIdFromRawKey(pointer.r2Key)!;
    const object = (await env.MAIL.head(pointer.r2Key))!;
    await env.MAIL.put(attachmentKey(inboxId, id, 0), "attachment");

    const { sent, testEnv } = captureEnqueuedMail();
    // R2 can return short pages when metadata is included. Keep the real R2 cursor.
    const mail = {
      list: (options?: R2ListOptions) => env.MAIL.list({ ...options, prefix: `${inboxId}/`, limit: 1 }),
    } as R2Bucket;
    const scheduledTime = object.uploaded.getTime() + HOUR_MS + 1000;
    await sweep(scheduledTime, { ...testEnv, MAIL: mail });
    expect(sent).toEqual([]);

    const unavailableQueue = {
      send: async () => { throw new Error("Queue unavailable"); },
    } as unknown as Queue<IngestMessage>;
    await expect(sweep(scheduledTime + 5 * 60 * 1000, { ...testEnv, MAIL: mail, INGEST: unavailableQueue }))
      .rejects.toThrow("Queue unavailable");
    await sweep(scheduledTime + 10 * 60 * 1000, { ...testEnv, MAIL: mail });
    expect(sent).toEqual([pointer]);
    expect((await consume(sent[0]!)).explicitAcks).toHaveLength(1);
    expect(await env.CLIENT_A.listMessages(inboxId)).toMatchObject({ ok: true, messages: [{ id }] });
  });

  it.each(["paused", "deleted"])("leaves raw mail for a %s inbox in R2", async (status) => {
    const localPart = `sweep-${status}`;
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, localPart);
    const to = `${localPart}@example.test`;
    const pointer = (await accept(to, authenticatedMime(to, "Accepted while active", "hello"))).sent[0]!;
    const r2Key = pointer.r2Key;
    const object = (await env.MAIL.head(r2Key))!;
    // The inbox lifecycle RPC is a later feature.
    await env.CONTROL.prepare("UPDATE inboxes SET status = ? WHERE id = ?").bind(status, inboxId).run();

    const { sent, testEnv } = captureEnqueuedMail();
    await sweep(object.uploaded.getTime() + HOUR_MS + 1, testEnv);
    expect(sent).toEqual([]);
    expect(await env.MAIL.head(r2Key)).not.toBeNull();
    expect(await inboxStub(env, inboxId).getMessage(messageIdFromRawKey(r2Key)!)).toBeNull();
  });

  it("leaves a quarantine stub alone when its raw cleanup is interrupted", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "sweep-stub");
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

  it("recovers raw mail with legacy metadata and an empty envelope sender", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "sweep-legacy");
    const to = "sweep-legacy@example.test";
    const id = "019ad968-0000-7000-8000-000000000001";
    const r2Key = rawKey(inboxId, id);
    const raw = authenticatedMime(to, "Legacy orphan", "hello");
    const object = await env.MAIL.put(r2Key, raw, { customMetadata: { envelopeFrom: "", envelopeTo: to } });

    const { sent, testEnv } = captureEnqueuedMail();
    await sweep(object.uploaded.getTime() + HOUR_MS + 1, testEnv);
    expect(sent).toHaveLength(1);
    expect((await consume(sent[0]!)).explicitAcks).toHaveLength(1);
    expect(await inboxStub(env, inboxId).getMessage(id)).toMatchObject({
      envelope_from: "", envelope_to: to, received_at: object.uploaded.getTime(),
    });
  });

  it("recovers dead-lettered mail and keeps its failure record", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "sweep-dead-letter");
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
    expect(await env.CLIENT_A.listMessages(inboxId)).toMatchObject({
      ok: true, messages: [{ id: messageIdFromRawKey(r2Key) }],
    });
    expect(await env.CLIENT_A.deadLetters()).toContainEqual(expect.objectContaining({
      queue, body: JSON.stringify(pointer), attempts: 4,
    }));
  });
});
