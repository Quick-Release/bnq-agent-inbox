/**
 * The MCP front door, `POST /mcp` on the agent hostname (spec #36, research
 * note `mcp-interface.md`). Stateless `createMcpHandler` from `agents`,
 * serving the MCP 2026-07-28 protocol and 2025 clients on the stateless
 * legacy lane. Tools are the shared operations (`agent-operations.ts`).
 *
 * In order, before the SDK sees the request:
 * 1. the shared gate (`agent-gate.ts`): same `401`/`429` bytes as `/v1`;
 * 2. a bounded body read: over `MAX_REQUEST_BYTES` is `413`;
 * 3. a JSON-RPC batch (array body) is `400`: the 2025 lane would otherwise
 *    run every call in it for one charge (spike 0006);
 * 4. one charge to the read binding per accepted POST.
 *
 * The SDK then enforces the hostname (`AGENT_HOSTNAME`), refuses any browser
 * `Origin`, and sends no CORS headers. Tool-list change notifications are off,
 * so `subscriptions/listen` closes at once instead of holding a request open.
 */
import { McpServer, ProtocolError, ProtocolErrorCode, type AuthInfo, type CallToolResult } from "@modelcontextprotocol/server";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { Effect, Exit, Schema } from "effect";
import { authenticateRequest, bearerCredential, chargePrincipal, gateFailureResponse, tooManyRequestsResponse } from "./agent-gate.ts";
import { AGENT_OPERATIONS, type AgentFailure, type AnyAgentOperation } from "./agent-operations.ts";
import type { AgentPrincipal } from "./authenticate.ts";
import type { Env } from "./env.ts";
import { log } from "./log.ts";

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

const registerOperation = (server: McpServer, operation: AnyAgentOperation, principal: AgentPrincipal, env: Env) =>
  server.registerTool(
    operation.name,
    {
      description: operation.description,
      inputSchema: toMcpSchema(operation.input),
      outputSchema: toMcpSchema(operation.output),
      annotations: { ...operation.annotations },
    },
    async (input: unknown) => {
      const exit = await Effect.runPromiseExit(operation.run(input, { principal, env }));
      if (Exit.isSuccess(exit)) return structured(exit.value);
      const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
      if (failure !== undefined) return toolError(failure.error as AgentFailure);
      // A defect: the SDK answers a generic internal error and never echoes it.
      throw new Error(`${operation.name} failed`);
    },
  );

type StoredHandler = (request: unknown, ctx: unknown) => Promise<CallToolResult>;

/**
 * The SDK answers an unknown tool with `Tool <name> not found`, echoing the
 * caller's text. Wrap its `tools/call` handler so any name this principal was
 * not given (unknown, or an act tool without an act grant) gets one fixed
 * error instead. `_getRequestHandler` is the SDK's protected accessor for
 * this kind of wrapping; the tool tests catch an upgrade that moves it.
 */
const refuseUnknownTools = (server: McpServer, names: ReadonlySet<string>) => {
  const protocol = server.server as unknown as { _getRequestHandler(method: string): StoredHandler | undefined };
  const callTool = protocol._getRequestHandler("tools/call");
  if (callTool === undefined) throw new Error("MCP server has no tools/call handler");
  server.server.removeRequestHandler("tools/call");
  server.server.setRequestHandler("tools/call", (request, ctx) => {
    if (!names.has(request.params.name)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown tool");
    return callTool(request, ctx);
  });
};

const principalOf = (authInfo: AuthInfo | undefined): AgentPrincipal => {
  const principal = authInfo?.extra?.["principal"] as AgentPrincipal | undefined;
  if (principal === undefined) throw new Error("MCP factory reached without a principal");
  return principal;
};

const makeHandler = (env: Env) =>
  createMcpHandler(
    ({ authInfo }) => {
      const principal = principalOf(authInfo);
      const server = new McpServer(SERVER_INFO, { capabilities: { tools: { listChanged: false } } });
      const canAct = principal.grants.some((grant) => grant.scopes.includes("act"));
      const tools = AGENT_OPERATIONS.filter((operation) => operation.scope !== "act" || canAct);
      for (const operation of tools) registerOperation(server, operation, principal, env);
      refuseUnknownTools(server, new Set(tools.map((operation) => operation.name)));
      return server;
    },
    {
      route: MCP_PATH,
      legacy: "stateless",
      allowedHostnames: [env.AGENT_HOSTNAME],
      allowedOriginHostnames: [],
      corsOptions: false,
      maxRequestBodySize: MAX_REQUEST_BYTES,
      onerror: (error) => log("mcp_error", { name: error.name }),
    },
  );

/** One handler per isolate and environment. */
const handlers = new WeakMap<Env, StatelessMcpHandler>();

const handlerFor = (env: Env) => {
  let handler = handlers.get(env);
  if (handler === undefined) {
    handler = makeHandler(env);
    handlers.set(env, handler);
  }
  return handler;
};

const jsonRpcError = (status: number, code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status });

/** The body as text, or `undefined` when it is over `limit` bytes. Reads no further than the limit. */
const readBounded = async (request: Request, limit: number): Promise<string | undefined> => {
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
  const { principal } = gate;

  let forwarded = request;
  if (request.method === "POST") {
    const body = await readBounded(request, MAX_REQUEST_BYTES);
    if (body === undefined) return jsonRpcError(413, -32600, "Request body too large");
    if (isBatch(body)) return jsonRpcError(400, -32600, "JSON-RPC batches are not supported");
    if (!(await chargePrincipal(env.AGENT_READ_LIMIT, principal))) return tooManyRequestsResponse();
    forwarded = new Request(request.url, { method: request.method, headers: request.headers, body });
  }

  const authInfo: AuthInfo = {
    token: bearerCredential(authorization),
    clientId: principal.principalId,
    scopes: [],
    extra: { principal },
  };
  return handlerFor(env).fetch(forwarded, { authInfo });
};
