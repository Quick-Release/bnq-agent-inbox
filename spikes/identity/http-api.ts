// Spike 0005, question 2: the shared authenticate() behind Effect HttpApi security.
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";
import { authenticate, hasGrant, type CredentialStore, type Principal } from "./auth.ts";

export class CurrentPrincipal extends Context.Service<CurrentPrincipal, Principal>()("spike/CurrentPrincipal") {}

export class Authorization extends HttpApiMiddleware.Service<Authorization, { provides: CurrentPrincipal }>()(
  "spike/Authorization",
  { error: HttpApiError.Unauthorized, security: { bearer: HttpApiSecurity.bearer } },
) {}

const Inbox = Schema.Struct({ id: Schema.String, principal: Schema.String });

class Inboxes extends HttpApiGroup.make("inboxes")
  .add(
    HttpApiEndpoint.get("getInbox", "/inboxes/:id", {
      params: { id: Schema.String },
      success: Inbox,
      error: HttpApiError.NotFound,
    }),
  )
  .middleware(Authorization) {}

export class Api extends HttpApi.make("agent").add(Inboxes) {}

const InboxesLive = HttpApiBuilder.group(Api, "inboxes", (handlers) =>
  handlers.handle("getInbox", ({ params }) =>
    Effect.gen(function* () {
      const principal = yield* CurrentPrincipal;
      // "Not yours" and "missing" look the same (ADR 0006).
      if (!hasGrant(principal, params.id, "read")) return yield* new HttpApiError.NotFound();
      return { id: params.id, principal: principal.principalId };
    }),
  ),
);

const AuthorizationLive = (store: CredentialStore) =>
  Layer.succeed(Authorization)({
    bearer: (httpEffect, { credential }) =>
      Effect.gen(function* () {
        const result = yield* Effect.promise(() => authenticate(Redacted.value(credential), store));
        if (!result.ok) return yield* new HttpApiError.Unauthorized();
        return yield* Effect.provideService(httpEffect, CurrentPrincipal, result.principal);
      }),
  });

const makeEffectHandler = (store: CredentialStore) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(Api).pipe(
      Layer.provide(InboxesLive),
      Layer.provide(AuthorizationLive(store)),
      Layer.provide(HttpServer.layerServices),
    ),
    { disableLogger: true },
  );

/**
 * Effect's Unauthorized carries no challenge, and a declared error is encoded
 * through its schema (a custom Respondable on it was ignored), so the RFC 6750 challenge is added around the web handler.
 */
export const makeHttpHandler = (store: CredentialStore) => {
  const inner = makeEffectHandler(store);
  return {
    dispose: inner.dispose,
    handler: async (request: Request) => {
      const res = await inner.handler(request);
      if (res.status !== 401 || res.headers.has("www-authenticate")) return res;
      const headers = new Headers(res.headers);
      headers.set("www-authenticate", 'Bearer realm="bnq-agent-inbox", error="invalid_token"');
      return new Response(res.body, { status: 401, headers });
    },
  };
};
