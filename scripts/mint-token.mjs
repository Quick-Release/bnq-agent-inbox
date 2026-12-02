#!/usr/bin/env node
// Mints a narrow, expiring Cloudflare API token with the GETQUICK token
// manager (docs/agents/cloudflare-credentials.md). The manager token comes on
// stdin; the new token's value goes to stdout and its id to stderr.
//
//   sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <BNQ Agent Inbox> --env ops --raw \
//     | node scripts/mint-token.mjs --name "task" --hours 4 \
//         --account "Workers Scripts Write" --account "Secrets Store Write" \
//         [--zone <zoneId> --zone-group "DNS Write"] \
//     | sigillo secrets set MY_TASK_CLOUDFLARE_API_TOKEN -p <BNQ Agent Inbox> --env dev
import { parseArgs } from "node:util";

const required = (name) => {
  const value = process.env[name];
  if (!value) { console.error(`Set ${name} (see docs/agents/cloudflare-credentials.md)`); process.exit(1); }
  return value;
};
const ACCOUNT = required("CLOUDFLARE_ACCOUNT_ID");
const { values } = parseArgs({
  options: {
    name: { type: "string" },
    hours: { type: "string", default: "4" },
    account: { type: "string", multiple: true, default: [] },
    zone: { type: "string" },
    "zone-group": { type: "string", multiple: true, default: [] },
  },
});
if (!values.name) throw new Error("--name is required");
const hours = Number(values.hours);
if (!(hours > 0 && hours <= 72)) throw new Error("--hours must be between 0 and 72");
if (values["zone-group"].length && !values.zone) throw new Error("--zone-group needs --zone");

const API = "https://api.cloudflare.com/client/v4";
const manager = (await new Response(process.stdin).text()).trim();
const call = async (method, path, body) => {
  const r = await fetch(API + path, { method, headers: { Authorization: `Bearer ${manager}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d?.success) throw new Error(`${method} ${path} failed (${r.status}): ${JSON.stringify(d?.errors ?? [])}`);
  return d.result;
};
const groups = await call("GET", `/accounts/${ACCOUNT}/tokens/permission_groups`);
const ids = (names) => names.map((n) => {
  const g = groups.find((x) => x.name === n);
  if (!g) throw new Error(`unknown permission group: ${n}`);
  return { id: g.id };
});
const policies = [];
if (values.account.length) policies.push({ effect: "allow", resources: { [`com.cloudflare.api.account.${ACCOUNT}`]: "*" }, permission_groups: ids(values.account) });
if (values["zone-group"].length) policies.push({ effect: "allow", resources: { [`com.cloudflare.api.account.zone.${values.zone}`]: "*" }, permission_groups: ids(values["zone-group"]) });
if (!policies.length) throw new Error("no permissions requested");
const expires = new Date(Date.now() + hours * 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
const minted = await call("POST", `/accounts/${ACCOUNT}/tokens`, {
  name: `bnq-agent-inbox ${values.name} (${new Date().toISOString().slice(0, 16)}Z)`,
  expires_on: expires,
  policies,
});
process.stderr.write(`minted token id ${minted.id}, expires ${expires}\n`);
process.stdout.write(minted.value);
