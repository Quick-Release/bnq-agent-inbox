/**
 * The one request authentication gate in front of both agent front doors,
 * the HTTP API (`/v1`) and MCP (`/mcp`) (ADR 0006, spec #36). Each request
 * reads D1 through `authenticate()`, so a revocation or grant change takes
 * effect on the next request. Failed authentications are counted per client
 * IP, and an IP over that limit is refused before any D1 read.
 *
 * Both doors answer a failure with the same bytes: the HTTP API through its
 * declared Effect errors, MCP through `gateFailureResponse`, which reproduces
 * Effect's encoding (spike 0006, question 6).
 */
import { authenticate, type AgentPrincipal } from "./authenticate.ts";
import type { Env } from "./env.ts";
import { type AgentRefusalKind, log } from "./log.ts";

/** Every rate-limit window is 60 s, so this is never too short (research note §6). */
export const RETRY_AFTER_SECONDS = 60;
export const CHALLENGE = 'Bearer realm="bnq-agent-inbox", error="invalid_token"';

export type GateFailure = "unauthorized" | "too_many_requests";

export type GateResult =
  | { readonly ok: true; readonly principal: AgentPrincipal }
  | { readonly ok: false; readonly failure: GateFailure };

/**
 * The bearer credential of an `Authorization` header, parsed as Effect's
 * `HttpApiSecurity.bearer` does (RFC 9110 §11.1: case-insensitive scheme,
 * then one or more spaces). Empty when there is none.
 */
export const bearerCredential = (authorization: string | null | undefined): string => {
  const scheme = "bearer";
  if (
    authorization === null || authorization === undefined || authorization.length <= scheme.length ||
    authorization.charCodeAt(scheme.length) !== 32 || authorization.slice(0, scheme.length).toLowerCase() !== scheme
  ) return "";
  let start = scheme.length + 1;
  while (authorization.charCodeAt(start) === 32) start++;
  return authorization.slice(start);
};

/**
 * Client IPs over the failed-authentication limit, until when. The Rate
 * Limiting binding cannot be read without counting a request, so this is
 * what lets a blocked IP be refused before D1. Per isolate, like the
 * binding's own per-location counts it follows. Not a credential cache:
 * a token's validity is always read from D1. One list for both doors.
 */
const blockedUntil = new Map<string, number>();
const MAX_BLOCKED = 10_000;

export const isBlocked = (ip: string, now: number) => {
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

export interface GateInput {
  /** The `Authorization` header as sent. */
  readonly authorization: string | null | undefined;
  /**
   * `CF-Connecting-IP`. Cloudflare sets it on every request from the
   * internet. Without it (only internal callers) there is no address to
   * count failures against, and one shared bucket would let one caller lock
   * out all, so such failures are never counted.
   */
  readonly clientIp: string | null | undefined;
}

export const authenticateRequest = async (input: GateInput, env: Env, ctx: ExecutionContext): Promise<GateResult> => {
  const ip = input.clientIp ?? undefined;
  const now = Date.now();
  if (ip !== undefined && isBlocked(ip, now)) return { ok: false, failure: "too_many_requests" };

  const result = await authenticate(env.CONTROL, bearerCredential(input.authorization), {
    now,
    lastUsedWriteIntervalMs: env.IDENTITY_LIMITS.lastUsedWriteIntervalSeconds * 1000,
    background: (promise) => ctx.waitUntil(promise),
  });
  if (result.ok) return { ok: true, principal: result.principal };

  log("warn", "agent_auth_failed", result.reason === "expired" || result.reason === "revoked"
    ? { reason: result.reason, keyId: result.keyId }
    : { reason: result.reason });
  if (ip === undefined) return { ok: false, failure: "unauthorized" };
  return { ok: false, failure: await failedAuthBlocked(env, ip, now) ? "too_many_requests" : "unauthorized" };
};

export const failedAuthBlocked = async (env: Env, ip: string, now: number): Promise<boolean> => {
  const { success } = await env.AUTH_FAIL_LIMIT.limit({ key: ip });
  if (!success) {
    block(ip, now);
    log("warn", "agent_auth_blocked", { retryAfterSeconds: RETRY_AFTER_SECONDS });
    return true;
  }
  return false;
};

/**
 * Charges one request to the principal's budget on a Rate Limiting binding;
 * a refusal is logged as `agent_refused` with `kind`.
 */
export const chargePrincipal = async (
  limiter: RateLimit,
  principal: AgentPrincipal,
  kind: Exclude<AgentRefusalKind, "daily_budget">,
): Promise<boolean> => {
  const { success } = await limiter.limit({ key: principal.principalId });
  if (!success) log("warn", "agent_refused", { principalId: principal.principalId, kind });
  return success;
};

/**
 * Effect's encoding of a declared `HttpApi` error (`{"_tag":…}` JSON with an
 * explicit `Content-Length`), plus the headers `handleAgentFetch` adds.
 * Byte-for-byte the HTTP API's answers; `test/agent-mcp.test.ts` compares them.
 */
const tagged = (status: number, tag: string, headers: Record<string, string>) => {
  const body = JSON.stringify({ _tag: tag });
  return new Response(body, {
    status,
    headers: { "content-length": String(new TextEncoder().encode(body).byteLength), "content-type": "application/json", ...headers },
  });
};

export const unauthorizedResponse = () => tagged(401, "Unauthorized", { "www-authenticate": CHALLENGE });
export const tooManyRequestsResponse = () => tagged(429, "TooManyRequests", { "retry-after": String(RETRY_AFTER_SECONDS) });

export const gateFailureResponse = (failure: GateFailure) =>
  failure === "unauthorized" ? unauthorizedResponse() : tooManyRequestsResponse();
