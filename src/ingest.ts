/**
 * Ingestion (ADR 0005): `email()` gates and hands off to R2 + Queue; the
 * consumer (batch size 1) stores the message in its inbox's Durable Object.
 */
import { Effect } from "effect";
import { normaliseRecipient } from "./address.ts";
import { ControlLayer, isInboxActive, lookupAddress, recordDeadLetter } from "./control.ts";
import type { Env, IngestMessage } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { duplicateKey, header, splitMessage } from "./mime.ts";

/** One generic reason for every refusal, so senders cannot probe addresses (ADR 0007). */
const REJECT_REASON = "Address not accepted";

const log = (event: string, fields: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...fields }));

export const handleEmail = async (message: ForwardableEmailMessage, env: Env): Promise<void> => {
  const started = Date.now();
  const recipient = normaliseRecipient(message.to, env.MAIL_DOMAIN);
  const address = recipient
    ? await Effect.runPromise(lookupAddress(recipient.localPart).pipe(Effect.provide(ControlLayer(env.CONTROL))))
    : undefined;
  if (!recipient || !address || address.status !== "active") {
    log("email.rejected", { to: message.to, known: Boolean(address) });
    message.setReject(REJECT_REASON);
    return;
  }

  const receivedAt = Date.now();
  const id = crypto.randomUUID();
  const r2Key = `${address.inbox_id}/raw/${id}.eml`;
  // Any failure below throws, so Email Routing answers with a temporary error
  // and the sender retries (spike 0001). Never `waitUntil` here.
  // Buffered: R2 needs a known length, and spike 0001 read 22.7 MiB in 180 ms.
  // Streaming through FixedLengthStream is a step-3 memory question.
  const raw = await new Response(message.raw).arrayBuffer();
  await env.MAIL.put(r2Key, raw, {
    httpMetadata: { contentType: "message/rfc822" },
    customMetadata: { envelopeFrom: message.from, envelopeTo: message.to },
  });
  const pointer: IngestMessage = {
    inboxId: address.inbox_id,
    localPart: recipient.localPart,
    r2Key,
    envelopeFrom: message.from,
    envelopeTo: message.to,
    rawSize: message.rawSize,
    receivedAt,
  };
  await env.INGEST.send(pointer, { contentType: "json" });
  log("email.accepted", { to: message.to, inboxId: address.inbox_id, r2Key, rawSize: message.rawSize, ms: Date.now() - started });
};

/** Local parts starting with `fail-consumer` make the consumer throw (spike 0002 DLQ test). */
const FAIL_PREFIX = "fail-consumer";

const consumeOne = async (body: IngestMessage, attempts: number, env: Env): Promise<void> => {
  const active = await Effect.runPromise(isInboxActive(body.inboxId).pipe(Effect.provide(ControlLayer(env.CONTROL))));
  if (!active) {
    // In-flight mail must not repopulate a deleted inbox (ADR 0005).
    log("consume.inbox-inactive", { inboxId: body.inboxId, r2Key: body.r2Key });
    return;
  }
  if (body.localPart.startsWith(FAIL_PREFIX)) {
    throw new Error(`deliberate consumer failure (attempt ${attempts})`);
  }
  const object = await env.MAIL.get(body.r2Key);
  if (!object) throw new Error(`raw message missing in R2: ${body.r2Key}`);
  const raw = new Uint8Array(await object.arrayBuffer());
  const parsed = splitMessage(raw);
  const dupKey = await duplicateKey(body.envelopeFrom, parsed);
  const id = body.r2Key.slice(body.r2Key.lastIndexOf("/") + 1, -".eml".length);
  const result = await inboxStub(env, body.inboxId).ingest({
    id,
    r2Key: body.r2Key,
    envelopeFrom: body.envelopeFrom,
    envelopeTo: body.envelopeTo,
    fromHeader: header(parsed, "From"),
    subject: header(parsed, "Subject"),
    messageId: header(parsed, "Message-ID"),
    rawSize: body.rawSize,
    receivedAt: body.receivedAt,
    dupKey,
    bodyText: new TextDecoder().decode(parsed.body.subarray(0, 64 * 1024)),
  });
  log("consume.stored", { inboxId: body.inboxId, id, ...result, lagMs: Date.now() - body.receivedAt });
};

export const handleQueue = async (batch: MessageBatch<IngestMessage>, env: Env): Promise<void> => {
  if (batch.queue === env.DEAD_LETTER_QUEUE) {
    for (const msg of batch.messages) {
      await Effect.runPromise(
        recordDeadLetter(batch.queue, msg.body, msg.attempts).pipe(Effect.provide(ControlLayer(env.CONTROL))),
      );
      log("dlq.recorded", { body: msg.body, attempts: msg.attempts });
      msg.ack();
    }
    return;
  }
  // Batch size is 1 (ADR 0005); loop anyway so a misconfiguration stays correct.
  for (const msg of batch.messages) {
    try {
      await consumeOne(msg.body, msg.attempts, env);
      msg.ack();
    } catch (error) {
      log("consume.failed", { r2Key: msg.body.r2Key, attempts: msg.attempts, error: String(error) });
      msg.retry({ delaySeconds: 5 });
    }
  }
};
