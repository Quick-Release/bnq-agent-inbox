/**
 * The MCP front door (`/mcp`, spec #36) through the Worker's `fetch`, on the
 * stateless 2026-07-28 lane and the 2025 lane: the same principal, grants and
 * answers as the HTTP API, behind the same authentication gate.
 */
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TEST_PURPOSE } from "./provisioning-test-helpers.ts";
import { agent, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";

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
