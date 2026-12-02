/**
 * R2 layout for mail (feature 04, spec #5): one prefix per message, one per
 * inbox, so a message or an inbox is deleted with one prefix.
 */

/** `<inboxId>/<messageId>/`: everything stored for one message. */
export const messagePrefix = (inboxId: string, messageId: string): string => `${inboxId}/${messageId}/`;

/** `<inboxId>/<messageId>/raw.eml`: the raw MIME as accepted by `email()`. */
export const rawKey = (inboxId: string, messageId: string): string => `${messagePrefix(inboxId, messageId)}raw.eml`;

/** The message prefix from a validated raw object key. */
export const prefixFromRawKey = (key: string): string => key.slice(0, -"raw.eml".length);

/** `<inboxId>/<messageId>/att/<n>`: one decoded attachment, numbered from zero. */
export const attachmentKey = (inboxId: string, messageId: string, index: number): string =>
  `${messagePrefix(inboxId, messageId)}att/${index}`;

/** The inbox and message named by a raw key, or undefined for other objects. */
export const parseRawKey = (key: string): { inboxId: string; id: string } | undefined => {
  const [inboxId, id, filename, ...rest] = key.split("/");
  return inboxId && id && filename === "raw.eml" && rest.length === 0 ? { inboxId, id } : undefined;
};

export const messageIdFromRawKey = (key: string): string | undefined => parseRawKey(key)?.id;
