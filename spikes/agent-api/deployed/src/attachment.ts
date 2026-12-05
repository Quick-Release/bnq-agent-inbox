/**
 * Spike 0006 question 9: an attachment download through an Effect `HttpApi`
 * endpoint that returns `HttpServerResponse.raw(new Response(r2Body))`, the
 * "raw Response path" R7 recommends. Auth is the product's `authenticate()`.
 * A single `Range` is passed to R2; R2's unsatisfiable-range error (10039)
 * becomes `416`.
 */
import { Effect, Layer, Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import { authenticate } from "../../../../src/authenticate.ts";
import { CHALLENGE, inboxes, type Env } from "./env.ts";

class Attachments extends HttpApiGroup.make("attachments").add(
  HttpApiEndpoint.get("getAttachment", "/v1/inboxes/:inboxId/messages/:messageId/attachments/:index", {
    params: Schema.Struct({ inboxId: Schema.String, messageId: Schema.String, index: Schema.NumberFromString }),
  }),
) {}

class ProbeApi extends HttpApi.make("probe").add(Attachments) {}

/** One response with the R2 body as is; only the headers we set. */
export const attachmentResponse = async (env: Env, request: Request, inboxId: string, messageId: string, index: number): Promise<Response> => {
  const meta = await inboxes(env).getByName(inboxId).attachment(messageId, index);
  if (meta === undefined) return new Response("not found", { status: 404 });
  const hasRange = request.headers.has("range");
  let object: R2ObjectBody | null;
  try {
    object = await env.MAIL.get(meta.r2_key, hasRange ? { range: request.headers } : {});
  } catch (error) {
    if (String(error).includes("10039")) {
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${meta.size}` } });
    }
    throw error;
  }
  if (object === null) return new Response("not found", { status: 404 });
  const headers = new Headers({
    "content-type": meta.declared_type,
    "content-disposition": `attachment; filename="${meta.filename}"`,
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
    etag: object.httpEtag,
  });
  const range = object.range as { offset?: number; length?: number; suffix?: number } | undefined;
  if (hasRange && range !== undefined) {
    const start = range.suffix !== undefined ? object.size - range.suffix : (range.offset ?? 0);
    const length = range.suffix ?? range.length ?? object.size - start;
    headers.set("content-range", `bytes ${start}-${start + length - 1}/${object.size}`);
    headers.set("content-length", String(length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("content-length", String(object.size));
  return new Response(object.body, { status: 200, headers });
};

const makeHandler = (env: Env) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(ProbeApi).pipe(
      Layer.provide(
        HttpApiBuilder.group(ProbeApi, "attachments", (handlers) =>
          handlers.handleRaw("getAttachment", ({ params }) =>
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest;
              const web = (request as unknown as { source: Request }).source;
              const header = web.headers.get("authorization") ?? "";
              const token = /^bearer /i.test(header) ? header.slice(7).trim() : "";
              const result = yield* Effect.promise(() =>
                authenticate(env.CONTROL, token, { now: Date.now(), lastUsedWriteIntervalMs: 300_000, background: () => undefined }));
              if (!result.ok) {
                return HttpServerResponse.text("unauthorized", { status: 401, headers: { "www-authenticate": CHALLENGE } });
              }
              if (!result.principal.grants.some((g) => g.inboxId === params.inboxId)) return HttpServerResponse.text("not found", { status: 404 });
              const response = yield* Effect.promise(() => attachmentResponse(env, web, params.inboxId, params.messageId, params.index));
              return HttpServerResponse.raw(response);
            }))),
      ),
      Layer.provide(HttpServer.layerServices),
    ),
    { disableLogger: true },
  ).handler;

let handler: ReturnType<typeof makeHandler> | undefined;

export const handleAttachmentApi = (request: Request, env: Env) => {
  handler ??= makeHandler(env);
  return handler(request);
};
