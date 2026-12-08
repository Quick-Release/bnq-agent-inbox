#!/usr/bin/env node
// Question 13 by hand: both MCP lanes against the probe. AGENT_TOKEN and
// PROBE_URL from the environment. Prints status, content type and a summary.
const url = process.env.PROBE_URL + "/mcp";
const token = process.env.AGENT_TOKEN ?? "";
let id = 0;

const post = async (body, extra = {}, auth = `Bearer ${token}`) => {
  const t0 = performance.now();
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: auth, ...extra },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, type: r.headers.get("content-type"), www: r.headers.get("www-authenticate"), retry: r.headers.get("retry-after"), ms: Math.round(performance.now() - t0), text };
};

const show = (label, r) => console.log(label, r.status, r.type, r.ms + "ms", r.www ?? "", r.retry ?? "", "\n  ", r.text.slice(0, 600).replaceAll("\n", " "));

const LEGACY = "2025-06-18";
const MODERN = "2026-07-28";
const meta = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "probe", version: "0" } };

const what = process.argv[2] ?? "all";
if (what === "all" || what === "legacy") {
  show("legacy initialize", await post({ jsonrpc: "2.0", id: ++id, method: "initialize", params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "probe", version: "0" } } }));
  show("legacy tools/list", await post({ jsonrpc: "2.0", id: ++id, method: "tools/list" }, { "mcp-protocol-version": LEGACY }));
  show("legacy whoami", await post({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "whoami", arguments: {} } }, { "mcp-protocol-version": LEGACY }));
}
if (what === "all" || what === "modern") {
  const h = (method, name) => ({ "mcp-protocol-version": MODERN, "mcp-method": method, ...(name ? { "mcp-name": name } : {}) });
  show("modern server/discover", await post({ jsonrpc: "2.0", id: ++id, method: "server/discover", params: { _meta: meta } }, h("server/discover")));
  show("modern tools/list", await post({ jsonrpc: "2.0", id: ++id, method: "tools/list", params: { _meta: meta } }, h("tools/list")));
  show("modern whoami", await post({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "whoami", arguments: {}, _meta: meta } }, h("tools/call", "whoami")));
  show("modern list_messages", await post({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "list_messages", arguments: { inboxId: "ibx_spike0006_a", limit: 20 }, _meta: meta } }, h("tools/call", "list_messages")));
  show("modern search", await post({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "search_messages", arguments: { inboxId: "ibx_spike0006_a", query: "invoice 1005" }, _meta: meta } }, h("tools/call", "search_messages")));
}
if (what === "all" || what === "gate") {
  show("no token", await post({ jsonrpc: "2.0", id: ++id, method: "tools/list" }, {}, ""));
  show("bad token", await post({ jsonrpc: "2.0", id: ++id, method: "tools/list" }, {}, "Bearer bnqai_x"));
  show("array body", await post([{ jsonrpc: "2.0", id: ++id, method: "tools/list" }]));
  const g = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" } });
  console.log("GET", g.status, g.headers.get("content-type"), (await g.text()).slice(0, 200));
}
