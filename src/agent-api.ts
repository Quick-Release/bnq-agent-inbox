/**
 * The agent HTTP API (ADR 0006): an Effect `HttpApi` behind a bearer security
 * middleware that calls the shared request gate (`agent-gate.ts`, also in
 * front of MCP) and provides the principal to handlers. Handlers call the
 * shared operations (`agent-operations.ts`) with the same schemas MCP uses.
 * The principal comes only from the credential, never from the request body
 * or query. Shape from spike 0005
 * (`spikes/identity/http-api.ts`).
 *
 * Limits: failed authentications are counted per client IP, and an IP over
 * that limit is refused before any D1 read. Each endpoint charges its read
 * or act budget per principal. Over a limit: `429` with `Retry-After`.
 */
import { Context, Effect, Layer, Schema } from "effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";
import { authenticateRequest, chargePrincipal, CHALLENGE, RETRY_AFTER_SECONDS } from "./agent-gate.ts";
import { ACT_FAILURES, type ActScope, parseIdempotencyKeyHeader, requireActGrant } from "./agent-acts.ts";
import {
  BadCursor,
  DailyBudgetExhausted,
  InvalidIdempotencyKey,
  InvalidState,
  InvalidSupersedes,
  LabelLimitExceeded,
  NotFound,
  RangeNotSatisfiable,
} from "./agent-failures.ts";
import {
  AttachmentIndex,
  callInbox,
  changeLabels,
  DecisionData,
  DecisionId,
  DecisionLabels,
  DecisionSummary,
  deleteMessage,
  ExpectedVersion,
  getInbox,
  getMessage,
  GetMessageInput,
  InboxId,
  isLabelEdit,
  LabelNames,
  listDecisions,
  ListDecisionsInput,
  listFeedSubscriptions,
  listInboxes,
  listMessages,
  ListMessagesInput,
  MessageId,
  messagesSince,
  MessagesSinceInput,
  recordDecision,
  searchMessages,
  SearchMessagesInput,
  requireGrant,
  setState,
  SetStateInput,
} from "./agent-operations.ts";
import { attachmentResponse } from "./attachment-download.ts";
import { parseRange } from "./byte-range.ts";
import type { AgentPrincipal } from "./authenticate.ts";
import type { Env } from "./env.ts";
import { logApiDefect } from "./log.ts";

/** The request's `ExecutionContext`, for work that may finish after the response. */
export class RequestContext extends Context.Service<RequestContext, ExecutionContext>()("bnq/agent-api/RequestContext") {}

export class CurrentPrincipal extends Context.Service<CurrentPrincipal, AgentPrincipal>()("bnq/agent-api/CurrentPrincipal") {}

/** `429`; the wrapper adds `Retry-After`. */
export class TooManyRequests extends Schema.Error<TooManyRequests>("bnq/agent-api/TooManyRequests")({
  _tag: Schema.tag("TooManyRequests"),
}, { description: "Too Many Requests", httpApiStatus: 429 }) {}

export class Authorization extends HttpApiMiddleware.Service<Authorization, { provides: CurrentPrincipal }>()(
  "bnq/agent-api/Authorization",
  { error: [HttpApiError.Unauthorized, TooManyRequests], security: { bearer: HttpApiSecurity.bearer } },
) {}

/**
 * An act's `Idempotency-Key`: a bare key or a quoted Structured Field string,
 * parsed in the handler after the grant check (`actKey`).
 */
const ACT_HEADERS = { "idempotency-key": Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)) };

class Inboxes extends HttpApiGroup.make("inboxes")
  .add(
    HttpApiEndpoint.get("listInboxes", "/v1/inboxes", {
      success: listInboxes.output,
      error: TooManyRequests,
    }),
  )
  .add(
    HttpApiEndpoint.get("getInbox", "/v1/inboxes/:inboxId", {
      params: { inboxId: InboxId },
      success: getInbox.output,
      error: [NotFound, TooManyRequests],
    }),
  )
  .add(
    HttpApiEndpoint.get("feed", "/v1/inboxes/:inboxId/feed", {
      params: { inboxId: InboxId },
      query: { cursor: MessagesSinceInput.fields.cursor, limit: MessagesSinceInput.fields.limit, source: MessagesSinceInput.fields.source },
      success: messagesSince.output,
      error: [NotFound, BadCursor, TooManyRequests],
    }),
  )
  .add(
    HttpApiEndpoint.get("listFeedSubscriptions", "/v1/inboxes/:inboxId/feed-subscriptions", {
      params: { inboxId: InboxId },
      success: listFeedSubscriptions.output,
      error: [NotFound, TooManyRequests],
    }),
  )
  .add(
    HttpApiEndpoint.get("listMessages", "/v1/inboxes/:inboxId/messages", {
      params: { inboxId: InboxId },
      query: {
        cursor: ListMessagesInput.fields.cursor,
        limit: ListMessagesInput.fields.limit,
        state: ListMessagesInput.fields.state,
        from: ListMessagesInput.fields.from,
        delivered_after: ListMessagesInput.fields.deliveredAfter,
        delivered_before: ListMessagesInput.fields.deliveredBefore,
        has_attachments: ListMessagesInput.fields.hasAttachments,
        message_id: ListMessagesInput.fields.messageId,
        label: ListMessagesInput.fields.label,
        source: ListMessagesInput.fields.source,
        changed_since: ListMessagesInput.fields.changedSince,
      },
      success: listMessages.output,
      error: [NotFound, BadCursor, TooManyRequests],
    }),
  )
  .add(
    HttpApiEndpoint.get("searchMessages", "/v1/inboxes/:inboxId/search", {
      params: { inboxId: InboxId },
      query: {
        q: SearchMessagesInput.fields.q,
        in: SearchMessagesInput.fields.in,
        sort: SearchMessagesInput.fields.sort,
        cursor: SearchMessagesInput.fields.cursor,
        limit: SearchMessagesInput.fields.limit,
      },
      success: searchMessages.output,
      error: [NotFound, BadCursor, TooManyRequests],
    }),
  )
  .add(
    HttpApiEndpoint.get("getMessage", "/v1/inboxes/:inboxId/messages/:messageId", {
      params: { inboxId: InboxId, messageId: MessageId },
      query: { text_offset: GetMessageInput.fields.textOffset, text_limit: GetMessageInput.fields.textLimit },
      success: getMessage.output,
      error: [NotFound, TooManyRequests],
    }),
  )
  .add(
    // Served raw (spike 0006): `200` streams; a second streaming success is
    // refused at construction, so the `206` is declared buffered.
    HttpApiEndpoint.get("getAttachment", "/v1/inboxes/:inboxId/messages/:messageId/attachments/:index", {
      params: { inboxId: InboxId, messageId: MessageId, index: AttachmentIndex },
      success: [
        HttpApiSchema.StreamUint8Array({ contentType: "application/octet-stream" }),
        Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "application/octet-stream" }), HttpApiSchema.status(206)),
      ],
      error: [NotFound, RangeNotSatisfiable, TooManyRequests],
      }),
    )
    .add(
    HttpApiEndpoint.post("setState", "/v1/inboxes/:inboxId/messages/:messageId/state", {
      params: { inboxId: InboxId, messageId: MessageId },
      headers: ACT_HEADERS,
      payload: Schema.Struct({ state: SetStateInput.fields.state, expected_version: Schema.optionalKey(ExpectedVersion) }),
      success: setState.output,
      error: [...ACT_FAILURES, InvalidIdempotencyKey],
    }),
  )
  .add(
    HttpApiEndpoint.post("changeLabels", "/v1/inboxes/:inboxId/messages/:messageId/labels", {
      params: { inboxId: InboxId, messageId: MessageId },
      headers: ACT_HEADERS,
      // Up to 20 names each; at least one name, none both added and removed.
      payload: Schema.Struct({ add: Schema.optionalKey(LabelNames), remove: Schema.optionalKey(LabelNames) }).check(
        Schema.makeFilter((edit) => isLabelEdit(edit.add ?? [], edit.remove ?? []) || "add or remove a label, never both at once"),
      ),
      success: changeLabels.output,
      error: [...ACT_FAILURES, LabelLimitExceeded, InvalidIdempotencyKey],
    }),
  )
  .add(
    HttpApiEndpoint.post("recordDecision", "/v1/inboxes/:inboxId/messages/:messageId/decisions", {
      params: { inboxId: InboxId, messageId: MessageId },
      headers: ACT_HEADERS,
      payload: Schema.Struct({
        summary: DecisionSummary,
        data: Schema.optionalKey(DecisionData),
        supersedes: Schema.optionalKey(DecisionId),
        state: Schema.optionalKey(SetStateInput.fields.state),
        labels: Schema.optionalKey(DecisionLabels),
        expected_version: Schema.optionalKey(ExpectedVersion),
      }),
      // A replay answers `201` too: the stored success, as first sent.
      success: recordDecision.output.pipe(HttpApiSchema.status(201)),
      error: [...ACT_FAILURES, LabelLimitExceeded, InvalidSupersedes, InvalidIdempotencyKey],
    }),
  )
  .add(
    // Agent deletion (ADR 0018): the version is named in the query, as a DELETE carries no body.
    HttpApiEndpoint.delete("deleteMessage", "/v1/inboxes/:inboxId/messages/:messageId", {
      params: { inboxId: InboxId, messageId: MessageId },
      headers: ACT_HEADERS,
      query: { expected_version: ExpectedVersion },
      success: deleteMessage.output,
      error: [...ACT_FAILURES, InvalidState, InvalidIdempotencyKey],
    }),
  )
  .add(
    HttpApiEndpoint.get("listDecisions", "/v1/inboxes/:inboxId/messages/:messageId/decisions", {
      params: { inboxId: InboxId, messageId: MessageId },
      query: { cursor: ListDecisionsInput.fields.cursor, limit: ListDecisionsInput.fields.limit },
      success: listDecisions.output,
      error: [NotFound, BadCursor, TooManyRequests],
    }),
  )
  .middleware(Authorization) {}

export class AgentApi extends HttpApi.make("agent").add(Inboxes) {}

/** The read counters' operation name for a download (HTTP only: MCP serves no bytes). */
const DOWNLOAD_ATTACHMENT = "download_attachment";

/** Charges one request to the principal's budget; `429` when it is spent. */
const charge = (limiter: RateLimit, principal: AgentPrincipal) =>
  Effect.gen(function* () {
    if (!(yield* Effect.promise(() => chargePrincipal(limiter, principal, "read_rate")))) return yield* new TooManyRequests({});
  });

/**
 * An act request's decoded `Idempotency-Key`. The grant is checked first
 * (`404` without read, `403` without act), so the error depends on the
 * caller's access before the bytes it sent; then a malformed key is `400
 * invalid_idempotency_key`. (A missing or over-long header fails the
 * endpoint's schema first, like any bad input.) The act operation repeats
 * the full check (charge, then scope).
 */
const actKey = (principal: AgentPrincipal, inboxId: string, header: string, scope: ActScope = "act") =>
  Effect.gen(function* () {
    yield* requireActGrant(principal, inboxId, scope);
    const key = parseIdempotencyKeyHeader(header);
    return key === undefined ? yield* new InvalidIdempotencyKey() : key;
  });

/**
 * The fields that are set, for an operation input whose optional keys may
 * not be `undefined` (`Schema.optionalKey`): decoded query fields that were
 * absent are left out.
 */
const present = <T extends Record<string, unknown>>(fields: T) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [K in keyof T as undefined extends T[K] ? never : K]: T[K];
  } & { [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined> };

const setResponseHeader = (name: string, value: string) =>
  HttpEffect.appendPreResponseHandler((_request, response) => Effect.succeed(HttpServerResponse.setHeader(response, name, value)));

/** A daily budget refusal's `Retry-After` runs to UTC midnight (the wrapper's default 60 is the burst binding's). */
const withActHeaders = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.tapError((error) =>
    error instanceof DailyBudgetExhausted ? setResponseHeader("retry-after", String(error.retry_after_seconds)) : Effect.void
  ));

const InboxesLive = (env: Env) =>
  HttpApiBuilder.group(AgentApi, "inboxes", (handlers) =>
    handlers.handle("listInboxes", () =>
      Effect.gen(function* () {
        const principal = yield* CurrentPrincipal;
        yield* charge(env.AGENT_READ_LIMIT, principal);
        return yield* listInboxes.run({}, { principal, env });
      }))
      .handle("getInbox", ({ params }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          yield* charge(env.AGENT_READ_LIMIT, principal);
          return yield* getInbox.run(params, { principal, env });
        }))
      .handle("feed", ({ params, query }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          yield* charge(env.AGENT_READ_LIMIT, principal);
          return yield* messagesSince.run({ ...params, ...present(query) }, { principal, env });
        }))
      .handle("listFeedSubscriptions", ({ params }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          yield* charge(env.AGENT_READ_LIMIT, principal);
          return yield* listFeedSubscriptions.run(params, { principal, env });
        }))
      .handle("listMessages", ({ params, query }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          yield* charge(env.AGENT_READ_LIMIT, principal);
          return yield* listMessages.run({
            ...params,
            ...present({
              cursor: query.cursor,
              limit: query.limit,
              state: query.state,
              from: query.from,
              deliveredAfter: query.delivered_after,
              deliveredBefore: query.delivered_before,
              hasAttachments: query.has_attachments,
              messageId: query.message_id,
              label: query.label,
              source: query.source,
              changedSince: query.changed_since,
            }),
          }, { principal, env });
        }))
      .handle("searchMessages", ({ params, query }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          yield* charge(env.AGENT_READ_LIMIT, principal);
          return yield* searchMessages.run({ ...params, ...present(query) }, { principal, env });
        }))
      .handle("getMessage", ({ params, query }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          yield* charge(env.AGENT_READ_LIMIT, principal);
          return yield* getMessage.run({
            ...params,
            ...present({ textOffset: query.text_offset, textLimit: query.text_limit }),
          }, { principal, env });
        }))
      .handleRaw("getAttachment", ({ params }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          yield* charge(env.AGENT_READ_LIMIT, principal);
          const request = yield* HttpServerRequest.HttpServerRequest;
          const range = parseRange(request.headers["range"]);
          yield* requireGrant(principal, params.inboxId, "read");
          const opened = yield* callInbox(env, params.inboxId, (inbox) =>
            inbox.openAttachment(params.messageId, params.index, range, {
              principalId: principal.principalId,
              operation: DOWNLOAD_ATTACHMENT,
            }));
          if (opened === null) return yield* new NotFound();
          const response = yield* Effect.promise(() => attachmentResponse(env.MAIL, opened));
          if (response === null) return yield* new NotFound();
          return HttpServerResponse.raw(response);
        }))
      .handle("setState", ({ params, headers, payload }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          const idempotencyKey = yield* actKey(principal, params.inboxId, headers["idempotency-key"]);
          const result = yield* setState.run({
            ...params,
            state: payload.state,
            ...present({ expectedVersion: payload.expected_version }),
            idempotencyKey,
          }, { principal, env }).pipe(withActHeaders);
          if (result.replayed) yield* setResponseHeader("idempotency-replayed", "true");
          return result;
        }))
      .handle("changeLabels", ({ params, headers, payload }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          const idempotencyKey = yield* actKey(principal, params.inboxId, headers["idempotency-key"]);
          const result = yield* changeLabels.run({
            ...params,
            add: payload.add ?? [],
            remove: payload.remove ?? [],
            idempotencyKey,
          }, { principal, env }).pipe(withActHeaders);
          if (result.replayed) yield* setResponseHeader("idempotency-replayed", "true");
          return result;
        }))
      .handle("recordDecision", ({ params, headers, payload }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          const idempotencyKey = yield* actKey(principal, params.inboxId, headers["idempotency-key"]);
          const { expected_version, ...decision } = payload;
          const result = yield* recordDecision.run({
            ...params,
            ...decision,
            ...present({ expectedVersion: expected_version }),
            idempotencyKey,
          }, { principal, env }).pipe(withActHeaders);
          if (result.replayed) yield* setResponseHeader("idempotency-replayed", "true");
          return result;
        }))
      .handle("deleteMessage", ({ params, headers, query }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          const idempotencyKey = yield* actKey(principal, params.inboxId, headers["idempotency-key"], "delete");
          const result = yield* deleteMessage.run({
            ...params,
            expectedVersion: query.expected_version,
            idempotencyKey,
          }, { principal, env }).pipe(withActHeaders);
          if (result.replayed) yield* setResponseHeader("idempotency-replayed", "true");
          return result;
        }))
      .handle("listDecisions", ({ params, query }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          yield* charge(env.AGENT_READ_LIMIT, principal);
          return yield* listDecisions.run({ ...params, ...present(query) }, { principal, env });
        })),
  );

/** The shared gate (`agent-gate.ts`), with its failures as this API's declared errors. */
const AuthorizationLive = (env: Env) =>
  Layer.succeed(Authorization)({
    bearer: (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const ctx = yield* Effect.serviceOption(RequestContext).pipe(
          Effect.flatMap((option) => option._tag === "Some" ? Effect.succeed(option.value) : Effect.die("agent API called without its ExecutionContext")),
        );
        const gate = yield* Effect.promise(() =>
          authenticateRequest({ authorization: request.headers["authorization"], clientIp: request.headers["cf-connecting-ip"] }, env, ctx)
        );
        if (!gate.ok) return yield* gate.failure === "unauthorized" ? new HttpApiError.Unauthorized() : new TooManyRequests({});
        return yield* Effect.provideService(httpEffect, CurrentPrincipal, gate.principal);
      }),
  });

/** Logs `api.defect` for a request that ended in a defect, which Effect answers with a 500. */
const logDefects = <E, R>(app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  Effect.tapCause(app, (cause) => Effect.sync(() => logApiDefect("http", cause)));

const makeHandler = (env: Env) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(AgentApi).pipe(
      Layer.provide(InboxesLive(env)),
      Layer.provide(AuthorizationLive(env)),
      Layer.provide(HttpServer.layerServices),
    ),
    // Effect's request logger writes plain `console.log` lines (ADR 0011
    // forbids them); invocation logs already record each request. A defect
    // still gets our own line before Effect answers it with a 500.
    { disableLogger: true, middleware: logDefects },
  ).handler;

/** One handler per isolate and environment. */
const handlers = new WeakMap<Env, ReturnType<typeof makeHandler>>();

/**
 * The agent `fetch`. Effect's `401` carries no challenge and a declared
 * error is encoded through its schema, so the RFC 6750 challenge and
 * `Retry-After` are added around the web handler (spike 0005).
 */
export const handleAgentFetch = async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
  let handler = handlers.get(env);
  if (handler === undefined) {
    handler = makeHandler(env);
    handlers.set(env, handler);
  }
  // The handler's type admits no context, but it does merge one into each
  // request; the middleware reads it with `serviceOption`.
  const response = await handler(request, Context.make(RequestContext, ctx) as Context.Context<never>);
  const extra = response.status === 401 && !response.headers.has("www-authenticate")
    ? ["www-authenticate", CHALLENGE]
    : response.status === 429 && !response.headers.has("retry-after")
    ? ["retry-after", String(RETRY_AFTER_SECONDS)]
    : undefined;
  if (extra === undefined) return response;
  const headers = new Headers(response.headers);
  headers.set(extra[0]!, extra[1]!);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};
