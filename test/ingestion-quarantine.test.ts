import { createScheduledController, env, runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { Env, IngestionLimits } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { attachmentKey, messageIdFromRawKey, messagePrefix } from "../src/mail-keys.ts";
import {
  accept, acceptAndConsume, authenticatedMime, cloudflareAuth, consume, createAllowlistedInbox, inboxIdOf, mime,
} from "./mail-test-helpers.ts";

const withBudget = (base: Env, quarantineBudget: IngestionLimits["quarantineBudget"]): Env => ({
  ...base,
  INGESTION_LIMITS: { ...base.INGESTION_LIMITS, quarantineBudget },
});

const mailWithAttachment = (to: string, subject: string, author: string, dmarc: "pass" | "fail") =>
  mime(to, subject, [
    "--b", "Content-Type: text/plain", "", "Message body.",
    "--b", 'Content-Type: application/pdf', 'Content-Disposition: attachment; filename="invoice.pdf"',
    "Content-Transfer-Encoding: base64", "", "eA==", "--b--",
  ].join("\r\n"), [
    cloudflareAuth(`mx.cloudflare.net; dmarc=${dmarc} header.from=outside.test`), `From: ${author}`,
  ]).replace("Content-Type: text/plain; charset=utf-8", 'Content-Type: multipart/mixed; boundary="b"');

describe("scheduled quarantine expiry", () => {
  it("stubs expired quarantine, frees its bytes, and keeps the stub ineligible for release", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "quarantine-expiry");
    const to = "quarantine-expiry@example.test";
    const inbox = inboxStub(env, inboxId);
    const oldMime = mailWithAttachment(to, "Old invoice", "old@outside.test", "pass");
    const youngMime = mailWithAttachment(to, "New invoice", "new@outside.test", "pass");
    const budget = new TextEncoder().encode(oldMime + youngMime).length;
    const expirySeconds = 120;
    const testEnv = withBudget(env, { bytes: budget, messages: 10 });
    const old = await acceptAndConsume(to, oldMime, testEnv);
    const delivered = await acceptAndConsume(to, authenticatedMime(to, "Delivered", "Keep this"), testEnv);
    const clock = vi.spyOn(Date, "now").mockReturnValue(delivered.receivedAt + 60_000);
    const young = await acceptAndConsume(to, youngMime, testEnv).finally(() => clock.mockRestore());
    const oldId = messageIdFromRawKey(old.r2Key)!;
    const oldPrefix = messagePrefix(inboxId, oldId);
    expect((await env.MAIL.list({ prefix: oldPrefix })).objects).toHaveLength(2);
    expect(await env.CLIENT_A.listQuarantine(inboxId)).toMatchObject({
      usage: { bytes: budget, messages: 2, evictions: 0, stubs: 0 },
    });

    // The younger message is exactly at the expiry threshold.
    const controller = createScheduledController({ scheduledTime: young.receivedAt + expirySeconds * 1000 });
    await worker.scheduled(controller, {
      ...testEnv,
      INGESTION_LIMITS: { ...testEnv.INGESTION_LIMITS, quarantineExpirySeconds: expirySeconds },
    });

    expect(await inbox.getMessage(oldId)).toMatchObject({
      state: "quarantined", quarantine_reason: "not_allowlisted", author_mailbox: "old@outside.test",
      authentication_verdict: "dmarc_pass", received_at: old.receivedAt, raw_size: old.rawSize,
      body_dropped: true, body_text: null, text_source: "none", attachments: [],
    });
    expect((await env.MAIL.list({ prefix: oldPrefix })).objects).toEqual([]);
    expect(await inbox.getMessage(messageIdFromRawKey(young.r2Key)!)).toMatchObject({
      state: "quarantined", body_dropped: false, attachments: [{ filename: "invoice.pdf" }],
    });
    expect(await env.MAIL.head(young.r2Key)).not.toBeNull();
    expect(await inbox.getMessage(messageIdFromRawKey(delivered.r2Key)!)).toMatchObject({
      state: "delivered", body_dropped: false, body_text: "Keep this\n",
    });
    expect(await env.MAIL.head(delivered.r2Key)).not.toBeNull();
    expect(await env.CLIENT_A.listQuarantine(inboxId)).toMatchObject({
      usage: { bytes: young.rawSize, messages: 1, evictions: 0, stubs: 1 },
      messages: [
        { author_mailbox: "new@outside.test", body_dropped: false },
        { author_mailbox: "old@outside.test", body_dropped: true },
      ],
    });

    const replacement = await acceptAndConsume(to, youngMime, testEnv);
    expect(await inbox.getMessage(messageIdFromRawKey(replacement.r2Key)!)).toMatchObject({
      state: "quarantined", body_dropped: false,
    });
    expect(await env.CLIENT_A.addAllowlistEntries(inboxId, ["old@outside.test"], "user-a")).toEqual({ ok: true });
    expect(await inbox.getMessage(oldId)).toMatchObject({ state: "quarantined", body_dropped: true, release: null });
  });

  it("continues expiring other inboxes when one inbox's R2 cleanup fails", async () => {
    const failedId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "expiry-cleanup-failed" }));
    const healthyId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "expiry-cleanup-healthy" }));
    const failedTo = "expiry-cleanup-failed@example.test";
    const healthyTo = "expiry-cleanup-healthy@example.test";
    const failed = await acceptAndConsume(failedTo, authenticatedMime(failedTo, "Pending cleanup", "Invoice"));
    const healthy = await acceptAndConsume(healthyTo, authenticatedMime(healthyTo, "Clean up now", "Invoice"));
    const failedMessageId = messageIdFromRawKey(failed.r2Key)!;
    const healthyMessageId = messageIdFromRawKey(healthy.r2Key)!;
    const failedPrefix = messagePrefix(failedId, failedMessageId);
    const mail = {
      list: (options?: R2ListOptions) => {
        if (options?.prefix === failedPrefix) throw new Error("R2 cleanup unavailable");
        return env.MAIL.list(options);
      },
      delete: env.MAIL.delete.bind(env.MAIL),
    } as R2Bucket;
    const scheduledTime = Date.now() + (env.INGESTION_LIMITS.quarantineExpirySeconds + 1) * 1000;

    await worker.scheduled(createScheduledController({ scheduledTime }), { ...env, MAIL: mail });

    expect(await inboxStub(env, failedId).getMessage(failedMessageId)).toMatchObject({ body_dropped: true });
    expect(await env.MAIL.head(failed.r2Key)).not.toBeNull();
    expect(await inboxStub(env, healthyId).getMessage(healthyMessageId)).toMatchObject({ body_dropped: true });
    expect(await env.MAIL.head(healthy.r2Key)).toBeNull();

    // The usual ingestion replay can still finish cleanup using the stub.
    expect((await consume(failed)).explicitAcks).toHaveLength(1);
    expect(await env.MAIL.head(failed.r2Key)).toBeNull();
  });
});

describe("quarantine budget", () => {
  it("evicts the oldest non-releasable message to admit a new message", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "budget-eviction" }));
    const to = "budget-eviction@example.test";
    const inbox = inboxStub(env, inboxId);
    const smallEnv = withBudget(env, { bytes: 4096, messages: 3 });
    const protectedMail = await acceptAndConsume(to, authenticatedMime(to, "first supplier", "first invoice"), smallEnv);
    const oldest = await acceptAndConsume(to, mailWithAttachment(to, "oldest", "spoofed@outside.test", "fail"), smallEnv);
    const oldestId = messageIdFromRawKey(oldest.r2Key)!;
    const victimPrefix = messagePrefix(inboxId, oldestId);
    expect(await inbox.getMessage(oldestId)).toMatchObject({
      quarantine_reason: "dmarc_not_pass", attachments: [{ filename: "invoice.pdf" }],
    });
    expect((await env.MAIL.list({ prefix: victimPrefix })).objects).toHaveLength(2);

    const newer = await acceptAndConsume(to, mailWithAttachment(to, "newer", "spoofed@outside.test", "fail"), smallEnv);
    const supplier = await acceptAndConsume(to, authenticatedMime(to, "supplier", "real invoice"), smallEnv);

    expect(await inbox.getMessage(oldestId)).toMatchObject({
      state: "quarantined", quarantine_reason: "dmarc_not_pass", author_mailbox: "spoofed@outside.test",
      authentication_verdict: null, received_at: oldest.receivedAt, raw_size: oldest.rawSize,
      body_dropped: true, body_text: null, text_source: "none", attachments: [],
    });
    expect((await env.MAIL.list({ prefix: victimPrefix })).objects).toEqual([]);
    expect(await inbox.getMessage(messageIdFromRawKey(newer.r2Key)!)).toMatchObject({ body_dropped: false });
    expect(await env.MAIL.head(newer.r2Key)).not.toBeNull();
    expect(await inbox.getMessage(messageIdFromRawKey(supplier.r2Key)!)).toMatchObject({
      quarantine_reason: "not_allowlisted", body_dropped: false, body_text: "real invoice\n",
    });
    expect(await env.MAIL.head(supplier.r2Key)).not.toBeNull();
    expect(await env.MAIL.head(protectedMail.r2Key)).not.toBeNull();
    expect(await env.CLIENT_A.listQuarantine(inboxId)).toMatchObject({
      usage: { bytes: protectedMail.rawSize + newer.rawSize + supplier.rawSize, messages: 3, evictions: 1, stubs: 1 },
    });
  });

  it("evicts nothing when evicting every non-releasable message would still not make room", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "budget-futile" }));
    const to = "budget-futile@example.test";
    const spoofed = mailWithAttachment(to, "spoofed", "spoofed@outside.test", "fail");
    const smallEnv = withBudget(env, { bytes: 8192, messages: 3 });
    const supplierA = await acceptAndConsume(to, authenticatedMime(to, "supplier a", "invoice a"), smallEnv);
    const supplierB = await acceptAndConsume(to, authenticatedMime(to, "supplier b", "invoice b"), smallEnv);
    const spoof = await acceptAndConsume(to, spoofed, smallEnv);

    // Releasable mail fills most of the budget: evicting the one spoofed message
    // frees a slot, but not enough bytes for this large releasable message.
    const big = await acceptAndConsume(to, authenticatedMime(to, "big supplier", "x".repeat(7500)), smallEnv);

    expect(await env.MAIL.head(spoof.r2Key)).not.toBeNull();
    expect(await inboxStub(env, inboxId).getMessage(messageIdFromRawKey(spoof.r2Key)!)).toMatchObject({ body_dropped: false });
    expect(await inboxStub(env, inboxId).getMessage(messageIdFromRawKey(big.r2Key)!)).toMatchObject({ body_dropped: true });
    const listed = await env.CLIENT_A.listQuarantine(inboxId);
    expect(listed).toMatchObject({ usage: { evictions: 0, stubs: 1 } });
    const { messages } = listed as unknown as { messages: ReadonlyArray<{ body_dropped: boolean }> };
    expect(messages.map((m) => m.body_dropped).sort()).toEqual([false, false, false, true]);
    expect(await env.MAIL.head(supplierA.r2Key)).not.toBeNull();
    expect(await env.MAIL.head(supplierB.r2Key)).not.toBeNull();
  });

  it("evicts as many messages as a new message needs under the byte budget", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "budget-bytes" }));
    const to = "budget-bytes@example.test";
    const spoofed = mailWithAttachment(to, "spoofed", "spoofed@outside.test", "fail");
    const bytes = new TextEncoder().encode(spoofed).length;
    const smallEnv = withBudget(env, { bytes: bytes * 2, messages: 10 });
    const first = await acceptAndConsume(to, spoofed, smallEnv);
    const second = await acceptAndConsume(to, spoofed, smallEnv);

    const supplier = await acceptAndConsume(to, authenticatedMime(to, "supplier", "real invoice ".repeat(30)), smallEnv);
    expect(await env.MAIL.head(first.r2Key)).toBeNull();
    expect(await env.MAIL.head(second.r2Key)).toBeNull();
    expect(await env.MAIL.head(supplier.r2Key)).not.toBeNull();
    expect(await env.CLIENT_A.listQuarantine(inboxId)).toMatchObject({
      usage: { bytes: supplier.rawSize, messages: 1, evictions: 2, stubs: 2 },
    });
  });

  it("keeps a metadata-only stub when the byte budget is full of releasable mail", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "budget-stub" }));
    const to = "budget-stub@example.test";
    const inbox = inboxStub(env, inboxId);
    const waiting = authenticatedMime(to, "Waiting", "real invoice ".repeat(20));
    const waitingBytes = new TextEncoder().encode(waiting).length;
    const smallEnv = withBudget(env, { bytes: waitingBytes, messages: 5 });
    const kept = await acceptAndConsume(to, waiting, smallEnv);
    const dropped = await acceptAndConsume(to, mailWithAttachment(to, "Hidden subject", "other@outside.test", "pass"), smallEnv);
    const droppedId = messageIdFromRawKey(dropped.r2Key)!;

    expect(await inbox.getMessage(droppedId)).toMatchObject({
      body_dropped: true, body_text: null, text_source: "none", attachments: [],
    });
    expect((await env.MAIL.list({ prefix: messagePrefix(inboxId, droppedId) })).objects).toEqual([]);
    expect(await env.MAIL.head(kept.r2Key)).not.toBeNull();
    expect(await env.CLIENT_A.listQuarantine(inboxId)).toEqual({
      ok: true, nextCursor: null,
      usage: { bytes: waitingBytes, messages: 1, evictions: 0, stubs: 1 },
      messages: [
        {
          author_mailbox: "other@outside.test", authentication_verdict: "dmarc_pass", quarantine_reason: "not_allowlisted",
          raw_size: dropped.rawSize, received_at: dropped.receivedAt, body_dropped: true,
        },
        {
          author_mailbox: "sender@outside.test", authentication_verdict: "dmarc_pass", quarantine_reason: "not_allowlisted",
          raw_size: kept.rawSize, received_at: kept.receivedAt, body_dropped: false,
        },
      ],
    });

    expect(await env.CLIENT_A.addAllowlistEntries(inboxId, ["other@outside.test"], "user-a")).toEqual({ ok: true });
    expect(await env.CLIENT_A.listMessages(inboxId)).toEqual({ ok: true, messages: [] });
    expect(await env.CLIENT_A.searchMessages(inboxId, "invoice")).toEqual({ ok: true, hits: [] });
    expect(await env.CLIENT_A.setPolicyMode(inboxId, "any_authenticated", "user-a")).toEqual({ ok: true });
    expect(await inbox.getMessage(droppedId)).toMatchObject({ state: "quarantined", body_dropped: true, release: null });
    expect(await inbox.getMessage(messageIdFromRawKey(kept.r2Key)!)).toMatchObject({ state: "delivered", body_dropped: false });
    expect(await env.CLIENT_A.listQuarantine(inboxId)).toMatchObject({
      usage: { bytes: 0, messages: 0, evictions: 0, stubs: 1 },
      messages: [{ author_mailbox: "other@outside.test" }],
    });

    expect(await env.CLIENT_A.setPolicyMode(inboxId, "allowlist", "user-a")).toEqual({ ok: true });
    const replacement = await acceptAndConsume(to, waiting, smallEnv);
    expect(await inbox.getMessage(messageIdFromRawKey(replacement.r2Key)!)).toMatchObject({
      state: "quarantined", body_dropped: false,
    });
  });

  it.each(["eviction", "incoming stub"] as const)("retries partial R2 cleanup for an %s", async (kind) => {
    const localPart = kind === "eviction" ? "budget-retry-eviction" : "budget-retry-stub";
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart }));
    const to = `${localPart}@example.test`;
    const smallEnv = withBudget(env, { bytes: 4096, messages: 1 });
    const first = await acceptAndConsume(to, mailWithAttachment(to, "first", "first@outside.test",
      kind === "eviction" ? "fail" : "pass"), smallEnv);
    const { sent } = await accept(to, mailWithAttachment(to, "second", "second@outside.test", "pass"), smallEnv);
    const second = sent[0]!;
    const [dropped, kept] = kind === "eviction" ? [first, second] : [second, first];
    const droppedId = messageIdFromRawKey(dropped.r2Key)!;
    const droppedPrefix = messagePrefix(inboxId, droppedId);
    const failingBucket = new Proxy(env.MAIL, {
      get(bucket, property) {
        if (property === "delete") return async () => {
          await bucket.delete(dropped.r2Key);
          throw new Error("R2 cleanup interrupted");
        };
        const value = Reflect.get(bucket, property);
        return typeof value === "function" ? value.bind(bucket) : value;
      },
    });

    expect((await consume(second, { ...smallEnv, MAIL: failingBucket })).retryMessages).toHaveLength(1);
    expect(await inboxStub(env, inboxId).getMessage(droppedId)).toMatchObject({ body_dropped: true, attachments: [] });
    expect(await env.MAIL.head(dropped.r2Key)).toBeNull();
    expect((await env.MAIL.list({ prefix: droppedPrefix })).objects).toHaveLength(1);
    expect((await consume(second, smallEnv)).explicitAcks).toHaveLength(1);
    expect((await consume(dropped, smallEnv)).explicitAcks).toHaveLength(1);
    expect((await env.MAIL.list({ prefix: droppedPrefix })).objects).toEqual([]);
    expect(await env.MAIL.head(kept.r2Key)).not.toBeNull();
    expect(await env.CLIENT_A.listQuarantine(inboxId)).toMatchObject({
      usage: { bytes: kept.rawSize, messages: 1, evictions: kind === "eviction" ? 1 : 0, stubs: 1 },
    });
  });

  it("cleans up an attachment written by an overlapping replay after a message became a stub", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "budget-late-write" }));
    const to = "budget-late-write@example.test";
    const smallEnv = withBudget(env, { bytes: 4096, messages: 1 });
    const spoofed = await acceptAndConsume(to, mailWithAttachment(to, "first", "first@outside.test", "fail"), smallEnv);
    const spoofedId = messageIdFromRawKey(spoofed.r2Key)!;
    const supplier = await acceptAndConsume(to, authenticatedMime(to, "supplier", "real invoice"), smallEnv);
    const attachment = attachmentKey(inboxId, spoofedId, 0);
    expect(await env.MAIL.head(attachment)).toBeNull();

    // Simulate an in-flight queue invocation finishing its R2 write before it is interrupted.
    await env.MAIL.put(attachment, "x");
    const now = Date.now();
    vi.setSystemTime(now + 20 * 60_000);
    try {
      expect(await runDurableObjectAlarm(inboxStub(env, inboxId))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect((await env.MAIL.list({ prefix: messagePrefix(inboxId, spoofedId) })).objects).toEqual([]);
    expect(await env.MAIL.head(supplier.r2Key)).not.toBeNull();
  });
});
