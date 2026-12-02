// Mints a short-lived Cloudflare API token for spike 0002 (walking skeleton), limited to the
// quickcloud.dev zone plus the account permissions the spike needs.
// Reads the GETQUICK token manager (CLOUDFLARE_TOKEN_MANAGER_API_TOKEN) on
// stdin; prints the new token's value on stdout and its id on stderr.
// Usage:
//   sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <BNQ Agent Inbox> --env ops --raw \
//     | node mint-skeleton-token.mjs | sigillo secrets set SKELETON_CLOUDFLARE_API_TOKEN -p <BNQ Agent Inbox> --env dev
const required = (name) => {
  const value = process.env[name];
  if (!value) { console.error(`Set ${name} (see docs/agents/cloudflare-credentials.md)`); process.exit(1); }
  return value;
};
const ACCOUNT = required("CLOUDFLARE_ACCOUNT_ID");
const ZONE = required("MAIL_ZONE_ID"); // quickcloud.dev
const LIFETIME_MS = 48 * 60 * 60 * 1000;
const ZONE_GROUPS = ["Zone Read", "DNS Read", "DNS Write", "Email Routing Rules Read", "Email Routing Rules Write", "Zone Settings Read", "Zone Settings Write"];
const ACCOUNT_GROUPS = ["Workers Scripts Read", "Workers Scripts Write", "D1 Read", "D1 Write", "Workers R2 Storage Read", "Workers R2 Storage Write", "Queues Read", "Queues Write", "Email Sending Read", "Email Sending Write", "Workers Tail Read", "Workers Observability Read", "Email Routing Addresses Read"];

const API = "https://api.cloudflare.com/client/v4";
const manager = (await new Response(process.stdin).text()).trim();
async function call(method, path, body) {
  const r = await fetch(API + path, { method, headers: { Authorization: `Bearer ${manager}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d?.success) throw Error(`${method} ${path} failed (${r.status}): ${JSON.stringify(d?.errors ?? [])}`);
  return d.result;
}
const groups = await call("GET", `/accounts/${ACCOUNT}/tokens/permission_groups`);
const ids = (names) => names.map((n) => { const g = groups.find((x) => x.name === n); if (!g) throw Error(`missing group ${n}`); return { id: g.id }; });
const expires = new Date(Date.now() + LIFETIME_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
const minted = await call("POST", `/accounts/${ACCOUNT}/tokens`, {
  name: `bnq-agent-inbox ${process.env.SPIKE_LABEL ?? "spike 0002 (walking skeleton)"} quickcloud.dev (${new Date().toISOString().slice(0, 16)}Z)`,
  expires_on: expires,
  policies: [
    { effect: "allow", resources: { [`com.cloudflare.api.account.zone.${ZONE}`]: "*" }, permission_groups: ids(ZONE_GROUPS) },
    { effect: "allow", resources: { [`com.cloudflare.api.account.${ACCOUNT}`]: "*" }, permission_groups: ids(ACCOUNT_GROUPS) },
  ],
});
process.stderr.write(`minted token id ${minted.id}, expires ${expires}\n`);
process.stdout.write(minted.value);
