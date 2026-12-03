/**
 * Pause and resume (ADR 0005, Provisioning and identity grilling): pausing
 * stops intake only; resuming records a catch-up window that the next
 * scheduled sweep covers, so mail accepted just before a long pause is never
 * lost. Seams: the provisioning RPC and the Worker's email(), queue() and
 * scheduled() handlers.
 */
import { createScheduledController, env, runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import {
  accept, acceptAndConsume, authenticatedMime, captureEnqueuedMail, consume, createAllowlistedInbox, inboxIdOf,
  mailWithAttachment, withBudget,
} from "./mail-test-helpers.ts";
import { forbidden, notFound, orgA, orgB } from "./provisioning-test-helpers.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

const sweep = (scheduledTime: number, testEnv: Env) =>
  worker.scheduled(createScheduledController({ cron: "*/15 * * * *", scheduledTime }), testEnv);

const inboxRow = (inboxId: string) =>
  env.CONTROL.prepare("SELECT status, paused_at, catch_up_from FROM inboxes WHERE id = ?").bind(inboxId)
    .first<{ status: string; paused_at: number | null; catch_up_from: number | null }>();

const auditRows = async (method: string, inboxId: string) =>
  (await env.CONTROL.prepare(
    "SELECT organization_id, actor_user_id, caller, method, target_type, target_id, outcome, details FROM control_audit WHERE method = ? AND target_id = ? ORDER BY id",
  ).bind(method, inboxId).all<Record<string, unknown>>()).results;

const invalidState = (message: string) => ({ ok: false, error: { code: "invalid_state", message } });

describe("pauseInbox and resumeInbox", () => {
  it("pause refuses new mail, keeps the inbox readable, and resume lets mail in again", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "pause-intake");
    const to = "pause-intake@example.test";
    const before = Date.now();
    expect(await orgA.pauseInbox(inboxId)).toEqual({ ok: true });
    const paused = await inboxRow(inboxId);
    expect(paused).toMatchObject({ status: "paused", catch_up_from: null });
    expect(paused!.paused_at).toBeGreaterThanOrEqual(before);

    const refused = await accept(to, authenticatedMime(to, "While paused", "hello"));
    expect(refused.rejected).toHaveLength(1);
    expect(refused.sent).toEqual([]);

    // Pausing stops intake only: the inbox stays readable.
    expect(await orgA.getSenderPolicy(inboxId)).toMatchObject({ ok: true, allowlist: ["sender@outside.test"] });
    expect(await orgA.getInboxStatus(inboxId)).toMatchObject({ ok: true, delivered: { messages: 0 } });

    expect(await orgA.resumeInbox(inboxId)).toEqual({ ok: true });
    expect(await inboxRow(inboxId)).toMatchObject({ status: "active", paused_at: null, catch_up_from: paused!.paused_at! - WEEK_MS });
    await acceptAndConsume(to, authenticatedMime(to, "After resume", "hello"));
    expect(await orgA.getInboxStatus(inboxId)).toMatchObject({ ok: true, delivered: { messages: 1 } });

    expect(await auditRows("pauseInbox", inboxId)).toEqual([{
      organization_id: "org-a", actor_user_id: "user-a", caller: "banquinha-dashboard", method: "pauseInbox",
      target_type: "inbox", target_id: inboxId, outcome: "ok", details: null,
    }]);
    expect(await auditRows("resumeInbox", inboxId)).toMatchObject([{ method: "resumeInbox", target_id: inboxId, outcome: "ok" }]);
  });

  it("refuses to pause a paused inbox or resume an active one, and audits the refusal", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("pause-twice"));
    expect(await orgA.resumeInbox(inboxId)).toEqual(invalidState("inbox is not paused"));
    expect(await orgA.pauseInbox(inboxId)).toEqual({ ok: true });
    const { paused_at } = (await inboxRow(inboxId))!;
    expect(await orgA.pauseInbox(inboxId)).toEqual(invalidState("inbox is not active"));
    expect((await inboxRow(inboxId))!.paused_at).toBe(paused_at);
    expect((await auditRows("pauseInbox", inboxId)).map((row) => row.outcome)).toEqual(["ok", "invalid_state"]);
    expect((await auditRows("resumeInbox", inboxId)).map((row) => row.outcome)).toEqual(["invalid_state"]);
  });

  it("refuses both for a deleted inbox", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("pause-deleted"));
    // There is no deleteInbox RPC yet (#26). Set the lifecycle state it writes.
    await env.CONTROL.prepare("UPDATE inboxes SET status = 'deleted' WHERE id = ?").bind(inboxId).run();
    expect(await orgA.pauseInbox(inboxId)).toEqual(invalidState("inbox is deleted"));
    expect(await orgA.resumeInbox(inboxId)).toEqual(invalidState("inbox is deleted"));
    expect(await inboxRow(inboxId)).toMatchObject({ status: "deleted", paused_at: null, catch_up_from: null });
  });

  it("answers not_found for another organization's inbox and forbids readers and impersonation", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("pause-owned"));
    expect(await orgB.pauseInbox(inboxId)).toEqual(notFound);
    expect(await orgA.as({ actorRole: "member" }).pauseInbox(inboxId)).toEqual(forbidden());
    expect(await orgA.as({ impersonating: true }).pauseInbox(inboxId))
      .toEqual(forbidden("impersonated sessions cannot make changes"));
    expect((await inboxRow(inboxId))!.status).toBe("active");
    expect(await orgA.pauseInbox(inboxId)).toEqual({ ok: true });
    expect(await orgB.resumeInbox(inboxId)).toEqual(notFound);
    expect(await orgA.as({ actorRole: "viewer" }).resumeInbox(inboxId)).toEqual(forbidden());
    expect((await inboxRow(inboxId))!.status).toBe("paused");
  });
});

describe("resume catch-up", () => {
  it("stores mail accepted just before an 8-day pause once, on the next sweep, and audits the count", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "resume-catch-up");
    const to = "resume-catch-up@example.test";
    const { sent: [pointer] } = await accept(to, authenticatedMime(to, "In flight", "hello"));
    const id = messageIdFromRawKey(pointer!.r2Key)!;
    const uploaded = (await env.MAIL.head(pointer!.r2Key))!.uploaded.getTime();
    expect(await orgA.pauseInbox(inboxId)).toEqual({ ok: true });
    // The consumer acks without storing while paused; the raw mail stays in R2.
    expect((await consume(pointer!)).explicitAcks).toHaveLength(1);
    const inbox = inboxStub(env, inboxId);
    expect(await inbox.getMessage(id)).toBeNull();

    const { sent, testEnv } = captureEnqueuedMail();
    const mine = () => sent.filter((p) => p.inboxId === inboxId);
    await sweep(uploaded + 2 * HOUR_MS, testEnv);
    expect(mine()).toEqual([]); // paused inboxes are not swept

    const { paused_at: pausedAt } = (await inboxRow(inboxId))!;
    const clock = vi.spyOn(Date, "now").mockReturnValue(uploaded + 8 * DAY_MS);
    expect(await orgA.resumeInbox(inboxId).finally(() => clock.mockRestore())).toEqual({ ok: true });

    await sweep(uploaded + 8 * DAY_MS + HOUR_MS, testEnv);
    expect(mine()).toEqual([pointer]);
    expect((await consume(mine()[0]!)).explicitAcks).toHaveLength(1);
    expect(await inbox.getMessage(id)).toMatchObject({ id, state: "delivered", delivery_sequence: 1 });
    expect((await inboxRow(inboxId))!.catch_up_from).toBeNull();
    expect(await auditRows("resumeCatchUp", inboxId)).toEqual([{
      organization_id: "org-a", actor_user_id: null, caller: "scheduled", method: "resumeCatchUp",
      target_type: "inbox", target_id: inboxId, outcome: "ok", details: JSON.stringify({ from: pausedAt! - WEEK_MS, missing: 1, reenqueued: 1 }),
    }]);

    // The window is gone: a second sweep finds nothing, and the message is stored once.
    await sweep(uploaded + 8 * DAY_MS + 3 * HOUR_MS, testEnv);
    expect(mine()).toHaveLength(1);
    expect(await auditRows("resumeCatchUp", inboxId)).toHaveLength(1);
    expect(await orgA.getInboxStatus(inboxId)).toMatchObject({ ok: true, delivered: { messages: 1 } });
  });

  it("keeps the earliest window when an inbox is paused and resumed again before the sweep", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("resume-twice"));
    const start = Date.now();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(start);
      expect(await orgA.pauseInbox(inboxId)).toEqual({ ok: true });
      clock.mockReturnValue(start + DAY_MS);
      expect(await orgA.resumeInbox(inboxId)).toEqual({ ok: true });
      clock.mockReturnValue(start + 2 * DAY_MS);
      expect(await orgA.pauseInbox(inboxId)).toEqual({ ok: true });
      clock.mockReturnValue(start + 3 * DAY_MS);
      expect(await orgA.resumeInbox(inboxId)).toEqual({ ok: true });
    } finally {
      clock.mockRestore();
    }
    expect((await inboxRow(inboxId))!.catch_up_from).toBe(start - WEEK_MS);
  });
});

describe("scheduled jobs for a paused inbox", () => {
  it("expires quarantined mail in a paused inbox", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "paused-expiry");
    const to = "paused-expiry@example.test";
    const testEnv = withBudget(env, { bytes: 1024 * 1024, messages: 10 });
    const quarantined = await acceptAndConsume(to, mailWithAttachment(to, "Old invoice", "old@outside.test", "pass"), testEnv);
    const id = messageIdFromRawKey(quarantined.r2Key)!;
    expect(await orgA.pauseInbox(inboxId)).toEqual({ ok: true });

    const expirySeconds = 120;
    await worker.scheduled(createScheduledController({ scheduledTime: quarantined.receivedAt + expirySeconds * 1000 + 1 }), {
      ...testEnv,
      INGESTION_LIMITS: { ...testEnv.INGESTION_LIMITS, quarantineExpirySeconds: expirySeconds },
    });
    const inbox = inboxStub(env, inboxId);
    expect(await runDurableObjectAlarm(inbox)).toBe(true);
    expect(await inbox.getMessage(id)).toMatchObject({ state: "quarantined", body_dropped: true, attachments: [] });
    expect(await env.MAIL.head(quarantined.r2Key)).toBeNull();
    expect((await inboxRow(inboxId))!.status).toBe("paused");
  });
});
