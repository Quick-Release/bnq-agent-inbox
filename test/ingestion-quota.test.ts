import { createExecutionContext, createScheduledController, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env, IngestionLimits } from "../src/env.ts";
import worker from "../src/index.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { ProvisioningEntrypoint } from "../src/provisioning.ts";
import {
  accept, acceptAndConsume, authenticatedMime, captureEnqueuedMail, consume, createAllowlistedInbox, fakeEmail, inboxIdOf, mime,
} from "./mail-test-helpers.ts";

const withQuota = (base: Env, storageQuota: IngestionLimits["storageQuota"]): Env => ({
  ...base,
  INGESTION_LIMITS: { ...base.INGESTION_LIMITS, storageQuota },
});

describe("delivered storage quota", () => {
  it("stores the delivery that exceeds the message limit, then defers only that inbox before any write", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "quota-messages");
    const otherId = await createAllowlistedInbox(env.CLIENT_A, "quota-other");
    const to = "quota-messages@example.test";
    const smallEnv = withQuota(env, { bytes: 1024 ** 3, messages: 1 });

    await acceptAndConsume(to, authenticatedMime(to, "at quota", "first"), smallEnv);
    await acceptAndConsume(to, authenticatedMime(to, "over quota", "second"), smallEnv);
    expect(await env.CLIENT_A.listMessages(inboxId)).toMatchObject({
      ok: true,
      messages: [{ subject: "over quota" }, { subject: "at quota" }],
    });

    const { sent, testEnv } = captureEnqueuedMail(smallEnv);
    const deferred = fakeEmail(to, authenticatedMime(to, "deferred", "third"));
    await expect(worker.email(deferred.message, testEnv)).rejects.toThrow("Inbox storage quota exceeded");
    expect(deferred.rejected).toEqual([]);
    expect(sent).toEqual([]);
    expect((await env.MAIL.list({ prefix: `${inboxId}/` })).objects).toHaveLength(2);

    const otherTo = "quota-other@example.test";
    expect(await acceptAndConsume(otherTo, authenticatedMime(otherTo, "accepted", "hello"), smallEnv))
      .toMatchObject({ inboxId: otherId });
  });

  it.each(["allowlist", "mode"] as const)("counts raw bytes on release by %s and excludes quarantine", async (path) => {
    const localPart = `quota-release-${path}`;
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart }));
    const to = `${localPart}@example.test`;
    const first = authenticatedMime(to, "first", "Olá!");
    const second = authenticatedMime(to, "other", "Café");
    const rawBytes = new TextEncoder().encode(first + second).length;
    const smallEnv = withQuota(env, { bytes: rawBytes - 1, messages: 50_000 });
    const provisioning = new ProvisioningEntrypoint(
      Object.assign(createExecutionContext(), { props: { clientId: "client-a" } }),
      smallEnv,
    );

    await acceptAndConsume(to, mime(to, "unauthenticated", "a".repeat(rawBytes)), smallEnv);
    await acceptAndConsume(to, first, smallEnv);
    await acceptAndConsume(to, second, smallEnv);
    expect(await provisioning.listMessages(inboxId)).toEqual({ ok: true, messages: [] });

    const released = path === "allowlist"
      ? await provisioning.addAllowlistEntries(inboxId, ["outside.test"], "user-a")
      : await provisioning.setPolicyMode(inboxId, "any_authenticated", "user-a");
    expect(released).toEqual({ ok: true });
    expect(await provisioning.listMessages(inboxId)).toMatchObject({
      ok: true,
      messages: [{ subject: "other" }, { subject: "first" }],
    });
    const deferred = fakeEmail(to, first);
    await expect(worker.email(deferred.message, smallEnv)).rejects.toThrow("Inbox storage quota exceeded");
  });

  it("resumes accepting mail after delivered usage drops and does not count a replay", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "quota-resume");
    const to = "quota-resume@example.test";
    const raw = authenticatedMime(to, "stored", "Café");
    const rawBytes = new TextEncoder().encode(raw).length;
    const smallEnv = withQuota(env, { bytes: rawBytes * 2, messages: 2 });

    const oldest = await acceptAndConsume(to, raw, smallEnv);
    const next = await acceptAndConsume(to, raw, smallEnv);
    const latest = await acceptAndConsume(to, raw, smallEnv);
    await expect(worker.email(fakeEmail(to, raw).message, smallEnv)).rejects.toThrow("Inbox storage quota exceeded");

    // Delivered-mail retention is a later feature. Simulate its row deletions, then
    // use an ordinary replay to publish the inbox's resulting quota state.
    await runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id IN (?, ?)",
        messageIdFromRawKey(oldest.r2Key)!, messageIdFromRawKey(next.r2Key)!);
    });
    expect((await consume(latest, smallEnv)).explicitAcks).toHaveLength(1);

    await acceptAndConsume(to, raw, smallEnv);
    await acceptAndConsume(to, raw, smallEnv);
    await expect(worker.email(fakeEmail(to, raw).message, smallEnv)).rejects.toThrow("Inbox storage quota exceeded");
  });

  it("resumes accepting mail after the scheduled job sees a higher configured quota", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "quota-scheduled");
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

  it("retries a failed quota publication after storing the delivery", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "quota-retry");
    const to = "quota-retry@example.test";
    const smallEnv = withQuota(env, { bytes: 1024 ** 3, messages: 1 });
    await acceptAndConsume(to, authenticatedMime(to, "first", "hello"), smallEnv);
    const raw = authenticatedMime(to, "second", "hello");
    const { sent } = await accept(to, raw, smallEnv);
    expect(sent).toHaveLength(1);
    const pointer = sent[0]!;

    await env.CONTROL.prepare(`CREATE TRIGGER fail_quota_publication BEFORE UPDATE OF over_quota ON inboxes
      BEGIN SELECT RAISE(ABORT, 'quota write unavailable'); END`).run();
    try {
      expect((await consume(pointer, smallEnv)).retryMessages).toHaveLength(1);
      expect(await env.CLIENT_A.listMessages(inboxId)).toMatchObject({
        ok: true,
        messages: [{ subject: "second" }, { subject: "first" }],
      });
    } finally {
      await env.CONTROL.prepare("DROP TRIGGER fail_quota_publication").run();
    }

    expect((await consume(pointer, smallEnv)).explicitAcks).toHaveLength(1);
    await expect(worker.email(fakeEmail(to, raw).message, smallEnv)).rejects.toThrow("Inbox storage quota exceeded");
  });
});
