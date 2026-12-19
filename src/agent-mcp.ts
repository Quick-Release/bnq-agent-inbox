/**
 * The MCP front door, `POST /mcp` on the agent hostname (spec #36, research
 * note `mcp-interface.md`). Stateless `createMcpHandler` from `agents`,
 * serving the MCP 2026-07-28 protocol and 2025 clients on the stateless
 * legacy lane. Tools are the shared operations (`agent-operations.ts`).
 *
 * In order, before the SDK sees the request:
 * 1. the shared gate (`agent-gate.ts`): same `401`/`429` bytes as `/v1`;
 * 2. the SDK's own hostname (`AGENT_HOSTNAME`) and browser `Origin` checks,
 *    run here so a refused request costs no read unit (the SDK repeats them);
 * 3. a bounded body read: over `MAX_REQUEST_BYTES` is `413`;
 * 4. a JSON-RPC batch (array body) is `400`: the 2025 lane would otherwise
 *    run every call in it for one charge (spike 0006);
 * 5. one charge to the read binding per accepted POST.
 *
 * The SDK sends no CORS headers. Tool-list change notifications are off, so
 * `subscriptions/listen` closes at once instead of holding a request open.
 *
 * Tool arguments are decoded here, not by the SDK, whose validation message
 * quotes the caller's values: any mismatch is the fixed `invalid_input`.
 */
import {
  hostHeaderValidationResponse,
  McpServer,
  originValidationResponse,
  ProtocolError,
  ProtocolErrorCode,
  type AuthInfo,
  type CallToolResult,
} from "@modelcontextprotocol/server";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { Effect, Exit, Schema } from "effect";
import { authenticateRequest, bearerCredential, chargePrincipal, gateFailureResponse, tooManyRequestsResponse } from "./agent-gate.ts";
import { InvalidInput } from "./agent-failures.ts";
import { AGENT_OPERATIONS, type AgentFailure, type AnyAgentOperation } from "./agent-operations.ts";
import type { AgentPrincipal } from "./authenticate.ts";
import type { Env } from "./env.ts";
import { log, logApiDefect } from "./log.ts";

export const MCP_PATH = "/mcp";

/** Every tool input is small; the largest planned is a decision (4 KiB summary, 16 KiB data). */
export const MAX_REQUEST_BYTES = 64 * 1024;

const SERVER_INFO = { name: "bnq-agent-inbox", version: "1.0.0" };

/**
 * Both Standard Schema adapters, in this order: the SDK needs `validate`
 * and `jsonSchema` (spike 0006, question 6).
 */
export const toMcpSchema = <S extends Schema.Decoder<unknown>>(schema: S) =>
  Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));

/**
 * The input schema as the SDK sees it: the same JSON Schema in `tools/list`,
 * but a `validate` that accepts anything, so the SDK never builds its
 * diagnostic text. The handler decodes the arguments itself.
 */
const advertisedInput = <S extends Schema.Decoder<unknown>>(schema: S) => {
  const standard = toMcpSchema(schema);
  return { "~standard": { ...standard["~standard"], validate: (value: unknown) => ({ value }) } } as typeof standard;
};

/** Structured content and the same JSON as one text block, for older clients. */
const structured = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value as Record<string, unknown>,
});

/**
 * A fixed error code, never argument or stored text, plus the failure's own
 * numeric or enum fields (a version mismatch's current state and version, a
 * daily budget's retry interval), as the HTTP body carries them.
 */
export const toolError = (failure: AgentFailure): CallToolResult => {
  const details = Object.fromEntries(Object.entries(failure).filter(([key, value]) =>
    key !== "_tag" && key !== "code" && (typeof value === "number" || typeof value === "string")));
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: failure.code, ...details }) }],
  };
};

const registerOperation = (server: McpServer, operation: AnyAgentOperation, principal: AgentPrincipal, env: Env, oauth: boolean) =>
  server.registerTool(
    operation.name,
    {
      description: operation.description,
      inputSchema: advertisedInput(operation.input),
      outputSchema: toMcpSchema(operation.output),
      annotations: { ...operation.annotations },
      ...(oauth ? { _meta: { securitySchemes: [{ type: "oauth2", scopes: [DOT_SCOPE] }] } } : {}),
    },
    async (args: unknown) => {
      const decoded = decodeInput(operation)(args);
      if (Exit.isFailure(decoded)) return toolError(new InvalidInput());
      const exit = await Effect.runPromiseExit(operation.run(decoded.value, { principal, env }));
      if (Exit.isSuccess(exit)) return structured(exit.value);
      const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
      if (failure !== undefined) return toolError(failure.error as AgentFailure);
      // A defect: the SDK answers a generic internal error and never echoes it.
      logApiDefect("mcp", exit.cause);
      throw new Error(`${operation.name} failed`);
    },
  );

const decoders = new WeakMap<AnyAgentOperation, (input: unknown) => Exit.Exit<unknown, unknown>>();

/** The operation's input decoder (`Exit`), built once per operation. */
const decodeInput = (operation: AnyAgentOperation) => {
  let decode = decoders.get(operation);
  if (decode === undefined) {
    decode = Schema.decodeUnknownExit(operation.input) as (input: unknown) => Exit.Exit<unknown, unknown>;
    decoders.set(operation, decode);
  }
  return decode;
};

type StoredHandler = (request: unknown, ctx: unknown) => Promise<unknown>;

/** The SDK's handler for `method`. `_getRequestHandler` is its protected accessor for wrapping; the tool tests catch an upgrade that moves it. */
const takeHandler = (server: McpServer, method: "tools/call" | "tools/list") => {
  const protocol = server.server as unknown as { _getRequestHandler(method: string): StoredHandler | undefined };
  const handler = protocol._getRequestHandler(method);
  if (handler === undefined) throw new Error(`MCP server has no ${method} handler`);
  server.server.removeRequestHandler(method);
  return handler;
};

/**
 * Every operation is registered, act tools too, so a known act tool called
 * without an act grant answers what HTTP does (`insufficient_scope`, or
 * `not_found` without a read grant). Two wraps around the SDK's handlers:
 * - `tools/list` shows only `listed` (act and delete tools only to a
 *   principal with a grant of that scope somewhere);
 * - `tools/call` answers a name that is no tool at all with one fixed error:
 *   the SDK's `Tool <name> not found` would echo the caller's text.
 */
const wrapToolHandlers = (server: McpServer, known: ReadonlySet<string>, listed: ReadonlySet<string>) => {
  const callTool = takeHandler(server, "tools/call");
  server.server.setRequestHandler("tools/call", (request, ctx) => {
    if (typeof request.params?.name !== "string" || !known.has(request.params.name)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown tool");
    return callTool(request, ctx) as Promise<CallToolResult>;
  });
  const listTools = takeHandler(server, "tools/list");
  server.server.setRequestHandler("tools/list", async (request, ctx) => {
    const result = await listTools(request, ctx) as { tools: ReadonlyArray<{ name: string }> };
    return { ...result, tools: result.tools.filter((tool) => listed.has(tool.name)) } as never;
  });
};

const principalOf = (authInfo: AuthInfo | undefined): AgentPrincipal => {
  const principal = authInfo?.extra?.["principal"] as AgentPrincipal | undefined;
  if (principal === undefined) throw new Error("MCP factory reached without a principal");
  return principal;
};

export const DOT_PATH = "/dot/mcp";
export const DOT_SCOPE = "inboxes:read";
const dotTools = new Set(["list_inboxes", "get_inbox", "messages_since", "get_message"]);

const makeHandler = (env: Env, oauth: boolean) =>
  createMcpHandler(
    ({ authInfo }) => {
      const principal = principalOf(authInfo);
      const server = new McpServer(SERVER_INFO, { capabilities: { tools: { listChanged: false } } });
      const holds = (scope: string) => principal.grants.some((grant) => (grant.scopes as ReadonlyArray<string>).includes(scope));
      const operations = oauth ? AGENT_OPERATIONS.filter(op => op.scope === "read" && dotTools.has(op.name)) : AGENT_OPERATIONS;
      for (const operation of operations) registerOperation(server, operation, principal, env, oauth);
      const listed = operations.filter((operation) => operation.scope === "read" || holds(operation.scope));
      wrapToolHandlers(server, new Set(operations.map(({ name }) => name)), new Set(listed.map(({ name }) => name)));
      return server;
    },
    {
      route: oauth ? DOT_PATH : MCP_PATH,
      legacy: "stateless",
      allowedHostnames: [env.AGENT_HOSTNAME],
      allowedOriginHostnames: [],
      corsOptions: false,
      maxRequestBodySize: MAX_REQUEST_BYTES,
      onerror: (error) => log("info", "mcp_error", { name: error.name }),
    },
  );

/** One handler per isolate and environment. */
const handlers = new WeakMap<Env, StatelessMcpHandler>();

const dotHandlers = new WeakMap<Env, StatelessMcpHandler>();

const handlerFor = (env: Env, oauth: boolean) => {
  const cache = oauth ? dotHandlers : handlers;
  let handler = cache.get(env);
  if (handler === undefined) {
    handler = makeHandler(env, oauth);
    cache.set(env, handler);
  }
  return handler;
};

const jsonRpcError = (status: number, code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status });

/** The body as text, or `undefined` when it is over `limit` bytes. Reads no further than the limit. */
export const readBounded = async (request: Request, limit: number): Promise<string | undefined> => {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limit) return undefined;
  if (request.body === null) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
};

const isBatch = (text: string) => {
  try {
    return Array.isArray(JSON.parse(text));
  } catch {
    // Unparseable: the SDK answers its own parse error.
    return false;
  }
};

export const handleMcpFetch = async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
  const authorization = request.headers.get("authorization");
  const gate = await authenticateRequest({ authorization, clientIp: request.headers.get("cf-connecting-ip") }, env, ctx);
  if (!gate.ok) return gateFailureResponse(gate.failure);
  return serveMcp(request, env, gate.principal, false);
};

export const serveMcp = async (request: Request, env: Env, principal: AgentPrincipal, oauth: boolean) => {
  const authorization = request.headers.get("authorization");
  const refused = hostHeaderValidationResponse(request, [env.AGENT_HOSTNAME]) ?? originValidationResponse(request, []);
  if (refused !== undefined) return refused;

  let forwarded = request;
  if (request.method === "POST") {
    const body = await readBounded(request, MAX_REQUEST_BYTES);
    if (body === undefined) return jsonRpcError(413, -32600, "Request body too large");
    if (isBatch(body)) return jsonRpcError(400, -32600, "JSON-RPC batches are not supported");
    if (!(await chargePrincipal(env.AGENT_READ_LIMIT, principal, "read_rate"))) return tooManyRequestsResponse();
    forwarded = new Request(request.url, { method: request.method, headers: request.headers, body });
  }

  const authInfo: AuthInfo = {
    token: bearerCredential(authorization),
    clientId: principal.principalId,
    scopes: oauth ? [DOT_SCOPE] : [],
    extra: { principal },
  };
  return handlerFor(env, oauth).fetch(forwarded, { authInfo });
};
