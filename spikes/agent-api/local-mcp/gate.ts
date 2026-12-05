/**
 * Spike 0006, question 6: one request-level gate in front of both front
 * doors. `authenticateRequest` is the factoring the MCP note (§3.4, §5)
 * proposes for `src/agent-api.ts`'s bearer middleware: the same IP block
 * list, the same `authenticate()`, the same `401` and `429`. It is a copy
 * here, because the spike changes no product code; the logic is the
 * middleware's, line for line, minus Effect.
 *
 * `/v1/...` goes through the gate and then to the real `handleAgentFetch`
 * (which authenticates and charges again: a probe artefact, not the design).
 * `/mcp` goes through the gate, refuses an array body, charges the read
 * budget once, and then calls `createMcpHandler`'s `fetch` with the principal
 * in `authInfo.extra`.
 */
import { handleAgentFetch } from "../../../src/agent-api.ts";
import { authenticate, type AgentPrincipal } from "../../../src/authenticate.ts";
import type { Env } from "../../../src/env.ts";

export const RETRY_AFTER_SECONDS = 60;
export const CHALLENGE = 'Bearer realm="bnq-agent-inbox", error="invalid_token"';

const blockedUntil = new Map<string, number>();

const isBlocked = (ip: string, now: number) => {
  const until = blockedUntil.get(ip);
  if (until === undefined) return false;
  if (until > now) return true;
  blockedUntil.delete(ip);
  return false;
};

/**
 * Same bytes as `handleAgentFetch`'s answers: Effect encodes its declared
 * errors as `{"_tag":…}` JSON. The test compares these with the real `/v1`
 * responses rather than trusting this comment.
 */
const tagged = (status: number, tag: string, headers: Record<string, string>) => {
  const body = JSON.stringify({ _tag: tag });
  // Effect sets Content-Length itself; set it too so the header lists match.
  return new Response(body, {
    status,
    headers: { "content-length": String(new TextEncoder().encode(body).byteLength), "content-type": "application/json", ...headers },
  });
};
export const unauthorized = () => tagged(401, "Unauthorized", { "www-authenticate": CHALLENGE });
export const tooMany = () => tagged(429, "TooManyRequests", { "retry-after": String(RETRY_AFTER_SECONDS) });

/** RFC 6750 bearer from `Authorization`; the HttpApi security accepts only `Bearer `. */
const bearerToken = (request: Request) => {
  const header = request.headers.get("authorization");
  if (header === null || !header.startsWith("Bearer ")) return "";
  return header.slice("Bearer ".length);
};

export type GateResult = { readonly principal: AgentPrincipal } | Response;

export const authenticateRequest = async (request: Request, env: Env, ctx: ExecutionContext): Promise<GateResult> => {
  const ip = request.headers.get("cf-connecting-ip") ?? undefined;
  const now = Date.now();
  if (ip !== undefined && isBlocked(ip, now)) return tooMany();
  const result = await authenticate(env.CONTROL, bearerToken(request), {
    now,
    lastUsedWriteIntervalMs: env.IDENTITY_LIMITS.lastUsedWriteIntervalSeconds * 1000,
    background: (promise) => ctx.waitUntil(promise),
  });
  if (result.ok) return { principal: result.principal };
  if (ip === undefined) return unauthorized();
  const { success } = await env.AUTH_FAIL_LIMIT.limit({ key: ip });
  if (!success) {
    blockedUntil.set(ip, now + RETRY_AFTER_SECONDS * 1000);
    return tooMany();
  }
  return unauthorized();
};

/** The JSON-RPC shape of the gate's own `400` for a batch. Not an SDK error code. */
const batchRefused = () =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Bad Request: JSON-RPC batches are not supported" } },
    { status: 400 },
  );

export interface McpHandler {
  fetch(request: Request, options?: { authInfo?: { token: string; clientId: string; scopes: string[]; extra?: Record<string, unknown> } }): Promise<Response>;
}

/** The `/mcp` front door: gate, batch refusal, one read charge, then the handler. */
export const mcpFetch = async (handler: McpHandler, request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
  const gated = await authenticateRequest(request, env, ctx);
  if (gated instanceof Response) return gated;
  if (request.method === "POST") {
    // Parse a clone: the handler reads the body itself. Unparseable bodies go
    // through to the SDK, which answers its own `-32700`.
    let body: unknown;
    try {
      body = await request.clone().json();
    } catch {
      body = undefined;
    }
    if (Array.isArray(body)) return batchRefused();
  }
  const { success } = await env.AGENT_READ_LIMIT.limit({ key: gated.principal.principalId });
  if (!success) return tooMany();
  const token = bearerToken(request);
  return handler.fetch(request, {
    authInfo: { token, clientId: gated.principal.principalId, scopes: [], extra: { principal: gated.principal } },
  });
};

/** The Worker `fetch` the spike would install: `/mcp` first, everything else to the HTTP API. */
export const frontDoor = (handler: McpHandler) => async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
  if (new URL(request.url).pathname === "/mcp") return mcpFetch(handler, request, env, ctx);
  const gated = await authenticateRequest(request, env, ctx);
  if (gated instanceof Response) return gated;
  return handleAgentFetch(request, env, ctx);
};
