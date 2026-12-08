// MCP smoke test of a deployed agent API on both protocol lanes: 2026-07-28
// (`server/discover`, per-request `_meta`) and 2025 (`initialize`, stateless).
// Needs INBOX_ID, AGENT_API_SMOKE_READER_TOKEN and AGENT_API_SMOKE_ACTOR_TOKEN.
// Prints one line per check; exits 1 when any fails.
const url = `${process.env.AGENT_URL ?? "https://agent-inbox.quickcloud.dev"}/mcp`;
const I = process.env.INBOX_ID;
const LEGACY = "2025-06-18", MODERN = "2026-07-28";
const meta = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "smoke", version: "0" } };
let id = 0;
const results = [];
const check = (name, pass, evidence) => { results.push(pass); console.log(`${pass ? "PASS" : "FAIL"} ${name} — ${evidence}`); };

const post = async (tokenEnv, body, headers) => {
  const t0 = performance.now();
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${process.env[tokenEnv]}`, ...headers },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  // A response may be plain JSON or one SSE `data:` event.
  const json = (() => { try { return JSON.parse(text.includes("data:") ? text.split("\n").find((l) => l.startsWith("data:")).slice(5) : text); } catch { return null; } })();
  return { status: r.status, ms: Math.round(performance.now() - t0), json, text };
};
const lane = (version) => ({
  request: (tokenEnv, method, params = {}) => {
    const modern = version === MODERN;
    const headers = { "mcp-protocol-version": version, ...(modern ? { "mcp-method": method, ...(params.name ? { "mcp-name": params.name } : {}) } : {}) };
    return post(tokenEnv, { jsonrpc: "2.0", id: ++id, method, params: modern ? { ...params, _meta: meta } : params }, headers);
  },
});
const tool = (r) => {
  const sc = r.json?.result?.structuredContent;
  if (sc) return sc;
  try { return JSON.parse(r.json?.result?.content?.[0]?.text ?? "null"); } catch { return null; }
};
const R = "AGENT_API_SMOKE_READER_TOKEN", A = "AGENT_API_SMOKE_ACTOR_TOKEN";

for (const version of [MODERN, LEGACY]) {
  const L = lane(version);
  const tag = version === MODERN ? "2026-07-28" : "2025";
  if (version === MODERN) {
    const d = await L.request(R, "server/discover");
    check(`[${tag}] server/discover`, d.status === 200 && !!d.json?.result, `${d.status} ${d.ms}ms ${JSON.stringify(d.json?.result?.serverInfo ?? d.json?.error ?? d.text.slice(0, 120))}`);
  } else {
    const i = await L.request(R, "initialize", { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
    check(`[${tag}] initialize`, i.status === 200 && !!i.json?.result, `${i.status} ${i.ms}ms protocol ${i.json?.result?.protocolVersion} ${JSON.stringify(i.json?.result?.serverInfo)}`);
  }
  const lr = await L.request(R, "tools/list");
  const readerTools = (lr.json?.result?.tools ?? []).map((t) => t.name);
  check(`[${tag}] tools/list (read-only principal)`, lr.status === 200 && readerTools.includes("list_messages") && !readerTools.includes("set_state"), `${lr.status} ${lr.ms}ms ${readerTools.length} tools: ${readerTools.join(",")}`);
  const la = await L.request(A, "tools/list");
  const actorTools = (la.json?.result?.tools ?? []).map((t) => t.name);
  check(`[${tag}] tools/list (read+act principal)`, la.status === 200 && actorTools.includes("set_state") && actorTools.includes("record_decision"), `${la.status} ${la.ms}ms ${actorTools.length} tools`);
  let r = await L.request(R, "tools/call", { name: "list_inboxes", arguments: {} });
  check(`[${tag}] list_inboxes`, r.status === 200 && tool(r)?.inboxes?.some((x) => x.id === I), `${r.status} ${r.ms}ms ${tool(r)?.inboxes?.length} inbox(es)`);
  r = await L.request(R, "tools/call", { name: "search_messages", arguments: { inboxId: I, q: "pelican" } });
  const hit = tool(r)?.messages?.[0];
  check(`[${tag}] search_messages`, r.status === 200 && tool(r)?.messages?.length === 1, `${r.status} ${r.ms}ms ${tool(r)?.messages?.length} hit(s)`);
  if (hit === undefined) continue; // the rest of this lane needs a message
  r = await L.request(R, "tools/call", { name: "get_message", arguments: { inboxId: I, messageId: hit.id } });
  check(`[${tag}] get_message`, r.status === 200 && !r.json?.result?.isError && tool(r)?.id === hit.id, `${r.status} ${r.ms}ms subject ${JSON.stringify(tool(r)?.untrusted?.subject?.value)}`);
  r = await L.request(R, "tools/call", { name: "messages_since", arguments: { inboxId: I } });
  check(`[${tag}] messages_since`, r.status === 200 && tool(r)?.messages?.length === 3, `${r.status} ${r.ms}ms ${tool(r)?.messages?.length} message(s)`);
  r = await L.request(R, "tools/call", { name: "set_state", arguments: { inboxId: I, messageId: hit.id, state: "processed", idempotencyKey: `mcp-ro-${tag}-${Date.now()}` } });
  check(`[${tag}] set_state by read-only principal is refused`, r.json?.result?.isError === true || !!r.json?.error, `${r.status} ${JSON.stringify(r.json?.result?.content?.[0]?.text ?? r.json?.error).slice(0, 160)}`);
  const key = `mcp-decision-${tag}-${Date.now()}`;
  const args = { inboxId: I, messageId: hit.id, summary: `Pelican note recorded over MCP (${tag}).`, idempotencyKey: key };
  const d1 = await L.request(A, "tools/call", { name: "record_decision", arguments: args });
  const d2 = await L.request(A, "tools/call", { name: "record_decision", arguments: args });
  check(`[${tag}] record_decision + replay`, d1.status === 200 && !d1.json?.result?.isError && tool(d2)?.replayed === true && tool(d2)?.decision?.id === tool(d1)?.decision?.id,
    `${d1.status} ${d1.ms}ms / replay ${d2.ms}ms decision ${tool(d1)?.decision?.id}, replayed ${tool(d2)?.replayed}`);
  r = await L.request(R, "tools/call", { name: "no_such_tool", arguments: {} });
  check(`[${tag}] unknown tool`, !!r.json?.error || r.json?.result?.isError === true, `${r.status} ${JSON.stringify(r.json?.error ?? r.json?.result).slice(0, 120)}`);
}
const bad = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer bnq_not_a_real_token" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
check("bad token is 401 on /mcp", bad.status === 401 && /Bearer/.test(bad.headers.get("www-authenticate") ?? ""), `${bad.status} ${bad.headers.get("www-authenticate")}`);
const failed = results.filter((p) => !p).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
