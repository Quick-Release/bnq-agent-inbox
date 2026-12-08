/**
 * What the live deletion check's caller Worker reads (#70): counts under an
 * inbox's R2 prefix, its dead letters and reconciliation rows in D1, and how
 * its Durable Object answers. Run here against the real bindings, before and
 * after a real purge by the deletion Workflow.
 */
import { env, introspectWorkflowInstance } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { collectEvidence, seedLeftovers } from "../scripts/deletion-check-evidence.ts";
import { inboxStub } from "../src/inbox-do.ts";
import { authenticatedMime, createAllowlistedInbox, deliver } from "./mail-test-helpers.ts";
import { organization } from "./provisioning-test-helpers.ts";

const bindings = { mail: env.MAIL, control: env.CONTROL, inbox: (inboxId: string) => inboxStub(env, inboxId) };

describe("collectEvidence", () => {
  it("sees a live inbox's mail, seeded leftovers and a serving Durable Object, and none of it after the purge", async () => {
    const org = organization(`org-${crypto.randomUUID()}`);
    const localPart = `evidence-${crypto.randomUUID().slice(0, 8)}`;
    const to = `${localPart}@example.test`;
    const inboxId = await createAllowlistedInbox(org, localPart);
    const neighbour = await createAllowlistedInbox(org, `neighbour-${crypto.randomUUID().slice(0, 8)}`);
    expect(await deliver(to, authenticatedMime(to, "One", "hi"))).toEqual({ rejected: [], retried: false });
    await seedLeftovers(env.CONTROL, inboxId, Date.now());
    await seedLeftovers(env.CONTROL, neighbour, Date.now());

    const before = await collectEvidence(bindings, inboxId);
    expect(before.r2Objects).toBeGreaterThanOrEqual(1);
    expect(before).toMatchObject({ deadLetters: 1, reconciliationRows: 1, durableObject: { kind: "serving", deliveredMessages: 1 } });

    await using deletion = await introspectWorkflowInstance(env.INBOX_DELETION, inboxId);
    await deletion.modify(async (m) => {
      await m.disableSleeps();
    });
    expect(await org.deleteInbox(inboxId)).toMatchObject({ ok: true });
    await deletion.waitForStatus("complete");

    expect(await collectEvidence(bindings, inboxId)).toEqual({
      r2Objects: 0,
      deadLetters: 0,
      reconciliationRows: 0,
      durableObject: { kind: "refused", code: "inbox_not_provisioned" },
    });
    // The neighbour's seeded rows are untouched: the counts are per inbox.
    expect(await collectEvidence(bindings, neighbour)).toMatchObject({ deadLetters: 1, reconciliationRows: 1 });
  });

  it("reports a Durable Object that was never provisioned as refused, without creating it", async () => {
    const inboxId = crypto.randomUUID();
    expect((await collectEvidence(bindings, inboxId)).durableObject).toEqual({ kind: "refused", code: "inbox_not_provisioned" });
    expect((await collectEvidence(bindings, inboxId)).durableObject).toEqual({ kind: "refused", code: "inbox_not_provisioned" });
  });
});
