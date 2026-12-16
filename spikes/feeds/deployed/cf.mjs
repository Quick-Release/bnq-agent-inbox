#!/usr/bin/env node
// Spike 0009, part 2: the Cloudflare API calls, run under `sigillo run` with
// CLOUDFLARE_API_TOKEN (a minted, expiring token), CLOUDFLARE_ACCOUNT_ID and
// MAIL_ZONE_ID in the environment. Never prints a token.
//   node cf.mjs snapshot <file> | check-names | create-records | delete-records
//              | subdomain | deploy <name> <file.js> [KEY_SHA256 REDIRECT_BASE] | delete-script <name>
import { readFileSync, writeFileSync } from "node:fs";

const { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, MAIL_ZONE_ID: ZONE_ID } = process.env;
if (!TOKEN || !ACCOUNT || !ZONE_ID) throw new Error("need CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, MAIL_ZONE_ID");
const API = "https://api.cloudflare.com/client/v4";
const call = async (method, path, body, headers = { "content-type": "application/json" }) => {
  const r = await fetch(API + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...headers }, body: body && headers["content-type"] === "application/json" ? JSON.stringify(body) : body });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d?.success) throw new Error(`${method} ${path.replace(ACCOUNT, "<account>").replace(ZONE_ID, "<zone>")} failed (${r.status}): ${JSON.stringify(d?.errors ?? [])}`);
  return d.result;
};

const ZONE = "quickcloud.dev";
export const RECORDS = [
  ["A", "ssrf-spike-10-0-0-1", "10.0.0.1"],
  ["A", "ssrf-spike-127-0-0-1", "127.0.0.1"],
  ["A", "ssrf-spike-169-254-169-254", "169.254.169.254"],
  ["A", "ssrf-spike-100-64-0-1", "100.64.0.1"],
  ["AAAA", "ssrf-spike-v6-loopback", "::1"],
  ["AAAA", "ssrf-spike-v6-ula", "fc00::1"],
];
const COMMENT = "spike 0009 temporary, delete after";

const listAll = async () => {
  const out = [];
  for (let page = 1; ; page++) {
    const r = await fetch(`${API}/zones/${ZONE_ID}/dns_records?per_page=1000&page=${page}`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const d = await r.json();
    if (!d.success) throw new Error(JSON.stringify(d.errors));
    out.push(...d.result);
    if (page >= d.result_info.total_pages) return out;
  }
};
const spikeRecords = async () => (await listAll()).filter((r) => r.name.startsWith("ssrf-spike-"));

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "snapshot") {
  const all = await listAll();
  const lines = all.map((r) => `${r.id} ${r.type} ${r.name} ${r.content} proxied=${r.proxied} ttl=${r.ttl}`).sort();
  writeFileSync(args[0], `${lines.join("\n")}\n`);
  console.log(`${all.length} records; wildcard present: ${all.some((r) => r.name.startsWith("*."))}`);
} else if (cmd === "check-names") {
  const all = await listAll();
  for (const [, label] of RECORDS) {
    const name = `${label}.${ZONE}`;
    console.log(name, all.some((r) => r.name === name) ? "EXISTS" : "absent");
  }
} else if (cmd === "create-records") {
  const existing = await spikeRecords();
  if (existing.length) throw new Error(`spike records already exist: ${existing.map((r) => r.name)}`);
  for (const [type, label, content] of RECORDS) {
    const r = await call("POST", `/zones/${ZONE_ID}/dns_records`, { type, name: `${label}.${ZONE}`, content, proxied: false, ttl: 60, comment: COMMENT });
    console.log("created", r.id, r.type, r.name, r.content, `proxied=${r.proxied}`);
  }
} else if (cmd === "delete-records") {
  for (const r of await spikeRecords()) {
    if (r.comment !== COMMENT) throw new Error(`refusing to delete ${r.name}: not ours (comment ${r.comment})`);
    await call("DELETE", `/zones/${ZONE_ID}/dns_records/${r.id}`);
    console.log("deleted", r.id, r.name);
  }
  console.log("remaining spike records:", (await spikeRecords()).length);
} else if (cmd === "subdomain") {
  console.log((await call("GET", `/accounts/${ACCOUNT}/workers/subdomain`)).subdomain);
} else if (cmd === "deploy") {
  const [name, file, keySha256, redirectBase] = args;
  const bindings = [];
  if (keySha256) bindings.push({ type: "plain_text", name: "KEY_SHA256", text: keySha256 });
  if (redirectBase) bindings.push({ type: "plain_text", name: "REDIRECT_BASE", text: redirectBase });
  const form = new FormData();
  form.append("metadata", JSON.stringify({ main_module: "worker.js", compatibility_date: "2026-11-25", compatibility_flags: ["nodejs_compat"], bindings }));
  form.append("worker.js", new Blob([readFileSync(file)], { type: "application/javascript+module" }), "worker.js");
  const r = await fetch(`${API}/accounts/${ACCOUNT}/workers/scripts/${name}`, { method: "PUT", headers: { authorization: `Bearer ${TOKEN}` }, body: form });
  const d = await r.json();
  if (!d.success) throw new Error(`upload failed: ${JSON.stringify(d.errors)}`);
  await call("POST", `/accounts/${ACCOUNT}/workers/scripts/${name}/subdomain`, { enabled: !process.env.NO_WORKERS_DEV, previews_enabled: false });
  console.log("deployed", name, new Date().toISOString());
} else if (cmd === "delete-script") {
  await call("DELETE", `/accounts/${ACCOUNT}/workers/scripts/${args[0]}?force=true`);
  console.log("deleted script", args[0], new Date().toISOString());
} else if (cmd === "routes") {
  // Uses ROUTES_TOKEN (a second minted token with only Workers Routes on the zone).
  const rt = process.env.ROUTES_TOKEN;
  const rcall = async (method, path, body) => {
    const r = await fetch(API + path, { method, headers: { authorization: `Bearer ${rt}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
    const d = await r.json();
    if (!d.success) throw new Error(`${method} routes failed: ${JSON.stringify(d.errors)}`);
    return d.result;
  };
  const [sub, pattern, script] = args;
  const all = await rcall("GET", `/zones/${ZONE_ID}/workers/routes`);
  if (sub === "list") console.log(all.map((r) => `${r.id} ${r.pattern} ${r.script}`).join("\n") || "(none)");
  else if (sub === "add") {
    if (!pattern.startsWith("ssrf-spike-")) throw new Error("only ssrf-spike-* patterns");
    if (all.some((r) => r.pattern === pattern)) throw new Error("route exists");
    const r = await rcall("POST", `/zones/${ZONE_ID}/workers/routes`, { pattern, script });
    console.log("route added", r.id, pattern, script, new Date().toISOString());
  } else if (sub === "delete") {
    for (const r of all.filter((x) => x.pattern.startsWith("ssrf-spike-"))) {
      await rcall("DELETE", `/zones/${ZONE_ID}/workers/routes/${r.id}`);
      console.log("route deleted", r.id, r.pattern, new Date().toISOString());
    }
  }
} else if (cmd === "list-scripts") {
  const all = await call("GET", `/accounts/${ACCOUNT}/workers/scripts`);
  console.log(all.filter((s) => s.id.includes("spike-0009")).map((s) => s.id));
} else throw new Error(`unknown command ${cmd}`);
