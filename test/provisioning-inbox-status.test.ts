import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { ProvisioningEntrypoint } from "../src/provisioning.ts";
import { acceptAndConsume, authenticatedMime, createAllowlistedInbox, inboxIdOf, mime, withBudget, withQuota } from "./mail-test-helpers.ts";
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
  it("is empty for a new inbox, with the quarantine budget", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("status-new"));
    const { quarantineBudget } = env.INGESTION_LIMITS;
    expect(await orgA.as({ actorRole: "viewer", impersonating: true }).getInboxStatus(inboxId)).toEqual({
      ok: true,
      delivered: { messages: 0, bytes: 0 },
      quarantine: { messages: 0, bytes: 0, budget: { messages: quarantineBudget.messages, bytes: quarantineBudget.bytes } },
      overQuota: false,
      lastDeliveredAt: null,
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
    // Deletion lands with a later ticket; set the control-plane status it writes.
    await env.CONTROL.prepare("UPDATE inboxes SET status = 'deleted' WHERE id = ?").bind(inboxId).run();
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
});
