/**
 * Attended mail (ADR 0019), inside an attended inbox's Durable Object: one
 * thread per message, from arrival until a person answered or closed it, and
 * the answers sent. A message that waits for a person is never deleted by
 * retention, quarantine expiry, eviction or an agent (`releasedByPeople`); an
 * organization's erasure still removes it, thread and answers included.
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { QuarantineReason } from "./sender-policy.ts";
import { DAY_MS, MINUTE_MS } from "./time.ts";

const WAITING = "t.handled_at IS NULL AND t.set_aside_at IS NULL";

/**
 * A handled message stays at least this long after its handling, however old
 * it is: time to record a privacy request's proof, or to notice a wrong close.
 */
const KEPT_AFTER_HANDLING_MS = 30 * DAY_MS;

/** Condition on `messages`: people are done with it, so its periods may delete it. */
export const releasedByPeople = (now: number): string => {
  if (!Number.isSafeInteger(now)) throw new Error("now must be a whole number of milliseconds");
  return `NOT EXISTS (SELECT 1 FROM attended_threads t WHERE t.message_id = messages.id
    AND ((${WAITING}) OR t.handled_at > ${now - KEPT_AFTER_HANDLING_MS}))`;
};

/** While mail waits, its people are told again this long after the last alert. */
const REMIND_EVERY_MS = 7 * DAY_MS;
/** At most this many new messages are marked as told per alert; the next run takes the rest. */
const ALERT_BATCH = 500;
/** A send still unfinished after this long was cut off: whether it went out is unknown. */
const SEND_TIMEOUT_MS = 2 * MINUTE_MS;

export const createAttendedTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE attended_threads (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    -- Where an answer goes; null when it cannot be answered. Also finds the message for that person's erasure.
    answer_to TEXT,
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
  yield* sql`CREATE INDEX attended_threads_alerted ON attended_threads(alerted_at)`;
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

/** The assistant's bookkeeping (ADR 0020): how often it tried a message, and when it was done with it. */
export const addAssistantColumns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE attended_threads ADD COLUMN assistant_tries INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE attended_threads ADD COLUMN assistant_done_at INTEGER`;
});

export const openThread = Effect.fnUntraced(function* (messageId: string, answerTo: string | undefined) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO attended_threads (message_id, answer_to) VALUES (${messageId}, ${answerTo ?? null})`;
});

export type AttendedView = "waiting" | "set_aside" | "handled";

/** One message with its thread, as stored: header values raw, for `attended-mail.ts` to clean. */
export interface AttendedRow {
  readonly id: string;
  readonly received_at: number;
  readonly r2_key: string;
  readonly from_header: string | null;
  readonly to_header: string | null;
  readonly answer_to: string | null;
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

const COLUMNS = `m.id, m.received_at, m.r2_key, m.from_header, m.to_header, t.answer_to, m.subject, m.message_id,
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
}

export type AnswerStart =
  | { readonly step: "send"; readonly row: AttendedRow; readonly recipient: string }
  | { readonly step: "sent"; readonly recipient: string }
  | { readonly step: "not_found" | "no_recipient" | "changed" | "in_progress" | "unconfirmed" };

/** Reserves the answer before it is sent; call inside a transaction. The same request id never reserves twice. */
export const startAnswer = Effect.fnUntraced(function* (request: AnswerRequest, now: number) {
  const sql = yield* SqlClient.SqlClient;
  const [earlier] = yield* sql<{ message_id: string; text: string; recipient: string; started_at: number; sent_at: number | null }>`
    SELECT message_id, text, recipient, started_at, sent_at FROM attended_answers WHERE request_id = ${request.requestId}`;
  if (earlier) {
    // Another answer under a used request id: never report the first one's outcome for it.
    if (earlier.message_id !== request.messageId || earlier.text !== request.text) return { step: "changed" } satisfies AnswerStart;
    if (earlier.sent_at !== null) return { step: "sent", recipient: earlier.recipient } satisfies AnswerStart;
    return { step: now - earlier.started_at < SEND_TIMEOUT_MS ? "in_progress" : "unconfirmed" } satisfies AnswerStart;
  }
  const row = yield* readRow(request.messageId);
  if (!row) return { step: "not_found" } satisfies AnswerStart;
  if ((yield* answersOf(request.messageId)).length !== request.expectedAnswers) return { step: "changed" } satisfies AnswerStart;
  const recipient = row.answer_to;
  if (recipient === null) return { step: "no_recipient" } satisfies AnswerStart;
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

/** A message is tried this often and this long; after that it simply waits for a person. */
const ASSISTANT_TRIES = 3;
const ASSISTANT_GIVES_UP_AFTER_MS = DAY_MS;

/** Untouched by people: nobody answered it, closed it or started an answer, and it isn't set aside. */
const UNTOUCHED = `${WAITING} AND t.draft IS NULL AND NOT EXISTS (SELECT 1 FROM attended_answers a WHERE a.message_id = t.message_id)`;

/** All the assistant ever gets of a message: no sender, no recipient, no header but the subject. */
export interface MailForAssistant {
  readonly id: string;
  readonly subject: string | null;
  readonly body_text: string | null;
  readonly text_truncated: 0 | 1;
  readonly attachments: number;
}

/**
 * The next message for the assistant, counting the try; call inside a
 * transaction. Only mail with a verified sender that arrived from `since` on.
 */
export const takeForAssistant = Effect.fnUntraced(function* (since: number, now: number) {
  const sql = yield* SqlClient.SqlClient;
  const [mail] = yield* sql<MailForAssistant>`SELECT m.id, m.subject, m.body_text, m.text_truncated,
      (SELECT count(*) FROM attachments a WHERE a.message_id = m.id) AS attachments
    FROM attended_threads t JOIN messages m ON m.id = t.message_id
    WHERE ${sql.literal(UNTOUCHED)} AND t.assistant_done_at IS NULL AND t.assistant_tries < ${ASSISTANT_TRIES}
      AND m.received_at >= ${Math.max(since, now - ASSISTANT_GIVES_UP_AFTER_MS)}
      AND m.state = 'delivered' AND m.quarantine_reason IS NULL AND m.body_dropped = 0
    ORDER BY t.assistant_tries, m.received_at, m.id LIMIT 1`;
  if (!mail) return null;
  yield* sql`UPDATE attended_threads SET assistant_tries = assistant_tries + 1 WHERE message_id = ${mail.id}`;
  return mail;
});

export type AssistantResult = { readonly outcome: "waiting" | "set_aside" } | { readonly outcome: "draft"; readonly draft: string };

/**
 * The assistant's only write: `set_aside_at` or `draft`, and only while no
 * person has touched the message. False when it came too late.
 */
export const saveAssistantResult = Effect.fnUntraced(function* (messageId: string, result: AssistantResult, now: number) {
  const sql = yield* SqlClient.SqlClient;
  const saved = yield* sql`UPDATE attended_threads AS t SET assistant_done_at = ${now},
      set_aside_at = ${result.outcome === "set_aside" ? now : null}, draft = ${result.outcome === "draft" ? result.draft : null}
    WHERE t.message_id = ${messageId} AND t.assistant_done_at IS NULL AND ${sql.literal(UNTOUCHED)} RETURNING message_id`;
  return saved.length > 0;
});

export interface DueAlert {
  /** Every message waiting now. */
  readonly waiting: number;
  /** The messages this alert is about: only these are marked as told. */
  readonly messageIds: ReadonlyArray<string>;
}

/** The alert due now: for mail nobody was told about, or as a reminder a week after the last one. Else null. */
export const dueAlert = Effect.fnUntraced(function* (now: number) {
  const sql = yield* SqlClient.SqlClient;
  const news = yield* sql<{ message_id: string }>`SELECT t.message_id FROM attended_threads t
    WHERE ${sql.literal(WAITING)} AND t.alerted_at IS NULL ORDER BY t.message_id LIMIT ${ALERT_BATCH}`;
  const about = news.length > 0 ? news : yield* sql<{ message_id: string }>`SELECT t.message_id FROM attended_threads t
    WHERE ${sql.literal(WAITING)} AND (SELECT max(alerted_at) FROM attended_threads) <= ${now - REMIND_EVERY_MS}
    ORDER BY t.message_id LIMIT 1`;
  if (about.length === 0) return null;
  return { waiting: (yield* countWaiting).waiting, messageIds: about.map(({ message_id }) => message_id) } satisfies DueAlert;
});

export const markAlerted = Effect.fnUntraced(function* (messageIds: ReadonlyArray<string>, now: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE attended_threads SET alerted_at = ${now} WHERE message_id IN (SELECT value FROM json_each(${JSON.stringify(messageIds)}))`;
});
