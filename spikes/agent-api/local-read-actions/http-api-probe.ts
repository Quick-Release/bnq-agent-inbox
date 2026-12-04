// Question 1 (R7-L1, R8-L7): the HttpApi shapes the read and act endpoints
// need, served through a copy of `handleAgentFetch`'s response wrapper.
import { Effect, Layer, Schema, Stream } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import { TooManyRequests } from "../../../src/agent-api.ts";

const AttachmentHeaders = {
  "content-disposition": Schema.String,
  etag: Schema.String,
  "x-content-type-options": Schema.Literal("nosniff"),
  "cache-control": Schema.String,
};

/** The partial-content success, declared so OpenAPI documents it (a second stream is refused, see the test). */
const Partial206 = Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "application/octet-stream" }), HttpApiSchema.status(206));

const attachmentParams = { inboxId: Schema.String, messageId: Schema.String, index: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 })) };

class Probe extends HttpApiGroup.make("probe")
  .add(
    HttpApiEndpoint.get("listMessages", "/v1/inboxes/:inboxId/messages", {
      params: { inboxId: Schema.String },
      query: {
        limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
        cursor: Schema.optionalKey(Schema.String),
        has_attachments: Schema.optionalKey(Schema.Boolean),
        in: Schema.optionalKey(Schema.Array(Schema.String)),
      },
      success: Schema.Struct({
        inboxId: Schema.String,
        limit: Schema.NullOr(Schema.Number),
        cursor: Schema.NullOr(Schema.String),
        has_attachments: Schema.NullOr(Schema.Boolean),
        in: Schema.NullOr(Schema.Array(Schema.String)),
      }),
    }),
  )
  .add(
    HttpApiEndpoint.get("attachmentStream", "/v1/inboxes/:inboxId/messages/:messageId/attachments/:index/stream", {
      params: attachmentParams,
      success: [HttpApiSchema.WithHeaders(HttpApiSchema.StreamUint8Array(), AttachmentHeaders), Partial206],
      error: HttpApiError.NotFound,
    }),
  )
  .add(
    HttpApiEndpoint.get("attachmentRaw", "/v1/inboxes/:inboxId/messages/:messageId/attachments/:index", {
      params: attachmentParams,
      success: [HttpApiSchema.StreamUint8Array(), Partial206],
      error: HttpApiError.NotFound,
    }),
  )
  .add(
    HttpApiEndpoint.post("recordDecision", "/v1/inboxes/:inboxId/messages/:messageId/decisions", {
      params: { inboxId: Schema.String, messageId: Schema.String },
      headers: { "idempotency-key": Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)) },
      payload: Schema.Struct({ summary: Schema.String }),
      success: Schema.Struct({ key: Schema.String, summary: Schema.String }).pipe(HttpApiSchema.status(201)),
    }),
  )
  .add(
    HttpApiEndpoint.post("capitalHeader", "/v1/capital-header", {
      headers: { "Idempotency-Key": Schema.String },
      success: Schema.Struct({ key: Schema.String }),
    }),
  )
  .add(
    HttpApiEndpoint.get("limited", "/v1/limited", { success: Schema.Struct({}), error: TooManyRequests }),
  ) {}

export class ProbeApi extends HttpApi.make("probe").add(Probe) {}

/** The bytes the attachment endpoints serve; in R2 under this key. */
export const ATTACHMENT_KEY = "probe/attachment.bin";

const ProbeLive = (bucket: R2Bucket) =>
  HttpApiBuilder.group(ProbeApi, "probe", (handlers) =>
    handlers
      .handle("listMessages", ({ params, query }) =>
        Effect.succeed({
          inboxId: params.inboxId,
          limit: query.limit ?? null,
          cursor: query.cursor ?? null,
          has_attachments: query.has_attachments ?? null,
          in: query.in ?? null,
        }))
      .handle("attachmentStream", () =>
        Effect.gen(function* () {
          const object = yield* Effect.promise(() => bucket.get(ATTACHMENT_KEY));
          if (object === null) return yield* new HttpApiError.NotFound();
          return HttpApiSchema.withHeaders({
            body: Stream.fromReadableStream({ evaluate: () => object.body, onError: (e) => e }),
            headers: {
              "content-disposition": `attachment; filename="a.bin"`,
              etag: `"${object.etag}"`,
              "x-content-type-options": "nosniff" as const,
              "cache-control": "no-store",
            },
          });
        }))
      .handle("attachmentRaw", () =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const range = request.headers["range"];
          const result = yield* Effect.promise(() =>
            bucket.get(ATTACHMENT_KEY, range === undefined ? {} : { range: new Headers({ range }) })
              .then((o) => ({ ok: true as const, o }), (e: unknown) => ({ ok: false as const, e: String(e) })));
          if (!result.ok) {
            // R2 rejects an unsatisfiable range with an error ending in (10039).
            return HttpServerResponse.raw(new Response(null, {
              status: /10039/.test(result.e) ? 416 : 500,
              headers: { "content-range": "bytes */?", "x-r2-error": result.e.slice(0, 200) },
            }));
          }
          const object = result.o;
          if (object === null || !("body" in object)) return yield* new HttpApiError.NotFound();
          const r = object.range as { offset?: number; length?: number } | undefined;
          const partial = range !== undefined && r !== undefined && (r.offset !== undefined || r.length !== undefined) &&
            !(r.offset === 0 && r.length === object.size);
          const offset = r?.offset ?? 0;
          const length = r?.length ?? object.size - offset;
          const headers = new Headers({
            "content-type": "application/octet-stream",
            "content-disposition": `attachment; filename="a.bin"`,
            "x-content-type-options": "nosniff",
            "cache-control": "no-store",
            "accept-ranges": "bytes",
            etag: `"${object.etag}"`,
          });
          if (partial) headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
          headers.set("x-r2-range", JSON.stringify(object.range ?? null));
          // `?cl` sets Content-Length explicitly (the runtime adds it only on the wire otherwise).
          if (request.url.includes("cl=1")) headers.set("content-length", String(length));
          return HttpServerResponse.raw(new Response(object.body, { status: partial ? 206 : 200, headers }));
        }))
      .handle("recordDecision", ({ headers, payload }) =>
        Effect.succeed({ key: headers["idempotency-key"], summary: payload.summary }))
      .handle("capitalHeader", ({ headers }) => Effect.succeed({ key: headers["Idempotency-Key"] }))
      .handle("limited", () => Effect.fail(new TooManyRequests({}))),
  );

export const makeProbeHandler = (bucket: R2Bucket) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(ProbeApi).pipe(Layer.provide(ProbeLive(bucket)), Layer.provide(HttpServer.layerServices)),
    { disableLogger: true },
  ).handler;

// --- Copied from src/agent-api.ts `handleAgentFetch` (the test checks the copy is verbatim). ---
const RETRY_AFTER_SECONDS = 60;
const CHALLENGE = 'Bearer realm="bnq-agent-inbox", error="invalid_token"';

export const wrapResponse = (response: Response): Response => {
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
