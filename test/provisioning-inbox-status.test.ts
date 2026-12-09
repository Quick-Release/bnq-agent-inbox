import { createExecutionContext, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { ProvisioningEntrypoint } from "../src/provisioning.ts";
import { acceptAndConsume, authenticatedMime, createAllowlistedInbox, inboxIdOf, mime, withBudget, withQuota } from "./mail-test-helpers.ts";
import { actableInbox, deliver, setStateHttp } from "./agent-act-helpers.ts";
import { contextFor, notFound, orgA, orgB } from "./provisioning-test-helpers.ts";

/**
 * Inbox status for Banquinha (ADR 0007, 2026-12-03): counts and bytes only,
 * never attacker-written text.
 */

const byteLength = (raw: string) => new TextEncoder().encode(raw).length;

/** The entrypoint with test limits, as the binding would run it with that config. */
const provisioningWith = (testEnv: Env) =>
  new ProvisioningEntrypoint(Object.assign(createExecutionContext(), { props: { caller: "banquinha-dashboard" } }), testEnv);

const statusOf = (testEnv: Env, inboxId: string) =>
  provisioningWith(testEnv).getInboxStatus(contextFor("org-a", { actorRole: "viewer" }), { schemaVersion: 1, inboxId });

describe("getInboxStatus", () => {
  it("is empty for a new inbox, with the quarantine budget, the storage quota and the retention period", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("status-new", { retentionDays: 30 }));
    const { quarantineBudget } = env.INGESTION_LIMITS;
    expect(await orgA.as({ actorRole: "viewer", impersonating: true }).getInboxStatus(inboxId)).toEqual({
      ok: true,
      delivered: { messages: 0, bytes: 0 },
      quarantine: { messages: 0, bytes: 0, budget: { messages: quarantineBudget.messages, bytes: quarantineBudget.bytes } },
      overQuota: false,
      lastDeliveredAt: null,
      needsHuman: 0,
      storageQuotaBytes: env.INGESTION_LIMITS.storageQuota.bytes,
      retentionDays: 30,
    });
  });

  it("counts delivered and quarantined mail from email() and queue(), with no mail text", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "status-counts");
    const to = "status-counts@example.test";
    const delivered = [authenticatedMime(to, "Secret subject one", "body one"), authenticatedMime(to, "Secret subject two", "body two")];
    const quarantined = mime(to, "Unauthenticated subject", "attacker body");
    const testEnv = withBudget(env, { bytes: 1024 * 1024, messages: 10 });

    const before = Date.now();
    for (const raw of delivered) await acceptAndConsume(to, raw, testEnv);
    await acceptAndConsume(to, quarantined, testEnv);
    const after = Date.now();

    const status = await statusOf(testEnv, inboxId);
    expect(status).toEqual({
      ok: true,
      delivered: { messages: 2, bytes: byteLength(delivered[0]!) + byteLength(delivered[1]!) },
      quarantine: { messages: 1, bytes: byteLength(quarantined), budget: { messages: 10, bytes: 1024 * 1024 } },
      overQuota: false,
      lastDeliveredAt: expect.any(Number),
      needsHuman: 0,
      storageQuotaBytes: testEnv.INGESTION_LIMITS.storageQuota.bytes,
      retentionDays: 90,
    });
    const lastDeliveredAt = (status as { lastDeliveredAt: number }).lastDeliveredAt;
    expect(lastDeliveredAt).toBeGreaterThanOrEqual(before);
    expect(lastDeliveredAt).toBeLessThanOrEqual(after);

    const json = JSON.stringify(status);
    for (const text of ["subject", "Secret", "Unauthenticated", "body", "sender", "outside.test", "from"]) {
      expect(json, text).not.toContain(text);
    }
  });

  it("does not count a quarantine stub against the budget", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("status-stub"));
    const to = "status-stub@example.test";
    const raw = mime(to, "too big", "x".repeat(2048));
    const testEnv = withBudget(env, { bytes: 1024, messages: 10 });
    await acceptAndConsume(to, raw, testEnv);
    expect(await statusOf(testEnv, inboxId)).toMatchObject({
      ok: true,
      delivered: { messages: 0, bytes: 0 },
      quarantine: { messages: 0, bytes: 0, budget: { messages: 10, bytes: 1024 } },
    });
  });

  it("reports overQuota while delivered mail exceeds the storage quota", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "status-quota");
    const to = "status-quota@example.test";
    const smallEnv = withQuota(env, { bytes: 1024 ** 3, messages: 1 });

    await acceptAndConsume(to, authenticatedMime(to, "at quota", "first"), smallEnv);
    expect(await statusOf(smallEnv, inboxId)).toMatchObject({ ok: true, delivered: { messages: 1 }, overQuota: false });

    await acceptAndConsume(to, authenticatedMime(to, "over quota", "second"), smallEnv);
    expect(await statusOf(smallEnv, inboxId)).toMatchObject({ ok: true, delivered: { messages: 2 }, overQuota: true });
  });

  it("answers another organization's inbox exactly like a missing one", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("status-other-org"));
    expect(await orgB.getInboxStatus(inboxId)).toEqual(notFound);
    expect(await orgB.getInboxStatus(crypto.randomUUID())).toEqual(notFound);
  });

  it("returns invalid_state for a deleted inbox", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("status-deleted"));
    expect(await orgA.deleteInbox(inboxId)).toMatchObject({ ok: true });
    expect(await orgA.getInboxStatus(inboxId)).toEqual({ ok: false, error: { code: "invalid_state", message: "inbox is deleted" } });
  });

  it("writes one audit row with the target and no mail text", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("status-audit"));
    const ctx = contextFor("org-a", { actorRole: "member" });
    expect(await env.PROVISIONING.getInboxStatus(ctx, { schemaVersion: 1, inboxId })).toMatchObject({ ok: true });
    const rows = (await env.CONTROL.prepare("SELECT method, target_type, target_id, outcome, details FROM control_audit WHERE request_id = ?")
      .bind(ctx.requestId).all()).results;
    expect(rows).toEqual([{ method: "getInboxStatus", target_type: "inbox", target_id: inboxId, outcome: "ok", details: null }]);
  });

  it("counts delivered mail currently in needs_human, following state changes", async () => {
    const { org, inbox, actor, messageId: first } = await actableInbox();
    const second = await deliver(inbox.address, "Second");
    const setState = async (messageId: string, state: string) =>
      expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state })).status).toBe(200);
    const needsHuman = async () => (await org.getInboxStatus(inbox.id) as { needsHuman: number }).needsHuman;

    expect(await needsHuman()).toBe(0);
    await setState(first, "needs_human");
    expect(await needsHuman()).toBe(1);
    await setState(second, "needs_human");
    expect(await needsHuman()).toBe(2);
    await setState(first, "processed");
    expect(await needsHuman()).toBe(1);
    await setState(second, "ignored");
    expect(await needsHuman()).toBe(0);
  });

  it("counts only its own inbox and never quarantined mail", async () => {
    const a = await actableInbox();
    const b = await actableInbox();
    expect((await setStateHttp({ token: a.actor.token, inboxId: a.inbox.id, messageId: a.messageId, state: "needs_human" })).status).toBe(200);

    const inboxId = await createAllowlistedInbox(orgA, "status-needs-human-quarantine");
    const to = "status-needs-human-quarantine@example.test";
    await acceptAndConsume(to, mime(to, "Unauthenticated", "attacker body"));
    // No act reaches quarantined mail; pin the row's state directly so the count must exclude it.
    await runInDurableObject(env.INBOX.getByName(inboxId), (_, state) => {
      state.storage.sql.exec("UPDATE messages SET agent_state = 'needs_human' WHERE state = 'quarantined'");
    });

    expect(await a.org.getInboxStatus(a.inbox.id)).toMatchObject({ ok: true, needsHuman: 1 });
    expect(await b.org.getInboxStatus(b.inbox.id)).toMatchObject({ ok: true, needsHuman: 0 });
    expect(await orgA.getInboxStatus(inboxId)).toMatchObject({ ok: true, quarantine: { messages: 1 }, needsHuman: 0 });
  });

  it("exposes only counts once mail needs a human", async () => {
    const { org, inbox, actor, messageId } = await actableInbox();
    expect((await setStateHttp({ token: actor.token, inboxId: inbox.id, messageId, state: "needs_human" })).status).toBe(200);
    const status = await org.getInboxStatus(inbox.id);
    expect(Object.keys(status).sort()).toEqual([
      "delivered", "lastDeliveredAt", "needsHuman", "ok", "overQuota", "quarantine", "retentionDays", "storageQuotaBytes",
    ]);
    const json = JSON.stringify(status);
    for (const text of [messageId, "Hello", "Body", "sender", "outside.test", actor.principalId, "needs_human"]) {
      expect(json, text).not.toContain(text);
    }
  });
});
