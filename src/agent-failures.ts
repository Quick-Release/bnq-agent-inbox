/**
 * Failures an agent operation reports, shared by both front doors (spec #36).
 * Each is a `Schema.Error` with
 * - `code`: a fixed machine-readable string, never caller or sender text.
 *   MCP answers the tool error `{"error": code}` (`agent-mcp.ts`);
 * - `httpApiStatus`: the status `HttpApi` answers with; the body is the
 *   encoded error, `{"_tag": …, "code": …}`.
 *
 * An operation lists the failures it can return in its `E` type, and its
 * HTTP endpoint declares the same classes as `error`. Add new ones here, in
 * the same shape (`_tag` and `code` both `Schema.tag`, so `new X()` needs no
 * arguments).
 */
import { Schema } from "effect";
import { AgentState } from "./message-view.ts";

/**
 * `404 not_found`: one answer for an inbox without a read grant, an unknown
 * or deleting inbox, and a message that is unknown, quarantined or deleted,
 * so an agent cannot learn that someone else's mail exists (ADR 0006).
 */
export class NotFound extends Schema.Error<NotFound>("bnq/agent/NotFound")({
  _tag: Schema.tag("NotFound"),
  code: Schema.tag("not_found"),
}, { description: "Not Found", httpApiStatus: 404 }) {}

/**
 * `400 bad_cursor`: a page cursor that is malformed, or was issued for
 * another inbox, another kind of query or other filters (`agent-cursor.ts`).
 */
export class BadCursor extends Schema.Error<BadCursor>("bnq/agent/BadCursor")({
  _tag: Schema.tag("BadCursor"),
  code: Schema.tag("bad_cursor"),
}, { description: "Bad Request", httpApiStatus: 400 }) {}

/**
 * `416 range_not_satisfiable`: an attachment download whose `Range` selects
 * no byte of the attachment, or names more than one range (only a single
 * range is served). `Content-Range` carries the attachment size, as RFC
 * 9110 §14.4 asks.
 */
export class RangeNotSatisfiable extends Schema.Error<RangeNotSatisfiable>("bnq/agent/RangeNotSatisfiable")({
  _tag: Schema.tag("RangeNotSatisfiable"),
  code: Schema.tag("range_not_satisfiable"),
}, { description: "Range Not Satisfiable", httpApiStatus: 416 }) {}

/**
 * `403 insufficient_scope`: the principal can read the inbox but holds no
 * act grant on it (RFC 6750 §3.1). Not a probe leak: it can already see the
 * inbox. Without a read grant an act is `not_found`.
 */
export class InsufficientScope extends Schema.Error<InsufficientScope>("bnq/agent/InsufficientScope")({
  _tag: Schema.tag("InsufficientScope"),
  code: Schema.tag("insufficient_scope"),
}, { description: "Forbidden", httpApiStatus: 403 }) {}

/**
 * `400 invalid_idempotency_key`: the HTTP `Idempotency-Key` is not a bare
 * key or a quoted Structured Field string decoding to 1–255 visible ASCII
 * characters. (A missing header is Effect's empty `400`; MCP validates
 * `idempotencyKey` through the tool's input schema.)
 */
export class InvalidIdempotencyKey extends Schema.Error<InvalidIdempotencyKey>("bnq/agent/InvalidIdempotencyKey")({
  _tag: Schema.tag("InvalidIdempotencyKey"),
  code: Schema.tag("invalid_idempotency_key"),
}, { description: "Bad Request", httpApiStatus: 400 }) {}

/**
 * `409 version_mismatch`: `expected_version` is not the message's current
 * version. Carries the current state and version so the agent can re-read
 * and decide (RFC 9110 §15.5.10).
 */
export class VersionMismatch extends Schema.Error<VersionMismatch>("bnq/agent/VersionMismatch")({
  _tag: Schema.tag("VersionMismatch"),
  code: Schema.tag("version_mismatch"),
  agent_state: AgentState,
  version: Schema.Int,
}, { description: "Conflict", httpApiStatus: 409 }) {}

/** `422 idempotency_key_reused`: the key already stands for a different request (IETF idempotency draft §2.7). */
export class IdempotencyKeyReused extends Schema.Error<IdempotencyKeyReused>("bnq/agent/IdempotencyKeyReused")({
  _tag: Schema.tag("IdempotencyKeyReused"),
  code: Schema.tag("idempotency_key_reused"),
}, { description: "Unprocessable Content", httpApiStatus: 422 }) {}

/**
 * `429 rate_limited`: the per-principal act burst binding (120 per 60 s)
 * refused the request. `retry_after_seconds` (and `Retry-After`) is the
 * binding's window, 60.
 */
export class RateLimited extends Schema.Error<RateLimited>("bnq/agent/RateLimited")({
  _tag: Schema.tag("RateLimited"),
  code: Schema.tag("rate_limited"),
  retry_after_seconds: Schema.Int,
}, { description: "Too Many Requests", httpApiStatus: 429 }) {}

/**
 * `invalid_input`: MCP tool arguments that do not match the tool's input
 * schema. Always this one fixed error: the SDK's own message would quote the
 * caller's values and key names. (HTTP answers bad input with Effect's empty `400`.)
 */
export class InvalidInput extends Schema.Error<InvalidInput>("bnq/agent/InvalidInput")({
  _tag: Schema.tag("InvalidInput"),
  code: Schema.tag("invalid_input"),
}, { description: "Bad Request", httpApiStatus: 400 }) {}

/**
 * `429 daily_budget_exhausted`: the principal has applied its exact daily
 * act budget on this inbox. `retry_after_seconds` (and `Retry-After`) run to
 * the next UTC midnight.
 */
export class DailyBudgetExhausted extends Schema.Error<DailyBudgetExhausted>("bnq/agent/DailyBudgetExhausted")({
  _tag: Schema.tag("DailyBudgetExhausted"),
  code: Schema.tag("daily_budget_exhausted"),
  retry_after_seconds: Schema.Int,
}, { description: "Too Many Requests", httpApiStatus: 429 }) {}

/**
 * `409 label_limit_exceeded`: the edit would leave the message with more
 * agent labels than `limit` (32). Nothing changed; remove labels first.
 */
export class LabelLimitExceeded extends Schema.Error<LabelLimitExceeded>("bnq/agent/LabelLimitExceeded")({
  _tag: Schema.tag("LabelLimitExceeded"),
  code: Schema.tag("label_limit_exceeded"),
  limit: Schema.Int,
}, { description: "Conflict", httpApiStatus: 409 }) {}

/**
 * `400 invalid_supersedes`: a decision's `supersedes` names no decision on
 * the same message. Nothing was recorded.
 */
export class InvalidSupersedes extends Schema.Error<InvalidSupersedes>("bnq/agent/InvalidSupersedes")({
  _tag: Schema.tag("InvalidSupersedes"),
  code: Schema.tag("invalid_supersedes"),
}, { description: "Bad Request", httpApiStatus: 400 }) {}

/**
 * `409 invalid_state`: the message's agent state does not allow the act. An
 * agent deletes only a finished message, `processed` or `ignored` (ADR 0018):
 * mark it first. Carries the current state and version. Nothing changed.
 */
export class InvalidState extends Schema.Error<InvalidState>("bnq/agent/InvalidState")({
  _tag: Schema.tag("InvalidState"),
  code: Schema.tag("invalid_state"),
  agent_state: AgentState,
  version: Schema.Int,
}, { description: "Conflict", httpApiStatus: 409 }) {}
