/**
 * Spike 0006 question 13: `/mcp` behind our own gate (R9 §2: not the SDK's
 * `requireBearerAuth`), `createMcpHandler` from `agents` 0.34.1, stateless.
 * The gate: probe flags (forced 401 / 401 with `resource_metadata` / 429),
 * the product's `authenticate()` on D1, the read budget once per POST, `400`
 * for a JSON array body. Tools are registered per principal; act tools only
 * when the principal holds `act` somewhere.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { authenticate, type AgentPrincipal } from "../../../../src/authenticate.ts";
import { CHALLENGE, inboxes, json, type Env } from "./env.ts";

export interface RequestLog {
  auth?: string;
  era?: string;
  tool?: string;
  alsOk?: boolean;
  principalId?: string;
}

interface Store {
  readonly principal: AgentPrincipal;
  readonly log: RequestLog;
}

const als = new AsyncLocalStorage<Store>();

const NOT_FOUND = { isError: true, content: [{ type: "text" as const, text: "inbox or message not found" }] };

const hasScope = (principal: AgentPrincipal, inboxId: string, scope: "read" | "act") =>
  principal.grants.some((grant) => grant.inboxId === inboxId && grant.scopes.includes(scope));

/** Each term quoted, so the FTS5 query has no operators or column filters (R7-L2 shape). */
const ftsQuery = (text: string) =>
  text.split(/\s+/).filter((t) => t.length > 0).slice(0, 8).map((t) => `"${t.replaceAll('"', '""')}"`).join(" ");

const MessageSummary = z.object({
  id: z.string(),
  from: z.string().nullable(),
  subject: z.string().nullable(),
  receivedAt: z.string(),
  sequence: z.number().int(),
  agentState: z.string(),
  version: z.number().int(),
});

const factory = (env: Env) => ({ authInfo, era }: { authInfo?: { extra?: Record<string, unknown> }; era?: string }) => {
  const store = als.getStore();
  if (store !== undefined) store.log.era = era;
  const principal = authInfo?.extra?.principal as AgentPrincipal;
  const server = new McpServer({ name: "bnq-agent-inbox-spike-0006", version: "0.0.0" });
  const noteTool = (name: string) => {
    const s = als.getStore();
    if (s !== undefined) {
      s.log.tool = name;
      s.log.alsOk = s.principal.principalId === principal.principalId;
    }
  };

  server.registerTool(
    "list_inboxes",
    { description: "List the inboxes this agent can read, with its scopes on each.", annotations: { readOnlyHint: true } },
    async () => {
      noteTool("list_inboxes");
      return { content: [{ type: "text", text: JSON.stringify({ inboxes: principal.grants }) }] };
    },
  );

  server.registerTool(
    "list_messages",
    {
      description: "List delivered messages in an inbox, oldest first, up to 20 per page. Pass `after` (a sequence) for the next page.",
      inputSchema: z.object({ inboxId: z.string(), after: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(20).optional() }),
      outputSchema: z.object({ messages: z.array(MessageSummary) }),
      annotations: { readOnlyHint: true },
    },
    async ({ inboxId, after, limit }) => {
      noteTool("list_messages");
      if (!hasScope(principal, inboxId, "read")) return NOT_FOUND;
      const page = await inboxes(env).getByName(inboxId).list(limit ?? 20, after ?? 0);
      const messages = page.messages.map((m) => ({
        id: String(m.id),
        from: m.from_header as string | null,
        subject: m.subject as string | null,
        receivedAt: new Date(Number(m.received_at)).toISOString(),
        sequence: Number(m.delivery_sequence),
        agentState: String(m.agent_state),
        version: Number(m.version),
      }));
      return { content: [{ type: "text", text: JSON.stringify({ messages }) }], structuredContent: { messages } };
    },
  );

  server.registerTool(
    "get_message",
    {
      description: "Read one message (headers and text body).",
      inputSchema: z.object({ inboxId: z.string(), messageId: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ inboxId, messageId }) => {
      noteTool("get_message");
      if (!hasScope(principal, inboxId, "read")) return NOT_FOUND;
      const { message } = await inboxes(env).getByName(inboxId).getMessage(messageId, principal.principalId, "upsert");
      if (message === undefined) return NOT_FOUND;
      return { content: [{ type: "text", text: JSON.stringify(message) }] };
    },
  );

  server.registerTool(
    "search_messages",
    {
      description: "Full-text search over subject, body and sender of one inbox; best matches first.",
      inputSchema: z.object({ inboxId: z.string(), query: z.string().min(1).max(512) }),
      annotations: { readOnlyHint: true },
    },
    async ({ inboxId, query }) => {
      noteTool("search_messages");
      if (!hasScope(principal, inboxId, "read")) return NOT_FOUND;
      const match = ftsQuery(query);
      if (match === "") return { content: [{ type: "text", text: JSON.stringify({ hits: [] }) }] };
      const result = await inboxes(env).getByName(inboxId).search(match, "rank", 20);
      return { content: [{ type: "text", text: JSON.stringify({ hits: result.hits, totalMatches: result.totalMatches }) }] };
    },
  );

  server.registerTool(
    "whoami",
    {
      description: "Probe: who the server thinks is calling. Sends one log notification before the result.",
      annotations: { readOnlyHint: true },
    },
    async (ctx) => {
      noteTool("whoami");
      // A related message before the result: in `auto` mode this upgrades the response to SSE.
      await ctx.mcpReq.notify({ method: "notifications/message", params: { level: "info", data: { probe: "whoami" } } }).catch(() => undefined);
      const s = als.getStore();
      const info = {
        fromAuthInfo: ctx.http?.authInfo?.clientId,
        fromAsyncLocalStorage: s?.principal.principalId,
        era: s?.log.era,
        grants: principal.grants,
      };
      return { content: [{ type: "text", text: JSON.stringify(info) }] };
    },
  );

  if (principal.grants.some((grant) => grant.scopes.includes("act"))) {
    server.registerTool(
      "set_message_state",
      {
        description: "Mark a message processed, ignored or needs_human. Needs act on the inbox. Repeat with the same idempotencyKey to retry safely.",
        inputSchema: z.object({
          inboxId: z.string(),
          messageId: z.string(),
          state: z.enum(["processed", "ignored", "needs_human"]),
          idempotencyKey: z.string().min(1).max(255),
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ inboxId, messageId, state, idempotencyKey }, ctx) => {
        noteTool("set_message_state");
        if (!hasScope(principal, inboxId, "act")) return NOT_FOUND;
        const result = await inboxes(env).getByName(inboxId).act(
          { principalId: principal.principalId, keyId: principal.keyId, requestId: ctx.http?.req?.headers.get("cf-ray") ?? "" },
          idempotencyKey,
          messageId,
          { state, operation: "set_state", sweep: true },
        );
        if (result.status === 404) return NOT_FOUND;
        if (result.status !== 200) return { isError: true, content: [{ type: "text", text: result.body }] };
        return { content: [{ type: "text", text: JSON.stringify({ ...JSON.parse(result.body), replayed: result.replayed }) }] };
      },
    );
  }
  return server;
};

let handler: ReturnType<typeof createMcpHandler> | undefined;

export const handleMcp = async (request: Request, env: Env, ctx: ExecutionContext, flags: Map<string, string>, log: RequestLog): Promise<Response> => {
  handler ??= createMcpHandler(factory(env) as never, {
    route: "/mcp",
    corsOptions: false,
    // Probe: let any Origin through and log it, to learn what clients send.
    allowedOriginHostnames: "*",
  });
  const origin = new URL(request.url).origin;
  const challenge = flags.get("resource_metadata") === "1"
    ? `${CHALLENGE}, resource_metadata="${origin}/.well-known/oauth-protected-resource"`
    : CHALLENGE;
  if (flags.get("force401") === "1") {
    log.auth = "forced401";
    return json({ error: "invalid_token" }, 401, { "www-authenticate": challenge });
  }
  const header = request.headers.get("authorization") ?? "";
  const token = /^bearer /i.test(header) ? header.slice(7).trim() : "";
  const result = await authenticate(env.CONTROL, token, {
    now: Date.now(),
    lastUsedWriteIntervalMs: 300_000,
    background: (p) => ctx.waitUntil(p),
  });
  if (!result.ok) {
    log.auth = result.reason;
    return json({ error: "invalid_token" }, 401, { "www-authenticate": challenge });
  }
  log.auth = "ok";
  log.principalId = result.principal.principalId;
  if (flags.get("force429") === "1" || !(await env.RL_READ.limit({ key: result.principal.principalId })).success) {
    return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
  }
  if (request.method === "POST") {
    const text = await request.clone().text();
    if (text.trimStart().startsWith("[")) return json({ error: "batch_not_supported" }, 400);
  }
  return als.run({ principal: result.principal, log }, () =>
    handler!.fetch(request, { authInfo: { token: "redacted", clientId: result.principal.principalId, scopes: [], extra: { principal: result.principal } } }));
};
