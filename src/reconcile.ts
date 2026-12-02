import { Effect } from "effect";
import { normaliseRecipient } from "./address.ts";
import { advanceReconciliationCursor, ControlLayer, inboxOwner, reconciliationCursor } from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { parseRawKey } from "./mail-keys.ts";

const MIN_AGE_MS = 60 * 60 * 1000;
const PAGE_SIZE = 250;

export const reconcileRawMail = async (now: number, env: Env): Promise<void> => {
  const control = ControlLayer(env.CONTROL);
  const cursor = await Effect.runPromise(reconciliationCursor.pipe(Effect.provide(control)));
  // One R2 page per invocation bounds the scan. After the last page, the next
  // run starts at the beginning, revisiting keys that were too recent or added
  // behind the cursor. R2 may return short pages when metadata is included.
  const options: R2ListOptions = { limit: PAGE_SIZE, include: ["customMetadata"] };
  if (cursor !== null) options.cursor = cursor;
  const page = await env.MAIL.list(options);
  for (const object of page.objects) {
    const key = parseRawKey(object.key);
    const uploadedAt = object.uploaded.getTime();
    if (!key || uploadedAt >= now - MIN_AGE_MS) continue;

    const { inboxId, id } = key;
    const inbox = await Effect.runPromise(inboxOwner(inboxId).pipe(Effect.provide(control)));
    if (inbox?.status !== "active" || await inboxStub(env, inboxId).hasMessage(id)) continue;

    const { envelopeFrom, envelopeTo, receivedAt } = object.customMetadata ?? {};
    const recipient = envelopeTo === undefined ? undefined : normaliseRecipient(envelopeTo, env.MAIL_DOMAIN);
    if (envelopeFrom === undefined || envelopeTo === undefined || !recipient) {
      console.warn(JSON.stringify({ event: "reconcile.invalid-envelope", r2Key: object.key }));
      continue;
    }
    const receivedTime = Number(receivedAt);
    await env.INGEST.send({
      inboxId,
      localPart: recipient.localPart,
      r2Key: object.key,
      envelopeFrom,
      envelopeTo,
      rawSize: object.size,
      // Older raw objects only saved their envelope in custom metadata.
      receivedAt: Number.isSafeInteger(receivedTime) && receivedTime > 0 ? receivedTime : uploadedAt,
    }, { contentType: "json" });
  }
  const next = page.truncated ? page.cursor : null;
  if (next !== cursor) {
    await Effect.runPromise(advanceReconciliationCursor(cursor, next).pipe(Effect.provide(control)));
  }
};
