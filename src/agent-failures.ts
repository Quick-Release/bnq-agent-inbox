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
