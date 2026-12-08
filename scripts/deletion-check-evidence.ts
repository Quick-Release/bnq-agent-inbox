/**
 * What the live deletion check (#70) reads about one inbox, from inside the
 * throwaway caller Worker (`scripts/deletion-check-caller.ts`), which binds
 * the stage's R2 bucket, control D1 and `InboxDO` namespace. Counts and
 * refusal codes only: nothing it returns is mail content or an address.
 *
 * The queries are written here independently of the purge's own
 * (`markInboxPurged` in `src/control.ts`), so the check does not pass by
 * reusing the code it checks.
 */
import type { InboxUsageStatus } from "../src/inbox-do.ts";
import { inboxPrefix } from "../src/mail-keys.ts";

export interface EvidenceBindings {
  readonly mail: R2Bucket;
  readonly control: D1Database;
  /** The inbox's Durable Object stub (EU jurisdiction on the platform). */
  readonly inbox: (inboxId: string) => { status(): Promise<InboxUsageStatus> };
}

/** How the inbox's Durable Object answered a read: it served, it refused with a code, or the call failed otherwise. */
export type DurableObjectAnswer =
  | { readonly kind: "serving"; readonly deliveredMessages: number }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "failed"; readonly error: string };

export interface Evidence {
  /** Objects under `<inboxId>/` in the mail bucket. */
  readonly r2Objects: number;
  /** `dead_letters` rows whose queued pointer names the inbox. */
  readonly deadLetters: number;
  /** `reconciliation_attempts` rows for keys under the inbox's prefix. */
  readonly reconciliationRows: number;
  readonly durableObject: DurableObjectAnswer;
}

/** Stops counting R2 objects here: a test inbox holds a handful. */
const R2_COUNT_CAP = 10_000;

const countObjects = async (mail: R2Bucket, prefix: string): Promise<number> => {
  let count = 0;
  let cursor: string | undefined;
  do {
    const page = await mail.list({ prefix, ...(cursor === undefined ? {} : { cursor }) });
    count += page.objects.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined && count < R2_COUNT_CAP);
  return count;
};

const askDurableObject = async (bindings: EvidenceBindings, inboxId: string): Promise<DurableObjectAnswer> => {
  try {
    const status = await bindings.inbox(inboxId).status();
    return { kind: "serving", deliveredMessages: status.delivered.messages };
  } catch (error) {
    const code = typeof error === "object" && error !== null ? (error as { readonly code?: unknown }).code : undefined;
    if (typeof code === "string") return { kind: "refused", code };
    return { kind: "failed", error: error instanceof Error ? error.name : "unknown" };
  }
};

export const collectEvidence = async (bindings: EvidenceBindings, inboxId: string): Promise<Evidence> => {
  const prefix = inboxPrefix(inboxId);
  const [r2Objects, deadLetters, reconciliation, durableObject] = await Promise.all([
    countObjects(bindings.mail, prefix),
    bindings.control.prepare("SELECT count(*) AS n FROM dead_letters WHERE json_extract(body, '$.inboxId') = ?")
      .bind(inboxId).first<{ n: number }>(),
    // substr, not a range: a different way of saying "under the prefix" from the purge's.
    bindings.control.prepare("SELECT count(*) AS n FROM reconciliation_attempts WHERE substr(r2_key, 1, ?) = ?")
      .bind(prefix.length, prefix).first<{ n: number }>(),
    askDurableObject(bindings, inboxId),
  ]);
  return { r2Objects, deadLetters: deadLetters?.n ?? 0, reconciliationRows: reconciliation?.n ?? 0, durableObject };
};

/**
 * Writes one dead letter and one reconciliation row for the inbox, as the
 * dead-letter consumer and the reconciliation sweep would, so the purge has
 * both to remove. Neither names a real address or a real object: the dead
 * letter's pointer has empty envelope fields, and its key has no object, so
 * the sweep (which starts from R2 objects) never acts on it.
 */
export const seedLeftovers = async (control: D1Database, inboxId: string, now: number): Promise<void> => {
  const r2Key = `${inboxPrefix(inboxId)}deletion-check/raw.eml`;
  const pointer = { inboxId, localPart: "", r2Key, envelopeFrom: "", envelopeTo: "", rawSize: 0, receivedAt: now };
  await control.batch([
    control.prepare("INSERT INTO dead_letters (queue, body, attempts, received_at) VALUES (?, ?, ?, ?)")
      .bind("deletion-check-seed", JSON.stringify(pointer), 0, now),
    control.prepare("INSERT INTO reconciliation_attempts (r2_key, attempts, last_attempt_at) VALUES (?, 1, ?)").bind(r2Key, now),
  ]);
};
