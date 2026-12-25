/**
 * What people see of attended mail, and the mail they send (ADR 0019). Pure.
 * Every value from the message is attacker-controlled: cleaned for display,
 * plain text only, never HTML.
 */
import { addressParser, decodeWords } from "postal-mime";
import type { AttendedMessageV1, AttendedMessageSummaryV1 } from "./contract/provisioning.ts";
import { cleanBodyText, cleanDisplayText, cleanFilename } from "./display.ts";
import type { AnswerRow, AttendedAttachmentRow, AttendedRow } from "./inbox-attended.ts";
import { singleMailbox } from "./sender-policy.ts";
import { utf8Prefix } from "./text.ts";

const SHOWN_TEXT_BYTES = 200 * 1024;
const QUOTED_TEXT_BYTES = 20 * 1024;

const unfold = (raw: string): string => raw.replace(/\r?\n(?=[ \t])/g, "");

/** A header value decoded, cleaned and on one line. */
const oneLine = (raw: string | null, max: number): string =>
  [...cleanDisplayText(decodeWords(unfold(raw ?? ""))).value.trim()].slice(0, max).join("");

/**
 * Where an answer goes: the message's one `Reply-To` mailbox, else its
 * author. Never the inbox's own domain, which would loop. Undefined: it
 * cannot be answered.
 */
export const answerRecipient = (replyToHeader: string | null, author: string | null, inboxAddress: string): string | undefined => {
  const replyTo = replyToHeader === null ? undefined : singleMailbox(replyToHeader);
  const recipient = replyTo ? `${replyTo.local}@${replyTo.domain}` : author ?? undefined;
  return recipient?.endsWith(inboxAddress.slice(inboxAddress.lastIndexOf("@")).toLowerCase()) ? undefined : recipient;
};

/** One calendar month after arrival (GDPR Art. 12(3)); the last day of a shorter month. */
export const answerDeadline = (receivedAt: number): number => {
  const due = new Date(receivedAt);
  const day = due.getUTCDate();
  due.setUTCMonth(due.getUTCMonth() + 1);
  if (due.getUTCDate() !== day) due.setUTCDate(0);
  return due.getTime();
};

const MESSAGE_ID = /<[^<>\s]{1,990}>/g;
/** Email Sending takes at most 2,048 bytes per header value. */
const MAX_REFERENCES_LENGTH = 2000;

/** `In-Reply-To` and `References` that put an answer in the original's conversation; none without a usable Message-ID. */
export const conversationHeaders = (row: Pick<AttendedRow, "message_id" | "references_header">): Record<string, string> => {
  const id = row.message_id?.match(MESSAGE_ID)?.[0];
  if (id === undefined) return {};
  const references = [...(row.references_header?.match(MESSAGE_ID) ?? []).slice(-10), id];
  while (references.join(" ").length > MAX_REFERENCES_LENGTH) references.shift();
  return { "In-Reply-To": id, References: references.join(" ") || id };
};

/** The subject as people see it, decoded: the assistant must read the same words (ADR 0020). */
export const shownSubject = (raw: string | null): string => oneLine(raw, 300);

export const summaryView = (row: Omit<AttendedRow, "body_text" | "draft">, hasDraft: boolean): AttendedMessageSummaryV1 => {
  const author = row.from_header === null ? undefined : singleMailbox(row.from_header);
  const name = row.from_header === null ? "" : oneLine(addressParser(unfold(row.from_header))[0]?.name ?? null, 200);
  return {
    messageId: row.id,
    receivedAt: row.received_at,
    answerBy: answerDeadline(row.received_at),
    fromAddress: author ? `${author.local}@${author.domain}` : null,
    fromName: name === "" ? null : name,
    // `not_allowlisted` mail authenticated its sender; every other quarantine reason means it did not.
    senderVerified: row.quarantine_reason === null || row.quarantine_reason === "not_allowlisted",
    subject: shownSubject(row.subject),
    attachments: row.attachments,
    hasDraft,
    handled: row.handled_at === null || row.handled_as === null || row.handled_by === null
      ? null
      : { as: row.handled_as, at: row.handled_at, byUserId: row.handled_by },
  };
};

export const messageView = (
  { row, attachments, answers }: {
    readonly row: AttendedRow; readonly attachments: ReadonlyArray<AttendedAttachmentRow>; readonly answers: ReadonlyArray<AnswerRow>;
  },
): AttendedMessageV1 => {
  const shown = utf8Prefix(row.body_text ?? "", SHOWN_TEXT_BYTES);
  return {
    ...summaryView(row, row.draft !== null),
    to: oneLine(row.to_header, 500),
    text: cleanBodyText(shown).value,
    textFromHtml: row.text_source === "html_derived",
    textTruncated: row.text_truncated === 1 || shown !== (row.body_text ?? ""),
    contentDropped: row.body_dropped === 1,
    originalSize: row.body_dropped === 1 ? null : row.raw_size,
    files: attachments.map(({ attachment_index, filename, declared_type, size, risky }) => ({
      index: attachment_index,
      filename: cleanFilename(filename ?? "").value,
      declaredType: oneLine(declared_type, 200),
      size,
      risky: risky === 1,
    })),
    answerTo: row.answer_to,
    answers: answers.map(({ text, recipient, user_id, started_at, sent_at }) => ({
      text, to: recipient, byUserId: user_id, at: sent_at ?? started_at, confirmed: sent_at !== null,
    })),
    draft: row.draft,
    proofRecordedAt: row.proof_recorded_at,
  };
};

const date = (at: number): string =>
  new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "long", timeStyle: "short" }).format(at);

/** The mail that carries a person's answer: their words, then the original quoted. Plain text. */
export const answerMail = (answer: string, row: AttendedRow): { readonly subject: string; readonly text: string } => {
  const subject = oneLine(row.subject, 200) || "A sua mensagem";
  const original = cleanBodyText(utf8Prefix(row.body_text ?? "", QUOTED_TEXT_BYTES)).value.trim();
  const quote = original.split("\n").map((line) => `> ${line}`).join("\n");
  return {
    subject: /^(re|res)\s*:/i.test(subject) ? subject : `Re: ${subject}`,
    text: original === "" ? answer : `${answer}\n\nEm ${date(row.received_at)}, escreveu:\n${quote}\n`,
  };
};

/** Tells a person that mail waits. Never a sender, a subject or any text of a message. */
export const alertMail = (waiting: number, inboxAddress: string, screenUrl: string): { readonly subject: string; readonly text: string } => {
  const subject = waiting === 1 ? "1 mensagem à espera" : `${waiting} mensagens à espera`;
  return { subject, text: `${subject} em ${inboxAddress}.\n\nPara ler e responder: ${screenUrl}\n` };
};
