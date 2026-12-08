/** MCP requests through the Worker's `fetch`, on both protocol lanes (spec #36). */
import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { freshIp, HOST } from "./agent-test-helpers.ts";

export const MODERN = "2026-07-28";
export const LEGACY = "2025-06-18";
export type Lane = "modern" | "legacy";
export const LANES: ReadonlyArray<Lane> = ["modern", "legacy"];

export interface McpInit {
  readonly lane?: Lane;
  readonly token?: string;
  readonly authorization?: string;
  /** `null` sends no client IP. */
  readonly ip?: string | null;
  readonly headers?: Record<string, string>;
}

export const META = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} };

export const authHeaders = (init: McpInit) => ({
  host: HOST,
  ...(init.ip === null ? {} : { "cf-connecting-ip": init.ip ?? freshIp() }),
  ...(init.authorization !== undefined
    ? { authorization: init.authorization }
    : init.token !== undefined
    ? { authorization: `Bearer ${init.token}` }
    : {}),
});

export const post = (body: unknown, init: McpInit = {}) =>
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
export const rpc = (method: string, params: Record<string, unknown> = {}, init: McpInit = {}) => {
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

export const callTool = (name: string, args: Record<string, unknown>, init: McpInit = {}) => rpc("tools/call", { name, arguments: args }, init);

export const mcpFetch = (request: Request) => exports.default.fetch(request);

/** The JSON-RPC message in a response: plain JSON, or the last `data:` line of an SSE body. */
export const readRpc = async (response: Response) => {
  const text = await response.text();
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) return JSON.parse(text);
  const data = text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6));
  return JSON.parse(data[data.length - 1]!);
};

/** A successful tool result's structured content, checked against its JSON text block. */
export const toolResult = async (response: Response) => {
  expect(response.status).toBe(200);
  const { result } = await readRpc(response);
  expect(result.isError ?? false).toBe(false);
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe("text");
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  return result.structuredContent;
};
