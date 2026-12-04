/**
 * The agent HTTP API (ADR 0006): an Effect `HttpApi` behind a bearer security
 * middleware that calls the shared `authenticate()` and provides the
 * principal to handlers. The principal comes only from the credential, never
 * from the request body or query. Shape from spike 0005
 * (`spikes/identity/http-api.ts`).
 *
 * Limits: failed authentications are counted per client IP, and an IP over
 * that limit is refused before any D1 read. Each endpoint charges its read
 * or act budget per principal. Over a limit: `429` with `Retry-After`.
 */
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiError from "effect/http-api/HttpApiError";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";
import * as SqlClient from "effect/sql/SqlClient";
import { authenticate, type AgentPrincipal } from "./authenticate.ts";
import { ControlLayer } from "./control.ts";
import type { Env } from "./env.ts";
import { log } from "./log.ts";

/** Every rate-limit window is 60 s, so this is never too short (research note §6). */
const RETRY_AFTER_SECONDS = 60;
const CHALLENGE = 'Bearer realm="bnq-agent-inbox", error="invalid_token"';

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

const GrantScope = Schema.Literals(["read", "act"]);

const AgentInbox = Schema.Struct({
  id: Schema.String,
  address: Schema.String,
  purpose: Schema.String,
  status: Schema.Literals(["active", "paused"]),
  scopes: Schema.Array(GrantScope),
});

class Inboxes extends HttpApiGroup.make("inboxes")
  .add(
    HttpApiEndpoint.get("listInboxes", "/v1/inboxes", {
      success: Schema.Struct({ inboxes: Schema.Array(AgentInbox) }),
      error: TooManyRequests,
    }),
  )
  .middleware(Authorization) {}

export class AgentApi extends HttpApi.make("agent").add(Inboxes) {}

interface GrantedInboxRow {
  readonly id: string;
  readonly local_part: string;
  readonly purpose: string;
  readonly status: "active" | "paused";
}

/**
 * Address, purpose and status of the inboxes the principal's grants reach.
 * The grants come from `authenticate()`, which already left out deleted and
 * half-created inboxes; the same conditions are repeated here in case one
 * was deleted in between.
 */
const grantedInboxes = (principal: AgentPrincipal) =>
  Effect.gen(function* () {
    if (principal.grants.length === 0) return [];
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<GrantedInboxRow>`SELECT i.id, a.local_part, i.purpose, i.status
      FROM inboxes i JOIN addresses a ON a.inbox_id = i.id
      WHERE ${sql.in("i.id", principal.grants.map((grant) => grant.inboxId))}
        AND i.organization_id = ${principal.organizationId}
        AND i.provisioned_at IS NOT NULL AND i.status != 'deleted'
      ORDER BY i.created_at, i.id`;
  });

/** Charges one request to the principal's budget; `429` when it is spent. */
const charge = (limiter: RateLimit, principal: AgentPrincipal) =>
  Effect.gen(function* () {
    const { success } = yield* Effect.promise(() => limiter.limit({ key: principal.principalId }));
    if (!success) return yield* new TooManyRequests({});
  });

const InboxesLive = (env: Env) =>
  HttpApiBuilder.group(AgentApi, "inboxes", (handlers) =>
    handlers.handle("listInboxes", () =>
      Effect.gen(function* () {
        const principal = yield* CurrentPrincipal;
        yield* charge(env.AGENT_READ_LIMIT, principal);
        const rows = yield* grantedInboxes(principal).pipe(Effect.provide(ControlLayer(env.CONTROL)), Effect.orDie);
        const scopes = new Map(principal.grants.map((grant) => [grant.inboxId, grant.scopes]));
        return {
          inboxes: rows.map((row) => ({
            id: row.id,
            address: `${row.local_part}@${env.MAIL_DOMAIN}`,
            purpose: row.purpose,
            status: row.status,
            scopes: scopes.get(row.id) ?? [],
          })),
        };
      })),
  );

/**
 * Client IPs over the failed-authentication limit, until when. The Rate
 * Limiting binding cannot be read without counting a request, so this is
 * what lets a blocked IP be refused before D1. Per isolate, like the
 * binding's own per-location counts it follows. Not a credential cache:
 * a token's validity is always read from D1.
 */
const blockedUntil = new Map<string, number>();
const MAX_BLOCKED = 10_000;

const isBlocked = (ip: string, now: number) => {
  const until = blockedUntil.get(ip);
  if (until === undefined) return false;
  if (until > now) return true;
  blockedUntil.delete(ip);
  return false;
};

const block = (ip: string, now: number) => {
  if (blockedUntil.size >= MAX_BLOCKED) {
    for (const [key, until] of blockedUntil) if (until <= now) blockedUntil.delete(key);
    // Evict the oldest blocks, never all of them: a clear would let an
    // attacker rotating addresses wipe its own blocks.
    for (const key of blockedUntil.keys()) {
      if (blockedUntil.size < MAX_BLOCKED) break;
      blockedUntil.delete(key);
    }
  }
  blockedUntil.delete(ip);
  blockedUntil.set(ip, now + RETRY_AFTER_SECONDS * 1000);
};

const AuthorizationLive = (env: Env) =>
  Layer.succeed(Authorization)({
    bearer: (httpEffect, { credential }) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const ctx = yield* Effect.serviceOption(RequestContext).pipe(
          Effect.flatMap((option) => option._tag === "Some" ? Effect.succeed(option.value) : Effect.die("agent API called without its ExecutionContext")),
        );
        // Cloudflare sets this on every request from the internet. Without it
        // (only internal callers) there is no address to count failures
        // against, and one shared bucket would let one caller lock out all.
        const ip = request.headers["cf-connecting-ip"];
        const now = Date.now();
        if (ip !== undefined && isBlocked(ip, now)) return yield* new TooManyRequests({});

        const result = yield* Effect.promise(() =>
          authenticate(env.CONTROL, Redacted.value(credential), {
            now,
            lastUsedWriteIntervalMs: env.IDENTITY_LIMITS.lastUsedWriteIntervalSeconds * 1000,
            background: (promise) => ctx.waitUntil(promise),
          }),
        );
        if (!result.ok) {
          log("agent_auth_failed", { reason: result.reason });
          if (ip === undefined) return yield* new HttpApiError.Unauthorized();
          const { success } = yield* Effect.promise(() => env.AUTH_FAIL_LIMIT.limit({ key: ip }));
          if (!success) {
            block(ip, now);
            return yield* new TooManyRequests({});
          }
          return yield* new HttpApiError.Unauthorized();
        }
        return yield* Effect.provideService(httpEffect, CurrentPrincipal, result.principal);
      }),
  });

const makeHandler = (env: Env) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(AgentApi).pipe(
      Layer.provide(InboxesLive(env)),
      Layer.provide(AuthorizationLive(env)),
      Layer.provide(HttpServer.layerServices),
    ),
    { disableLogger: true },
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
