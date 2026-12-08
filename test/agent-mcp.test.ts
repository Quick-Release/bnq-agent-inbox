/**
 * The MCP front door (`/mcp`, spec #36) through the Worker's `fetch`, on the
 * stateless 2026-07-28 lane and the 2025 lane: the same principal, grants and
 * answers as the HTTP API, behind the same authentication gate.
 */
import { createExecutionContext, env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { newToken } from "../src/token.ts";
import { TEST_PURPOSE } from "./provisioning-test-helpers.ts";
import { agent, CHALLENGE, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";

const MODERN = "2026-07-28";
const LEGACY = "2025-06-18";
type Lane = "modern" | "legacy";
const LANES: ReadonlyArray<Lane> = ["modern", "legacy"];

interface McpInit {
  readonly lane?: Lane;
  readonly token?: string;
  readonly authorization?: string;
  /** `null` sends no client IP. */
  readonly ip?: string | null;
  readonly headers?: Record<string, string>;
}

const META = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} };

const authHeaders = (init: McpInit) => ({
  host: HOST,
  ...(init.ip === null ? {} : { "cf-connecting-ip": init.ip ?? freshIp() }),
  ...(init.authorization !== undefined
    ? { authorization: init.authorization }
    : init.token !== undefined
    ? { authorization: `Bearer ${init.token}` }
    : {}),
});

const post = (body: unknown, init: McpInit = {}) =>
  new Request(`https://${HOST}/mcp`, {
    method: "POST",
    headers: {
      ...authHeaders(init),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...init.headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

/** One JSON-RPC request shaped for its lane: the 2026 envelope and headers, or a bare 2025 request. */
const rpc = (method: string, params: Record<string, unknown> = {}, init: McpInit = {}) => {
  const lane = init.lane ?? "modern";
  const name = typeof params["name"] === "string" ? params["name"] : undefined;
  return post(
    { jsonrpc: "2.0", id: 1, method, params: lane === "modern" ? { ...params, _meta: META } : params },
    {
      ...init,
      headers: {
        "mcp-protocol-version": lane === "modern" ? MODERN : LEGACY,
        ...(lane === "modern" ? { "mcp-method": method, ...(name === undefined ? {} : { "mcp-name": name }) } : {}),
        ...init.headers,
      },
    },
  );
};

const callTool = (name: string, args: Record<string, unknown>, init: McpInit = {}) => rpc("tools/call", { name, arguments: args }, init);

const mcpFetch = (request: Request) => exports.default.fetch(request);

/** The JSON-RPC message in a response: plain JSON, or the last `data:` line of an SSE body. */
const readRpc = async (response: Response) => {
  const text = await response.text();
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) return JSON.parse(text);
  const data = text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6));
  return JSON.parse(data[data.length - 1]!);
};

/** A successful tool result's structured content, checked against its JSON text block. */
const toolResult = async (response: Response) => {
  expect(response.status).toBe(200);
  const { result } = await readRpc(response);
  expect(result.isError ?? false).toBe(false);
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe("text");
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  return result.structuredContent;
};

describe("list_inboxes", () => {
  it.each(LANES)("lists the granted inboxes as GET /v1/inboxes does, paused ones included (%s lane)", async (lane) => {
    const org = freshOrganization();
    const inbox = await newInbox(org);
    const paused = await newInbox(org);
    await newInbox(org);
    const { principalId, token } = await agent(org);
    ok(await org.setGrant(principalId, inbox.id, ["read", "act"]));
    ok(await org.setGrant(principalId, paused.id, ["read"]));
    ok(await org.pauseInbox(paused.id));

    const expected = {
      inboxes: [
        { id: inbox.id, address: inbox.address, purpose: TEST_PURPOSE, status: "active", scopes: ["read", "act"] },
        { id: paused.id, address: paused.address, purpose: TEST_PURPOSE, status: "paused", scopes: ["read"] },
      ],
    };
    expect(await toolResult(await mcpFetch(callTool("list_inboxes", {}, { lane, token })))).toEqual(expected);
    const http = await mcpFetch(new Request(`https://${HOST}/v1/inboxes`, { headers: authHeaders({ token }) }));
    expect(await http.json()).toEqual(expected);
  });
});

describe("list_inboxes", () => {
  it.each(LANES)("sees a revocation and a grant change on the next request (%s lane)", async (lane) => {
    const org = freshOrganization();
    const inbox = await newInbox(org);
    const { principalId, token, keyId } = await agent(org);
    const list = async () => (await toolResult(await mcpFetch(callTool("list_inboxes", {}, { lane, token })))).inboxes;

    expect(await list()).toEqual([]);
    ok(await org.setGrant(principalId, inbox.id, ["read"]));
    expect(await list()).toMatchObject([{ id: inbox.id, scopes: ["read"] }]);
    ok(await org.revokeCredential(keyId));
    expect((await mcpFetch(callTool("list_inboxes", {}, { lane, token }))).status).toBe(401);
  });
});

const snapshot = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers].sort(),
  body: await response.text(),
});

const v1 = (init: McpInit = {}) => new Request(`https://${HOST}/v1/inboxes`, { headers: authHeaders(init) });

/** Calls the Worker with a replaced environment, as a caller reaches it. */
const send = (request: Request, e: typeof env = env) =>
  worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, e, createExecutionContext());

const countingLimiter = (refuse: ReadonlySet<string> = new Set()) => {
  const keys: string[] = [];
  const limiter: RateLimit = {
    limit: async ({ key }) => {
      keys.push(key);
      return { success: !refuse.has(key) };
    },
  };
  return { keys, limiter };
};

describe("one authentication gate for /v1 and /mcp", () => {
  it("answers every failed authentication with the same bytes on both doors and both lanes", async () => {
    const org = freshOrganization();
    const expired = await agent(org);
    await env.CONTROL.prepare("UPDATE credentials SET expires_at = ? WHERE key_id = ?").bind(Date.now() - 1, expired.keyId).run();
    const revoked = await agent(org);
    ok(await org.revokeCredential(revoked.keyId));

    const failures: ReadonlyArray<McpInit> = [
      {},
      { authorization: "Bearer" },
      { authorization: `Basic ${btoa("a:b")}` },
      { token: "bnqai_nope" },
      { token: newToken().token },
      { token: expired.token },
      { token: revoked.token },
    ];
    const seen: string[] = [];
    for (const init of failures) {
      const http = await snapshot(await mcpFetch(v1(init)));
      expect(http.status).toBe(401);
      expect(http.headers).toContainEqual(["www-authenticate", CHALLENGE]);
      seen.push(JSON.stringify(http));
      for (const lane of LANES) seen.push(JSON.stringify(await snapshot(await mcpFetch(rpc("tools/list", {}, { ...init, lane })))));
    }
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).not.toContain("resource_metadata");
  });

  it("shares the per-IP block list: failures on either door block the IP on both, before D1", async () => {
    const ip = freshIp();
    const { token } = await agent(freshOrganization());
    for (let i = 0; i < 10; i++) {
      expect((await mcpFetch(rpc("tools/list", {}, { token: newToken().token, ip }))).status).toBe(401);
      expect((await mcpFetch(v1({ token: newToken().token, ip }))).status).toBe(401);
    }
    const over = await snapshot(await mcpFetch(rpc("tools/list", {}, { token: newToken().token, ip })));
    expect(over.status).toBe(429);
    expect(over.headers).toContainEqual(["retry-after", "60"]);

    const prepare = vi.spyOn(env.CONTROL, "prepare");
    const blockedMcp = await snapshot(await send(rpc("tools/list", {}, { token, ip })));
    const blockedV1 = await snapshot(await send(v1({ token, ip })));
    expect(prepare).not.toHaveBeenCalled();
    prepare.mockRestore();
    expect(blockedMcp).toEqual(over);
    expect(blockedV1).toEqual(over);

    // Another IP, and a request with no client IP, are unaffected.
    expect((await mcpFetch(rpc("tools/list", {}, { token }))).status).toBe(200);
    expect((await mcpFetch(rpc("tools/list", {}, { token, ip: null }))).status).toBe(200);
  });
});

describe("/mcp requests", () => {
  it("refuses a JSON-RPC batch with 400 on both lanes, before any charge", async () => {
    const { token } = await agent(freshOrganization());
    const { keys, limiter } = countingLimiter();
    const e = { ...env, AGENT_READ_LIMIT: limiter };
    const list = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list", params: {} });

    const legacy = await send(post([list(1), list(2)], { token, headers: { "mcp-protocol-version": LEGACY } }), e);
    const modern = await send(post([{ ...list(1), params: { _meta: META } }], { token, headers: { "mcp-protocol-version": MODERN } }), e);
    const empty = await send(post([], { token }), e);
    for (const response of [legacy, modern, empty]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32600 } });
    }
    expect(keys).toEqual([]);
  });

  it("charges the read budget once per accepted POST, keyed by principal, on both lanes", async () => {
    const org = freshOrganization();
    const inbox = await newInbox(org);
    const { principalId, token } = await agent(org);
    ok(await org.setGrant(principalId, inbox.id, ["read"]));
    const { keys, limiter } = countingLimiter();
    const e = { ...env, AGENT_READ_LIMIT: limiter };

    const statuses = [
      await send(rpc("server/discover", {}, { token }), e),
      await send(rpc("tools/list", {}, { token }), e),
      await send(callTool("list_inboxes", {}, { token }), e),
      await send(rpc("initialize", { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "t", version: "0" } }, { lane: "legacy", token }), e),
      await send(post({ jsonrpc: "2.0", method: "notifications/initialized" }, { token, headers: { "mcp-protocol-version": LEGACY } }), e),
      await send(rpc("tools/list", {}, { lane: "legacy", token }), e),
      await send(callTool("list_inboxes", {}, { lane: "legacy", token }), e),
    ].map((response) => response.status);
    expect(statuses).toEqual([200, 200, 200, 200, 202, 200, 200]);
    expect(keys).toEqual(Array(7).fill(principalId));
  });

  it("answers a spent read budget with the HTTP API's 429 before any tool runs", async () => {
    const { principalId, token } = await agent(freshOrganization());
    const { limiter } = countingLimiter(new Set([principalId]));
    const e = { ...env, AGENT_READ_LIMIT: limiter };
    const mcp = await snapshot(await send(callTool("list_inboxes", {}, { token }), e));
    const http = await snapshot(await send(v1({ token }), e));
    expect(mcp.status).toBe(429);
    expect(mcp.headers).toContainEqual(["retry-after", "60"]);
    expect(mcp).toEqual(http);
  });

  it("refuses another Host, any browser Origin, and a body over 64 KiB; sends no CORS headers", async () => {
    const { token } = await agent(freshOrganization());
    const { keys, limiter } = countingLimiter();
    const e = { ...env, AGENT_READ_LIMIT: limiter };

    const wrongHost = await send(rpc("tools/list", {}, { token, headers: { host: "evil.test" } }), e);
    expect(wrongHost.status).toBe(403);
    for (const origin of [`https://${HOST}`, "http://localhost:3000", "https://evil.test"]) {
      const response = await send(rpc("tools/list", {}, { token, headers: { origin } }), e);
      expect(response.status, origin).toBe(403);
    }
    const ok200 = await send(rpc("tools/list", {}, { token }), e);
    expect(ok200.status).toBe(200);
    expect([...ok200.headers.keys()].filter((name) => name.startsWith("access-control-"))).toEqual([]);

    keys.length = 0;
    const padding = "x".repeat(64 * 1024);
    const tooLarge = await send(rpc("tools/list", { padding }, { token }), e);
    expect(tooLarge.status).toBe(413);
    expect(keys).toEqual([]);
  });
});

describe("tool discovery", () => {
  it.each(LANES)("lists list_inboxes with static description, object schemas and explicit annotations (%s lane)", async (lane) => {
    const org = freshOrganization();
    const inbox = await newInbox(org);
    const reader = await agent(org);
    const actor = await agent(org);
    ok(await org.setGrant(actor.principalId, inbox.id, ["read", "act"]));

    const tools = async (token: string) => (await readRpc(await mcpFetch(rpc("tools/list", {}, { lane, token })))).result.tools;
    const [readerTools, actorTools] = [await tools(reader.token), await tools(actor.token)];
    const listInboxes = readerTools.find((tool: { name: string }) => tool.name === "list_inboxes");
    expect(listInboxes.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(listInboxes.inputSchema).toMatchObject({ type: "object" });
    expect(listInboxes.outputSchema).toMatchObject({ type: "object", required: ["inboxes"] });
    expect(listInboxes.description).not.toContain(TEST_PURPOSE);
    // The same description whatever the principal and its grants.
    expect(actorTools.find((tool: { name: string }) => tool.name === "list_inboxes").description).toBe(listInboxes.description);
  });

  it("disables tool-list change notifications on both lanes", async () => {
    const { token } = await agent(freshOrganization());
    const discover = await readRpc(await mcpFetch(rpc("server/discover", {}, { token })));
    expect(discover.result.capabilities.tools).toEqual({ listChanged: false });
    const initialize = await readRpc(
      await mcpFetch(rpc("initialize", { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "t", version: "0" } }, { lane: "legacy", token })),
    );
    expect(initialize.result.capabilities.tools).toEqual({ listChanged: false });
  });
});
