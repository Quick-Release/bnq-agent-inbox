/**
 * Attended mail (ADR 0019), inside an attended inbox's Durable Object: one
 * thread per message, from arrival until a person answered or closed it, and
 * the answers sent. A message that waits for a person is never deleted by
 * retention, quarantine expiry, eviction or an agent (`NOT_WAITING`); an
 * organization's erasure still removes it, thread and answers included.
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { answerRecipient } from "./attended-mail.ts";
import type { QuarantineReason } from "./sender-policy.ts";
import { DAY_MS, MINUTE_MS } from "./time.ts";

const WAITING = "t.handled_at IS NULL AND t.set_aside_at IS NULL";

/** Condition on `messages`: no person is still needed for it. */
export const NOT_WAITING = `NOT EXISTS (SELECT 1 FROM attended_threads t WHERE t.message_id = messages.id AND ${WAITING})`;

/** While mail waits, its people are told again this often. */
export const REMIND_EVERY_MS = 7 * DAY_MS;
/** A send still unfinished after this long was cut off: whether it went out is unknown. */
const SEND_TIMEOUT_MS = 2 * MINUTE_MS;

export const createAttendedTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE attended_threads (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    alerted_at INTEGER,
    -- An agent judged that no person is needed; listed apart, and retention may delete it.
    set_aside_at INTEGER,
    -- An agent's proposed answer. Only a person sends.
    draft TEXT,
    handled_at INTEGER,
    handled_as TEXT CHECK (handled_as IN ('answered', 'closed')),
    handled_by TEXT,
    proof_recorded_at INTEGER,
    CHECK ((handled_as IS NULL) = (handled_at IS NULL) AND (handled_by IS NULL) = (handled_at IS NULL))
  )`;
  yield* sql`CREATE INDEX attended_threads_waiting ON attended_threads(message_id) WHERE handled_at IS NULL AND set_aside_at IS NULL`;
  yield* sql`CREATE TABLE attended_answers (
    -- The caller's request id, so a retried call never sends twice.
    request_id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    recipient TEXT NOT NULL,
    text TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    sent_at INTEGER
  )`;
  yield* sql`CREATE INDEX attended_answers_message ON attended_answers(message_id, started_at)`;
});

export const openThread = Effect.fnUntraced(function* (messageId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO attended_threads (message_id) VALUES (${messageId})`;
});

export type AttendedView = "waiting" | "set_aside" | "handled";

/** One message with its thread, as stored: header values raw, for `attended-mail.ts` to clean. */
export interface AttendedRow {
  readonly id: string;
  readonly received_at: number;
  readonly r2_key: string;
  readonly from_header: string | null;
  readonly to_header: string | null;
  readonly reply_to: string | null;
  readonly author_mailbox: string | null;
  readonly subject: string | null;
  readonly message_id: string | null;
  readonly references_header: string | null;
  readonly quarantine_reason: QuarantineReason | null;
  readonly body_dropped: 0 | 1;
  readonly body_text: string | null;
  readonly text_source: "text/plain" | "html_derived" | "none";
  readonly text_truncated: 0 | 1;
  readonly raw_size: number;
  readonly attachments: number;
  readonly draft: string | null;
  readonly set_aside_at: number | null;
  readonly handled_at: number | null;
  readonly handled_as: "answered" | "closed" | null;
  readonly handled_by: string | null;
  readonly proof_recorded_at: number | null;
}

export interface AnswerRow {
  readonly text: string;
  readonly recipient: string;
  readonly user_id: string;
  readonly started_at: number;
  readonly sent_at: number | null;
}

export interface AttendedAttachmentRow {
  readonly attachment_index: number;
  readonly r2_key: string;
  readonly filename: string | null;
  readonly declared_type: string;
  readonly size: number;
  readonly risky: 0 | 1;
}

const COLUMNS = `m.id, m.received_at, m.r2_key, m.from_header, m.to_header, m.reply_to, m.author_mailbox, m.subject, m.message_id,
  m.references_header, m.quarantine_reason, m.body_dropped, m.text_source, m.text_truncated, m.raw_size,
  (SELECT count(*) FROM attachments a WHERE a.message_id = m.id) AS attachments,
  t.set_aside_at, t.handled_at, t.handled_as, t.handled_by, t.proof_recorded_at`;

const VIEWS: Record<AttendedView, string> = {
  waiting: WAITING,
  set_aside: "t.handled_at IS NULL AND t.set_aside_at IS NOT NULL",
  handled: "t.handled_at IS NOT NULL",
};

export interface AttendedCursor {
  readonly receivedAt: number;
  readonly messageId: string;
}

/** One page of a view, `limit + 1` rows to tell whether more follow: waiting mail oldest first, the rest newest first. */
export const listThreads = Effect.fnUntraced(function* (view: AttendedView, limit: number, cursor: AttendedCursor | undefined) {
  const sql = yield* SqlClient.SqlClient;
  const oldestFirst = view === "waiting";
  const after = cursor === undefined ? sql`1 = 1`
    : oldestFirst ? sql`(m.received_at, m.id) > (${cursor.receivedAt}, ${cursor.messageId})`
    : sql`(m.received_at, m.id) < (${cursor.receivedAt}, ${cursor.messageId})`;
  return yield* sql<Omit<AttendedRow, "body_text" | "draft"> & { has_draft: 0 | 1 }>`
    SELECT ${sql.literal(COLUMNS)}, t.draft IS NOT NULL AS has_draft FROM attended_threads t JOIN messages m ON m.id = t.message_id
    WHERE ${sql.literal(VIEWS[view])} AND ${after}
    ORDER BY ${sql.literal(oldestFirst ? "m.received_at, m.id" : "m.received_at DESC, m.id DESC")} LIMIT ${limit + 1}`;
});

export const countWaiting = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ waiting: number; oldest: number | null }>`SELECT count(*) AS waiting, min(m.received_at) AS oldest
    FROM attended_threads t JOIN messages m ON m.id = t.message_id WHERE ${sql.literal(WAITING)}`;
  return row!;
});

const readRow = Effect.fnUntraced(function* (messageId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<AttendedRow>`SELECT ${sql.literal(COLUMNS)}, m.body_text, t.draft
    FROM attended_threads t JOIN messages m ON m.id = t.message_id WHERE m.id = ${messageId}`;
  return row;
});

const answersOf = Effect.fnUntraced(function* (messageId: string) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<AnswerRow>`SELECT text, recipient, user_id, started_at, sent_at FROM attended_answers
    WHERE message_id = ${messageId} ORDER BY started_at, request_id`;
});

export const readThread = Effect.fnUntraced(function* (messageId: string) {
  const sql = yield* SqlClient.SqlClient;
  const row = yield* readRow(messageId);
  if (!row) return null;
  const attachments = yield* sql<AttendedAttachmentRow>`SELECT attachment_index, r2_key, filename, declared_type, size, risky
    FROM attachments WHERE message_id = ${messageId} ORDER BY attachment_index`;
  return { row, attachments, answers: yield* answersOf(messageId) };
});

export interface AnswerRequest {
  readonly requestId: string;
  readonly messageId: string;
  readonly userId: string;
  readonly text: string;
  /** How many answers the person saw: another one since means somebody else answered. */
  readonly expectedAnswers: number;
  readonly inboxAddress: string;
}

export type AnswerStart =
  | { readonly step: "send"; readonly row: AttendedRow; readonly recipient: string }
  | { readonly step: "sent"; readonly recipient: string }
  | { readonly step: "not_found" | "no_recipient" | "changed" | "in_progress" | "unconfirmed" };

/** Reserves the answer before it is sent; call inside a transaction. The same request id never reserves twice. */
export const startAnswer = Effect.fnUntraced(function* (request: AnswerRequest, now: number) {
  const sql = yield* SqlClient.SqlClient;
  const [earlier] = yield* sql<{ message_id: string; recipient: string; started_at: number; sent_at: number | null }>`
    SELECT message_id, recipient, started_at, sent_at FROM attended_answers WHERE request_id = ${request.requestId}`;
  if (earlier) {
    if (earlier.message_id !== request.messageId) return { step: "changed" } satisfies AnswerStart;
    if (earlier.sent_at !== null) return { step: "sent", recipient: earlier.recipient } satisfies AnswerStart;
    return { step: now - earlier.started_at < SEND_TIMEOUT_MS ? "in_progress" : "unconfirmed" } satisfies AnswerStart;
  }
  const row = yield* readRow(request.messageId);
  if (!row) return { step: "not_found" } satisfies AnswerStart;
  if ((yield* answersOf(request.messageId)).length !== request.expectedAnswers) return { step: "changed" } satisfies AnswerStart;
  const recipient = answerRecipient(row, request.inboxAddress);
  if (recipient === undefined) return { step: "no_recipient" } satisfies AnswerStart;
  yield* sql`INSERT INTO attended_answers (request_id, message_id, user_id, recipient, text, started_at)
    VALUES (${request.requestId}, ${request.messageId}, ${request.userId}, ${recipient}, ${request.text}, ${now})`;
  return { step: "send", row, recipient } satisfies AnswerStart;
});

/** The first ending of a thread stands; a later answer is still sent and listed. */
const endThread = Effect.fnUntraced(function* (messageId: string, handledAs: "answered" | "closed", userId: string, now: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE attended_threads SET handled_at = ${now}, handled_as = ${handledAs}, handled_by = ${userId}
    WHERE message_id = ${messageId} AND handled_at IS NULL`;
});

/** After the send: marks the answer sent and the message handled, or takes a refused answer back. */
export const finishAnswer = Effect.fnUntraced(function* (requestId: string, sent: boolean, now: number) {
  const sql = yield* SqlClient.SqlClient;
  if (!sent) {
    yield* sql`DELETE FROM attended_answers WHERE request_id = ${requestId} AND sent_at IS NULL`;
    return;
  }
  const [answer] = yield* sql<{ message_id: string; user_id: string }>`UPDATE attended_answers SET sent_at = ${now}
    WHERE request_id = ${requestId} RETURNING message_id, user_id`;
  if (answer) yield* endThread(answer.message_id, "answered", answer.user_id, now);
});

export const closeThread = Effect.fnUntraced(function* (messageId: string, userId: string, now: number) {
  if (!(yield* readRow(messageId))) return false;
  yield* endThread(messageId, "closed", userId, now);
  return true;
});

export const markProofRecorded = Effect.fnUntraced(function* (messageId: string, userId: string, now: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* endThread(messageId, "closed", userId, now);
  yield* sql`UPDATE attended_threads SET proof_recorded_at = ${now} WHERE message_id = ${messageId} AND proof_recorded_at IS NULL`;
});

/** How many messages wait, when its people must be told: something new, or a reminder is due. Else 0. */
export const dueAlert = Effect.fnUntraced(function* (now: number) {
  const sql = yield* SqlClient.SqlClient;
  const [due] = yield* sql`SELECT 1 FROM attended_threads t
    WHERE ${sql.literal(WAITING)} AND (t.alerted_at IS NULL OR t.alerted_at <= ${now - REMIND_EVERY_MS}) LIMIT 1`;
  return due ? (yield* countWaiting).waiting : 0;
});

export const markAlerted = Effect.fnUntraced(function* (now: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE attended_threads AS t SET alerted_at = ${now} WHERE ${sql.literal(WAITING)}`;
});
