import { isValidLocalPart, recipientIdentity } from "./address.ts";
import type { IngestMessage } from "./env.ts";

type RawMailEnvelope = Pick<IngestMessage, "envelopeFrom" | "envelopeTo" | "receivedAt">;
type RawMailMetadata = Record<keyof RawMailEnvelope, string>;

export const encodeRawMailMetadata = ({ envelopeFrom, envelopeTo, receivedAt }: RawMailEnvelope): RawMailMetadata =>
  ({ envelopeFrom, envelopeTo, receivedAt: String(receivedAt) });

const isEnvelopeSender = (from: string): boolean => {
  if (from === "" || from === "<>") return true;
  const mailbox = from.startsWith("<") && from.endsWith(">") ? from.slice(1, -1) : from;
  return /^(?:"[^\r\n]*"|[^\s@"<>]+)@[^\s@"<>]+$/.test(mailbox);
};

/** Any mail domain: the key names the inbox, so a custom domain (ADR 0013) needs no lookup here. */
export const decodeRawMailMetadata = (
  metadata: Partial<RawMailMetadata> | undefined, mailDomain: string,
): (RawMailEnvelope & { localPart: string }) | undefined => {
  const { envelopeFrom, envelopeTo, receivedAt } = metadata ?? {};
  if (envelopeFrom === undefined || !isEnvelopeSender(envelopeFrom)) return undefined;
  if (envelopeTo === undefined || !/^[^\s@<>]+@[^\s@<>]+$/.test(envelopeTo)) return undefined;
  const recipient = recipientIdentity(envelopeTo, mailDomain);
  if (!recipient || !isValidLocalPart(recipient.localPart)) return undefined;
  if (receivedAt === undefined || !/^[1-9]\d*$/.test(receivedAt)) return undefined;
  const time = Number(receivedAt);
  if (!Number.isSafeInteger(time)) return undefined;
  return { envelopeFrom, envelopeTo, receivedAt: time, localPart: recipient.localPart };
};

/** Deletes all of a message's or inbox's objects, including across R2 list pages. */
export const deletePrefix = async (bucket: R2Bucket, prefix: string): Promise<void> => {
  let options: R2ListOptions = { prefix };
  for (;;) {
    const page = await bucket.list(options);
    if (page.objects.length > 0) await bucket.delete(page.objects.map(({ key }) => key));
    if (!page.truncated) return;
    options = { prefix, cursor: page.cursor };
  }
};
