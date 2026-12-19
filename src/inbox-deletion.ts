/**
 * The deletion Workflow (ADR 0005): purges a deleted inbox's mail, Durable
 * Object and reconciliation records after `deleteInbox` has refused its mail,
 * removed its grants and tombstoned its address. One instance per inbox, its
 * id the inbox id, so a repeated delete cannot start a second run. Every step
 * is idempotent: a retried or restarted run finds less to do, never more.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { Effect } from "effect";
import { ControlLayer, inboxOrganization, markInboxPurged, type AuditRow } from "./control.ts";
import type { Env } from "./env.ts";
import { recordAgentDeletionErasures } from "./erasure-ledger.ts";
import { inboxStub } from "./inbox-do.ts";
import { log } from "./log.ts";
import { inboxPrefix } from "./mail-keys.ts";

export interface InboxDeletionParams {
  readonly inboxId: string;
}

export interface InboxDeletionOutput {
  readonly objectsDeleted: number;
  readonly lateObjectsDeleted: number;
}

/** Past any queue consumer that read the inbox as live just before the delete. */
const IN_FLIGHT_GRACE = "20 minutes";
/** Before the second sweep, for writes that raced the first one. */
const LATE_SWEEP_DELAY = "1 day";

/**
 * Deletes one page of objects under the prefix, listing it afresh: the pages
 * before were deleted. Follows `truncated` past pages that come back empty.
 */
const deleteOnePage = async (mail: R2Bucket, prefix: string): Promise<{ deleted: number; more: boolean }> => {
  let options: R2ListOptions = { prefix };
  for (;;) {
    const page = await mail.list(options);
    if (page.objects.length > 0) {
      await mail.delete(page.objects.map(({ key }) => key));
      return { deleted: page.objects.length, more: page.truncated };
    }
    if (!page.truncated) return { deleted: 0, more: false };
    options = { prefix, cursor: page.cursor };
  }
};

export class InboxDeletionWorkflow extends WorkflowEntrypoint<Env, InboxDeletionParams> {
  override async run(event: Readonly<WorkflowEvent<InboxDeletionParams>>, step: WorkflowStep): Promise<InboxDeletionOutput> {
    const { inboxId } = event.payload;
    const prefix = inboxPrefix(inboxId);

    // From here the Durable Object refuses ingestion, so a consumer that read
    // the inbox as live retries, sees it deleted and removes its own objects.
    await step.do("mark durable object deleting", async () => {
      await inboxStub(this.env, inboxId).markDeleting();
    });
    await step.sleep("wait for in-flight mail", IN_FLIGHT_GRACE);

    const objectsDeleted = await this.#deletePrefix(step, "delete mail page", prefix);

    // Agent deletions erased by a scheduled run whose ledger write failed
    // wait in the object for the next run, which leaves deleted inboxes out:
    // record them before the purge takes them. A retried step may write them
    // twice, as a retried scheduled run may (ADR 0018).
    await step.do("record agent deletions", async () => {
      const unrecorded = await inboxStub(this.env, inboxId).unrecordedAgentDeletions();
      if (unrecorded.length === 0) return;
      const control = ControlLayer(this.env.CONTROL);
      const inbox = await Effect.runPromise(inboxOrganization(inboxId).pipe(Effect.provide(control)));
      if (!inbox) return;
      await Effect.runPromise(recordAgentDeletionErasures(Date.now(), inbox.organization_id, inboxId, unrecorded).pipe(Effect.provide(control)));
    });

    await step.do("purge durable object", () => purgeInboxObject(this.env, inboxId));

    await step.do("delete control records", async () => {
      const control = ControlLayer(this.env.CONTROL);
      const inbox = await Effect.runPromise(inboxOrganization(inboxId).pipe(Effect.provide(control)));
      if (!inbox) return;
      const now = Date.now();
      await Effect.runPromise(markInboxPurged(inboxId, inbox.organization_id, prefix, now, purgeAudit(inbox.organization_id, inboxId, now, { objectsDeleted }))
        .pipe(Effect.provide(control)));
    });

    await step.sleep("wait before the late sweep", LATE_SWEEP_DELAY);
    const lateObjectsDeleted = await this.#deletePrefix(step, "sweep mail page", prefix);
    if (lateObjectsDeleted > 0) log("info", "inbox.deletion-late-objects", { inboxId, objects: lateObjectsDeleted });
    return { objectsDeleted, lateObjectsDeleted };
  }

  /** One step per page, so a long prefix never runs into one step's limits. */
  async #deletePrefix(step: WorkflowStep, name: string, prefix: string): Promise<number> {
    let total = 0;
    for (;;) {
      const { deleted, more } = await step.do(name, () => deleteOnePage(this.env.MAIL, prefix));
      total += deleted;
      if (!more) return total;
    }
  }
}

/**
 * Marks the inbox's Durable Object deleting and purges it; resolves once its
 * storage is gone, and throws, to retry, otherwise. Marked here too, not only
 * in the Workflow's first step: a create retry that raced an abandoned
 * inbox's deletion may have initialised the object since (ADR 0005).
 */
export const purgeInboxObject = async (env: Env, inboxId: string): Promise<void> => {
  const inbox = inboxStub(env, inboxId);
  await inbox.markDeleting();
  await inbox.purge();
};

/**
 * Starts the inbox's deletion Workflow; an instance that already exists
 * counts as started, and one that errored or was terminated is restarted.
 */
export const startInboxDeletion = async (env: Env, inboxId: string): Promise<"started" | "existing" | "restarted"> => {
  try {
    await env.INBOX_DELETION.create({ id: inboxId, params: { inboxId } });
    return "started";
  } catch (error) {
    const instance = await env.INBOX_DELETION.get(inboxId).catch(() => {
      throw error;
    });
    const { status } = await instance.status();
    if (status !== "errored" && status !== "terminated") return "existing";
    await instance.restart();
    return "restarted";
  }
};

/** The control audit row for a finished purge (story 51). */
const purgeAudit = (organizationId: string, inboxId: string, at: number, details: Record<string, number>): AuditRow => ({
  at,
  organizationId,
  actorUserId: null,
  actorRole: null,
  impersonating: null,
  caller: "inbox-deletion",
  requestId: null,
  traceId: null,
  correlationId: null,
  method: "purgeInbox",
  targetType: "inbox",
  targetId: inboxId,
  outcome: "ok",
  details,
});
