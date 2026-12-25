/**
 * The scheduled run's part of the assistant (ADR 0020): takes new mail of the
 * inboxes an operator switched on, has it sorted, and stores the result. A
 * failure leaves the message waiting for a person.
 */
import { Effect } from "effect";
import { ModelFailure, sortMail } from "./attended-assistant.ts";
import { shownSubject } from "./attended-mail.ts";
import { assistedSince, attendedInboxes, ControlLayer, type AttendedInbox } from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { log, type LoggedError } from "./log.ts";
import { MINUTE_MS } from "./time.ts";

const MESSAGES_PER_RUN = 20;
/** No new message is taken after this long, so slow models can't hold up the alerts. */
const RUN_MS = 3 * MINUTE_MS;

/** Both locks but the operator's switch: a listed address, and never the privacy one, whatever the list says. */
const mayBeAssisted = ({ address }: AttendedInbox, env: Env): boolean =>
  env.ASSISTED_ADDRESSES.includes(address) && !address.startsWith("privacidade@");

/** A `ModelFailure` says only our own code; anything else is reduced to its name. */
const failure = (error: unknown): LoggedError =>
  error instanceof ModelFailure ? { name: error.name, message: error.message } : { name: error instanceof Error ? error.name : typeof error, message: "" };

/** Returns how many messages the assistant finished with, over all inboxes. */
export const assistInboxes = async (now: number, env: Env): Promise<number> => {
  const control = ControlLayer(env.CONTROL);
  const deadline = Date.now() + RUN_MS;
  let left = MESSAGES_PER_RUN;
  let finished = 0;
  for (const attended of await Effect.runPromise(attendedInboxes().pipe(Effect.provide(control)))) {
    if (!mayBeAssisted(attended, env)) continue;
    const inboxId = attended.inbox_id;
    const counts = { setAside: 0, drafts: 0, waiting: 0, failed: 0 };
    try {
      const stub = inboxStub(env, inboxId);
      while (left > 0 && Date.now() < deadline) {
        // Read again for each message, so switching off stops it at once.
        const since = await Effect.runPromise(assistedSince(inboxId).pipe(Effect.provide(control)));
        const mail = since === undefined ? null : await stub.takeForAssistant(since, now);
        if (mail === null) break;
        left--;
        try {
          const result = await sortMail(
            { subject: shownSubject(mail.subject), text: mail.body_text ?? "", textTruncated: mail.text_truncated === 1, attachments: mail.attachments }, env.AI,
          );
          const saved = await stub.saveAssistantResult(mail.id, result.outcome === "draft" ? result : { outcome: result.outcome });
          if (saved) finished++;
          counts[!saved || result.outcome === "waiting" ? "waiting" : result.outcome === "draft" ? "drafts" : "setAside"]++;
        } catch (error) {
          counts.failed++;
          log("error", "attended.assist-failed", { inboxId, error: failure(error) });
          // The model is probably down: leave the rest for the next run.
          break;
        }
      }
    } catch (error) {
      log("error", "attended.assist-failed", { inboxId, error: failure(error) });
    }
    if (Object.values(counts).some((count) => count > 0)) log("info", "attended.assisted", { inboxId, ...counts });
  }
  return finished;
};
