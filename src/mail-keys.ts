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

/** The message id named by a raw key, or undefined if the key is not one. */
export const messageIdFromRawKey = (key: string): string | undefined => {
  const parts = key.split("/");
  return parts.length === 3 && parts[0] && parts[1] && parts[2] === "raw.eml" ? parts[1] : undefined;
};
