/**
 * Scheduled jobs (quota refresh, quarantine expiry in the maintenance call; retention is in mail-retention.test.ts). They visit every inbox in
 * this file's storage, so they live apart from the other ingestion tests.
 */
import { createScheduledController, env, runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { messageIdFromRawKey, messagePrefix } from "../src/mail-keys.ts";
import {
  acceptAndConsume, authenticatedMime, captureEnqueuedMail, createAllowlistedInbox, fakeEmail, inboxIdOf,
  mailWithAttachment, withBudget, withQuota,
} from "./mail-test-helpers.ts";
import { orgA } from "./provisioning-test-helpers.ts";

describe("scheduled quarantine expiry", () => {
  it("stubs expired quarantine, frees its bytes, and keeps the stub ineligible for release", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "quarantine-expiry");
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
    expect(await orgA.listQuarantine(inboxId)).toMatchObject({
      usage: { bytes: budget, messages: 2, evictions: 0, stubs: 0 },
    });

    // The younger message is exactly at the expiry threshold.
    const controller = createScheduledController({ scheduledTime: young.receivedAt + expirySeconds * 1000 });
    await worker.scheduled(controller, {
      ...testEnv,
      INGESTION_LIMITS: { ...testEnv.INGESTION_LIMITS, quarantineExpirySeconds: expirySeconds },
    });
    // The stub is written by the scheduled run; its R2 content goes with the inbox's cleanup alarm.
    expect(await runDurableObjectAlarm(inbox)).toBe(true);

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
    expect(await orgA.listQuarantine(inboxId)).toMatchObject({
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
    expect(await orgA.addAllowlistEntries(inboxId, ["old@outside.test"])).toEqual({ ok: true });
    expect(await inbox.getMessage(oldId)).toMatchObject({ state: "quarantined", body_dropped: true, release: null });
  });

  it("expires every active inbox and leaves R2 deletion to each inbox's alarm", async () => {
    const firstId = inboxIdOf(await orgA.createInbox("expiry-alarm-first"));
    const secondId = inboxIdOf(await orgA.createInbox("expiry-alarm-second"));
    const first = await acceptAndConsume("expiry-alarm-first@example.test",
      authenticatedMime("expiry-alarm-first@example.test", "Old", "Invoice"));
    const second = await acceptAndConsume("expiry-alarm-second@example.test",
      authenticatedMime("expiry-alarm-second@example.test", "Old", "Invoice"));
    const scheduledTime = Date.now() + (env.INGESTION_LIMITS.quarantineExpirySeconds + 1) * 1000;

    await worker.scheduled(createScheduledController({ scheduledTime }), env);

    for (const [inboxId, pointer] of [[firstId, first], [secondId, second]] as const) {
      const inbox = inboxStub(env, inboxId);
      expect(await inbox.getMessage(messageIdFromRawKey(pointer.r2Key)!)).toMatchObject({ body_dropped: true });
      // Not deleted by the scheduled run itself.
      expect(await env.MAIL.head(pointer.r2Key)).not.toBeNull();
      expect(await runDurableObjectAlarm(inbox)).toBe(true);
      expect(await env.MAIL.head(pointer.r2Key)).toBeNull();
    }
  });
});

describe("scheduled quota refresh", () => {
  it("resumes accepting mail after the scheduled job sees a higher configured quota", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "quota-scheduled");
    const to = "quota-scheduled@example.test";
    const raw = authenticatedMime(to, "Stored", "Hello");
    const smallEnv = withQuota(env, { bytes: 1024 ** 3, messages: 1 });
    await acceptAndConsume(to, raw, smallEnv);
    await acceptAndConsume(to, raw, smallEnv);

    const raisedQuotaEnv = withQuota(env, { bytes: 1024 ** 3, messages: 3 });
    const { testEnv } = captureEnqueuedMail(raisedQuotaEnv);
    await expect(worker.email(fakeEmail(to, raw).message, testEnv)).rejects.toThrow("Inbox storage quota exceeded");

    await worker.scheduled(createScheduledController({ scheduledTime: Date.now() }), testEnv);

    expect(await acceptAndConsume(to, raw, raisedQuotaEnv)).toMatchObject({ inboxId });
  });

});
