/**
 * Ingestion (ADR 0005): `email()` gates and hands off to R2 + Queue; the
 * consumer (batch size 1) stores the message in its inbox's Durable Object.
 */
import { Effect } from "effect";
import { v7 as uuidv7 } from "uuid";
import { recipientIdentity } from "./address.ts";
import { storeAttachments } from "./attachments.ts";
import { rawHeaderFields, readCloudflareAuthResults } from "./auth-results.ts";
import { attendedInboxes, ControlLayer, inboxOwner, lookupAddress, publishInboxQuota, readHoldMail, recordDeadLetter } from "./control.ts";
import type { Env, IngestMessage } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { log, loggedError } from "./log.ts";
import { messageIdFromRawKey, messagePrefix, rawKey } from "./mail-keys.ts";
import { deletePrefix, encodeRawMailMetadata } from "./mail-storage.ts";
import { duplicateKey, header, splitMessage } from "./mime.ts";
import { parseMessage } from "./parse.ts";
import { MAX_STORED_TEXT_BYTES, utf8Prefix } from "./text.ts";

/** One generic reason for address refusals, so senders cannot probe addresses (ADR 0007). */
const ADDRESS_REJECT_REASON = "Address not accepted";
/**
 * Per stored header value. Only unparsed mail can exceed it (postal-mime caps
 * the whole header block at 512 KiB); the full value stays in the raw MIME.
 */
const MAX_STORED_HEADER_BYTES = 512 * 1024;

const MESSAGE_HEADER_NAMES: ReadonlySet<string> = new Set([
  "from", "to", "cc", "reply-to", "subject", "date", "message-id", "in-reply-to",
  "references", "auto-submitted", "list-id", "content-type",
]);

/**
 * The inbox a held mail was for, for its log line only: a read that never
 * rejects, and none at all when the recipient is not ours or the read fails.
 */
const heldInboxId = async (message: ForwardableEmailMessage, env: Env): Promise<string | undefined> => {
  const recipient = recipientIdentity(message.to, env.MAIL_DOMAIN);
  if (!recipient) return undefined;
  try {
    const address = await Effect.runPromise(lookupAddress(recipient.localPart, recipient.domain).pipe(Effect.provide(ControlLayer(env.CONTROL))));
    return address?.inbox_id;
  } catch {
    return undefined;
  }
};

export const handleEmail = async (message: ForwardableEmailMessage, env: Env): Promise<void> => {
  const started = Date.now();
  // The hold switch (#134) comes first, before anything that could reject or
  // write. A held mail, or a failed read, throws: Email Routing answers
  // `421 4.3.0` and the sender retries; nothing is stored or bounced.
  if (await Effect.runPromise(readHoldMail.pipe(Effect.provide(ControlLayer(env.CONTROL))))) {
    const inboxId = await heldInboxId(message, env);
    log("warn", "email.held", inboxId ? { inboxId } : {});
    throw new Error("Mail is held");
  }
  if (message.rawSize > env.INGESTION_LIMITS.sizeCapBytes) {
    log("info", "email.rejected", { reason: "size_cap" });
    message.setReject("Message too large");
    return;
  }

  const recipient = recipientIdentity(message.to, env.MAIL_DOMAIN);
  const address = recipient
    ? await Effect.runPromise(lookupAddress(recipient.localPart, recipient.domain).pipe(Effect.provide(ControlLayer(env.CONTROL))))
    : undefined;
  if (!recipient || !address || address.status !== "active") {
    log("info", "email.rejected", address ? { inboxId: address.inbox_id, reason: "address_inactive" } : { reason: "unknown_address" });
    message.setReject(ADDRESS_REJECT_REASON);
    return;
  }

  const { success } = await env.INBOX_RATE_LIMIT.limit({ key: address.inbox_id });
  if (!success) {
    log("warn", "email.deferred", { inboxId: address.inbox_id, reason: "rate_limit" });
    // Email Routing answers a throw with `421 4.3.0`, so the sender retries.
    throw new Error("Inbox rate limit exceeded");
  }
  if (address.over_quota) {
    log("warn", "email.deferred", { inboxId: address.inbox_id, reason: "storage_quota" });
    throw new Error("Inbox storage quota exceeded");
  }

  const receivedAt = Date.now();
  const id = uuidv7();
  const r2Key = rawKey(address.inbox_id, id);
  const pointer: IngestMessage = {
    inboxId: address.inbox_id,
    localPart: recipient.localPart,
    r2Key,
    envelopeFrom: message.from,
    envelopeTo: message.to,
    rawSize: message.rawSize,
    receivedAt,
  };
  // Any failure below throws, so Email Routing answers `421 4.3.0` and the
  // sender retries (spikes 0001, 0003). Never `waitUntil` here.
  // Streamed, not buffered (spike 0003): R2 needs a known length, and
  // FixedLengthStream errors if `raw` yields more or fewer than `rawSize` bytes
  // (equal in every delivery measured). Avoids holding the whole message in
  // isolate memory, which concurrent invocations share.
  try {
    const fixed = new FixedLengthStream(message.rawSize);
    await Promise.all([
      env.MAIL.put(r2Key, fixed.readable, {
        httpMetadata: { contentType: "message/rfc822" },
        customMetadata: encodeRawMailMetadata(pointer),
      }),
      message.raw.pipeTo(fixed.writable),
    ]);
  } catch (error) {
    log("error", "email.deferred", { inboxId: address.inbox_id, reason: "r2_write", rawSize: message.rawSize, error: loggedError(error) });
    throw error;
  }
  try {
    await env.INGEST.send(pointer, { contentType: "json" });
  } catch (error) {
    log("error", "email.deferred", { inboxId: address.inbox_id, r2Key, reason: "queue_send", error: loggedError(error) });
    try {
      await env.MAIL.delete(r2Key);
    } catch (cleanupError) {
      log("error", "email.raw-cleanup-failed", { inboxId: address.inbox_id, r2Key, error: loggedError(cleanupError) });
    }
    throw error;
  }
  log("info", "email.accepted", { inboxId: address.inbox_id, r2Key, rawSize: message.rawSize, ms: Date.now() - started });
};

const consumeOne = async (body: IngestMessage, env: Env): Promise<void> => {
  const id = messageIdFromRawKey(body.r2Key);
  if (!id || body.r2Key !== rawKey(body.inboxId, id)) {
    throw new Error(`invalid raw message key for inbox ${body.inboxId}: ${body.r2Key}`);
  }
  const inbox = await Effect.runPromise(inboxOwner(body.inboxId).pipe(Effect.provide(ControlLayer(env.CONTROL))));
  if (!inbox || inbox.status === "deleted") {
    // In-flight mail must not repopulate a deleted inbox (ADR 0005).
    await deletePrefix(env.MAIL, messagePrefix(body.inboxId, id));
    log("info", "consume.inbox-deleted", { inboxId: body.inboxId, r2Key: body.r2Key });
    return;
  }
  if (inbox.status !== "active") {
    // A paused inbox keeps accepted mail: the raw object stays in R2 and the
    // reconciliation sweep stores it once the inbox is active again.
    log("info", "consume.inbox-inactive", { inboxId: body.inboxId, status: inbox.status, r2Key: body.r2Key });
    return;
  }
  const stub = inboxStub(env, body.inboxId);
  const [attended] = await Effect.runPromise(attendedInboxes(body.inboxId).pipe(Effect.provide(ControlLayer(env.CONTROL))));
  const result = await stub.replayQuarantineStub(id, env.INGESTION_LIMITS.storageQuota)
    ?? await parseAndIngest(body, env, id, stub, attended !== undefined);
  for (const prefix of result.cleanupPrefixes) await deletePrefix(env.MAIL, prefix);
  await publishInboxQuota(env.CONTROL, body.inboxId, inbox.quota_revision, result.quota);
  const { stored, duplicateOf, quota } = result;
  log("info", "consume.stored", { inboxId: body.inboxId, id, stored, duplicateOf, quota, lagMs: Date.now() - body.receivedAt });
};

const parseAndIngest = async (body: IngestMessage, env: Env, id: string, stub: ReturnType<typeof inboxStub>, attended: boolean) => {
  const object = await env.MAIL.get(body.r2Key);
  if (!object) throw new Error(`raw message missing in R2: ${body.r2Key}`);
  const started = Date.now();
  // One buffer for both: the header split and the key read views of it, and
  // postal-mime uses an ArrayBuffer as is (spike 0003).
  const rawBuffer = await object.arrayBuffer();
  const raw = splitMessage(new Uint8Array(rawBuffer));
  const dupKey = await duplicateKey(body.envelopeFrom, raw);
  const fromFields: string[] = [];
  const headers = new Map<string, string>();
  for (const { name, value } of rawHeaderFields(raw.headerText)) {
    if (name === "from") fromFields.push(value);
    if (MESSAGE_HEADER_NAMES.has(name) && !headers.has(name)) headers.set(name, value);
  }
  const headersTruncated: string[] = [];
  const rawHeader = (name: string) => {
    const value = headers.get(name);
    if (value === undefined) return null;
    const stored = utf8Prefix(value, MAX_STORED_HEADER_BYTES);
    if (stored !== value) headersTruncated.push(name);
    return stored;
  };
  const outcome = await parseMessage(rawBuffer);
  const text = outcome.ok ? outcome.text : undefined;
  const bodyText = text === undefined ? null : utf8Prefix(text, MAX_STORED_TEXT_BYTES);
  log("info", "consume.parsed", {
    inboxId: body.inboxId,
    rawSize: body.rawSize,
    unparsed: outcome.ok ? null : outcome.unparsed,
    attachments: outcome.ok ? outcome.email.attachments.length : null,
    ms: Date.now() - started,
  });
  const attachments = outcome.ok ? await storeAttachments(env.MAIL, body.inboxId, id, outcome.email.attachments) : [];
  return stub.ingest({
    id,
    r2Key: body.r2Key,
    envelopeFrom: body.envelopeFrom,
    envelopeTo: body.envelopeTo,
    headers: {
      from_header: rawHeader("from"),
      to_header: rawHeader("to"),
      cc_header: rawHeader("cc"),
      reply_to: rawHeader("reply-to"),
      subject: rawHeader("subject"),
      date_header: rawHeader("date"),
      message_id: rawHeader("message-id"),
      in_reply_to: rawHeader("in-reply-to"),
      references_header: rawHeader("references"),
      auto_submitted: rawHeader("auto-submitted"),
      list_id: rawHeader("list-id"),
      content_type: rawHeader("content-type"),
    },
    headersTruncated,
    fromFields,
    auth: readCloudflareAuthResults(raw.headerText),
    spamScore: header(raw, "X-CF-SpamH-Score"),
    rawSize: body.rawSize,
    receivedAt: body.receivedAt,
    dupKey,
    bodyText,
    textSource: outcome.ok ? outcome.textSource : "none",
    textTruncated: text !== undefined && bodyText !== text,
    unparsedCode: outcome.ok ? null : outcome.unparsed,
    attachments,
  }, env.INGESTION_LIMITS, attended);
};

export const handleQueue = async (batch: MessageBatch<IngestMessage>, env: Env): Promise<void> => {
  if (batch.queue === env.DEAD_LETTER_QUEUE) {
    for (const msg of batch.messages) {
      await Effect.runPromise(
        recordDeadLetter(batch.queue, msg.body, msg.attempts).pipe(Effect.provide(ControlLayer(env.CONTROL))),
      );
      log("error", "dlq.recorded", { inboxId: msg.body.inboxId, r2Key: msg.body.r2Key, attempts: msg.attempts });
      msg.ack();
    }
    return;
  }
  // Batch size is 1 (ADR 0005); loop anyway so a misconfiguration stays correct.
  for (const msg of batch.messages) {
    try {
      await consumeOne(msg.body, env);
      msg.ack();
    } catch (error) {
      log("error", "consume.failed", { inboxId: msg.body.inboxId, r2Key: msg.body.r2Key, attempts: msg.attempts, error: loggedError(error) });
      msg.retry({ delaySeconds: 5 });
    }
  }
};
