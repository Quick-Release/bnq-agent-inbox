import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { Env, IngestionLimits } from "../src/env.ts";
import worker from "../src/index.ts";
import { acceptAndConsume, authenticatedMime, captureEnqueuedMail, createAllowlistedInbox, fakeEmail } from "./mail-test-helpers.ts";
import { listDelivered, orgA } from "./provisioning-test-helpers.ts";

/** What the runbook's `wrangler d1 execute` runs (docs/runbooks/hold-mail.md). */
const setHold = (on: boolean) => env.CONTROL.prepare("UPDATE service_settings SET hold_mail = ? WHERE id = 1").bind(on ? 1 : 0).run();

afterEach(() => setHold(false));

describe("hold switch", () => {
  it("defers mail while the hold is on, before any write, and lets the retry in once it is off", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "hold-on");
    const to = "hold-on@example.test";
    const raw = authenticatedMime(to, "held", "hello");
    await setHold(true);

    const { sent, testEnv } = captureEnqueuedMail();
    const held = fakeEmail(to, raw);
    await expect(worker.email(held.message, testEnv)).rejects.toThrow("Mail is held");
    expect(held.rejected).toEqual([]);
    expect(sent).toEqual([]);
    expect((await env.MAIL.list({ prefix: `${inboxId}/` })).objects).toEqual([]);
    expect(await listDelivered(inboxId)).toEqual({ ok: true, messages: [] });

    await setHold(false);
    await acceptAndConsume(to, raw);
    expect(await listDelivered(inboxId)).toMatchObject({ ok: true, messages: [{ subject: "held" }] });
  });

  it("defers instead of rejecting mail that would otherwise bounce", async () => {
    await setHold(true);
    const tiny: Env = { ...env, INGESTION_LIMITS: { ...env.INGESTION_LIMITS, sizeCapBytes: 1 } satisfies IngestionLimits };
    for (const [to, testEnv] of [["nobody-here@example.test", env], ["hold-oversize@example.test", tiny]] as const) {
      const held = fakeEmail(to, authenticatedMime(to, "held", "hello"));
      await expect(worker.email(held.message, testEnv)).rejects.toThrow("Mail is held");
      expect(held.rejected).toEqual([]);
    }
  });

  it("defers mail when the hold cannot be read", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "hold-unreadable");
    const to = "hold-unreadable@example.test";
    const broken = { prepare: () => { throw new Error("D1 unavailable"); } } as unknown as D1Database;
    const { sent, testEnv } = captureEnqueuedMail({ ...env, CONTROL: broken });
    const mail = fakeEmail(to, authenticatedMime(to, "unread", "hello"));
    await expect(worker.email(mail.message, testEnv)).rejects.toThrow();
    expect(mail.rejected).toEqual([]);
    expect(sent).toEqual([]);
    expect((await env.MAIL.list({ prefix: `${inboxId}/` })).objects).toEqual([]);
  });
});
