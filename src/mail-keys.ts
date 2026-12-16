/**
 * R2 layout for mail (feature 04, spec #5): one prefix per message, one per
 * inbox, so a message or an inbox is deleted with one prefix.
 */
import { v7 as uuidv7 } from "uuid";

export const inboxPrefix = (inboxId: string): string => `${inboxId}/`;

/** `<inboxId>/<messageId>/`: everything stored for one message. */
export const messagePrefix = (inboxId: string, messageId: string): string => `${inboxPrefix(inboxId)}${messageId}/`;

/** The smallest UUIDv7 at this millisecond, for lexicographic range bounds. */
export const firstMessageIdAt = (time: number): string =>
  uuidv7({ msecs: time, seq: 0, random: new Uint8Array(16) });

/** The message id in an R2 delimited prefix under this inbox. */
export const messageIdFromPrefix = (inboxId: string, prefix: string): string | undefined => {
  const inbox = inboxPrefix(inboxId);
  if (!prefix.startsWith(inbox)) return undefined;
  // Workerd returns delimited prefixes with the delimiter; accept them without
  // it too, in case production R2 differs (verify on the first deploy).
  const id = prefix.slice(inbox.length).replace(/\/$/, "");
  return /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(id) ? id : undefined;
};

/** `<inboxId>/<messageId>/raw.eml`: the raw MIME as accepted by `email()`. */
export const rawKey = (inboxId: string, messageId: string): string => `${messagePrefix(inboxId, messageId)}raw.eml`;

/** `<inboxId>/<messageId>/item.json`: a feed item as parsed (ADR 0014). */
export const feedItemObjectKey = (inboxId: string, messageId: string): string => `${messagePrefix(inboxId, messageId)}item.json`;

/** The message prefix from a message's stored object key: its raw mail (`raw.eml`) or its feed item (`item.json`). */
export const prefixFromObjectKey = (key: string): string => key.slice(0, key.lastIndexOf("/") + 1);

/** `<inboxId>/<messageId>/att/<n>`: one decoded attachment, numbered from zero. */
export const attachmentKey = (inboxId: string, messageId: string, index: number): string =>
  `${messagePrefix(inboxId, messageId)}att/${index}`;

/** The inbox and message named by a raw key, or undefined for other objects. */
export const parseRawKey = (key: string): { inboxId: string; id: string } | undefined => {
  const [inboxId, id, filename, ...rest] = key.split("/");
  return inboxId && id && filename === "raw.eml" && rest.length === 0 ? { inboxId, id } : undefined;
};

export const messageIdFromRawKey = (key: string): string | undefined => parseRawKey(key)?.id;
