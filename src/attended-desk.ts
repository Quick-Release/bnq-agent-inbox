/**
 * Attended inboxes (ADR 0019): sends people's answers and the contentless
 * alerts, and writes the proof of privacy requests. Reached only from the
 * provisioning entrypoint and the scheduled run; no agent operation gets here.
 */
import { Effect } from "effect";
import { alertMail, answerMail, conversationHeaders } from "./attended-mail.ts";
import type { AnswerOutcomeV1, PrivacyRequestResultV1, PrivacyRequestTypeV1 } from "./contract/provisioning.ts";
import { alertRecipients, attendedInboxes, ControlLayer, type AttendedInbox } from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { log, type LoggedError } from "./log.ts";

/** Email Sending refusals that a retry cannot change: the outsider's address, or this message. */
const PERMANENT_SEND_ERRORS: ReadonlySet<unknown> = new Set([
  "E_RECIPIENT_SUPPRESSED", "E_RECIPIENT_NOT_ALLOWED", "E_VALIDATION_ERROR", "E_CONTENT_TOO_LARGE", "E_DELIVERY_FAILED",
]);

/**
 * Email Sending's own code when it refused the mail, so nothing went out.
 * Undefined when it may have been accepted all the same: an internal error, or
 * a failure without a code such as a lost connection.
 */
const refusalCode = (error: unknown): string | undefined => {
  const code = (error as { readonly code?: unknown } | null)?.code;
  return typeof code === "string" && /^E_[A-Z_]+$/.test(code) && code !== "E_INTERNAL_SERVER_ERROR" ? code : undefined;
};

/** A failure as its code only: the message can name the recipient. */
const loggedCode = (error: unknown): LoggedError => {
  const code = (error as { readonly code?: unknown } | null)?.code;
  return { name: error instanceof Error ? error.name : typeof error, message: typeof code === "string" && /^E_[A-Z_]+$/.test(code) ? code : "no code" };
};

export interface Answer {
  readonly requestId: string;
  readonly messageId: string;
  readonly userId: string;
  readonly text: string;
  readonly expectedAnswers: number;
}

/**
 * Sends one answer, only ever to the sender of a stored message. Reserved in
 * the inbox first, so the same request never sends twice. Throws when Email
 * Sending refused it for now, after taking the reservation back, for the
 * caller to retry. When it may have gone out, the reservation stays and the
 * answer is unconfirmed.
 */
export const sendAnswer = async (answer: Answer, attended: AttendedInbox, env: Env): Promise<{ outcome: AnswerOutcomeV1; to: string | null } | "not_found"> => {
  const stub = inboxStub(env, attended.inbox_id);
  const start = await stub.startAttendedAnswer(answer);
  if (start.step === "not_found") return "not_found";
  if (start.step === "sent") return { outcome: "sent", to: start.recipient };
  if (start.step === "in_progress") throw new Error("this answer is still being sent");
  if (start.step !== "send") return { outcome: start.step, to: null };
  try {
    await env.STAFF_EMAIL.send({
      from: { email: attended.address, name: attended.sender_name },
      to: start.recipient,
      ...answerMail(answer.text, start.row),
      headers: conversationHeaders(start.row),
    });
  } catch (error) {
    const code = refusalCode(error);
    if (code === undefined) {
      log("error", "attended.answer-unconfirmed", { inboxId: attended.inbox_id, messageId: answer.messageId, error: loggedCode(error) });
      return { outcome: "unconfirmed", to: start.recipient };
    }
    await stub.finishAttendedAnswer(answer.requestId, false);
    if (!PERMANENT_SEND_ERRORS.has(code)) throw new Error(`the answer was not sent: ${code}`);
    return { outcome: "not_delivered", to: start.recipient };
  }
  await stub.finishAttendedAnswer(answer.requestId, true);
  return { outcome: "sent", to: start.recipient };
};

/**
 * The proof that a privacy request was dealt with: one small document in a
 * bucket of its own, locked and then deleted after 10 years by the bucket's
 * rules. Closed lists only, so no message text, identity document or erased
 * data can enter it.
 */
export const recordProof = async (
  record: { readonly messageId: string; readonly type: PrivacyRequestTypeV1; readonly result: PrivacyRequestResultV1; readonly requestId: string; readonly userId: string },
  attended: AttendedInbox,
  env: Env,
): Promise<"recorded" | "already_recorded" | "not_found"> => {
  const stub = inboxStub(env, attended.inbox_id);
  const thread = await stub.readAttended(record.messageId);
  if (!thread) return "not_found";
  const key = `privacy-requests/${record.messageId}.json`;
  const written = await env.PRIVACY_PROOF.head(key);
  // A retry of the call that wrote it finishes the inbox's side.
  if (written && written.customMetadata?.["requestId"] !== record.requestId) return "already_recorded";
  if (!written) {
    const iso = (at: number) => new Date(at).toISOString();
    const answered = thread.answers.find(({ sent_at }) => sent_at !== null);
    await env.PRIVACY_PROOF.put(key, JSON.stringify({
      schemaVersion: 1,
      reference: record.messageId,
      receivedAt: iso(thread.row.received_at),
      answeredAt: answered?.sent_at ? iso(answered.sent_at) : null,
      recordedAt: iso(Date.now()),
      requestType: record.type,
      result: record.result,
      contact: thread.row.answer_to,
    }, null, 2), { httpMetadata: { contentType: "application/json" }, customMetadata: { requestId: record.requestId } });
  }
  await stub.attendedProofRecorded(record.messageId, record.userId);
  return "recorded";
};

/**
 * The scheduled run's part: tells each attended inbox's people that mail
 * waits, when something new arrived or a week passed. Returns the alerts sent.
 */
export const sendAlerts = async (now: number, env: Env): Promise<number> => {
  const control = ControlLayer(env.CONTROL);
  let sent = 0;
  for (const attended of await Effect.runPromise(attendedInboxes().pipe(Effect.provide(control)))) {
    const inboxId = attended.inbox_id;
    try {
      const stub = inboxStub(env, inboxId);
      const due = await stub.dueAttendedAlert(now);
      if (due === null) continue;
      const { waiting, messageIds } = due;
      let reached = 0;
      for (const { address } of await Effect.runPromise(alertRecipients(inboxId).pipe(Effect.provide(control)))) {
        try {
          await env.STAFF_EMAIL.send({
            from: { email: attended.address, name: attended.sender_name },
            to: address,
            ...alertMail(waiting, attended.address, env.STAFF_SCREEN_URL),
            headers: { "Auto-Submitted": "auto-generated" },
          });
          reached++;
        } catch (error) {
          log("error", "attended.alert-failed", { inboxId, error: loggedCode(error) });
        }
      }
      // Nobody told: the next run tries again.
      if (reached === 0) continue;
      await stub.attendedAlerted([...messageIds], now);
      log("info", "attended.alerted", { inboxId, waiting, reached });
      sent += reached;
    } catch (error) {
      log("error", "attended.alert-failed", { inboxId, error: loggedCode(error) });
    }
  }
  return sent;
};
