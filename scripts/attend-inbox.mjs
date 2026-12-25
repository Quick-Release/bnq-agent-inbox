#!/usr/bin/env node
// node scripts/attend-inbox.mjs --config /private/input.json [--apply]
// node scripts/attend-inbox.mjs --config /private/input.json --release [--apply]
// node scripts/attend-inbox.mjs --config /private/input.json --assistant on|off [--apply]
// Needs a short-lived token: account D1 Read/Write + Workers Scripts Read.
// Without --apply it only checks and plans (docs/runbooks/attended-inbox.md).
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { assistInbox, attendInbox, parseAttendedInboxInput, releaseInbox } from "./attended-inbox.ts";

const { values } = parseArgs({ options: { config: { type: "string" }, apply: { type: "boolean", default: false }, release: { type: "boolean", default: false }, assistant: { type: "string" } } });
if (values.assistant !== undefined && (values.release || !["on", "off"].includes(values.assistant))) throw new Error("--assistant takes on or off, and not with --release");
if (!values.config) throw new Error("--config is required (private JSON; see docs/runbooks/attended-inbox.md)");
const config = parseAttendedInboxInput(JSON.parse(await readFile(values.config, "utf8")));
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
if (!token || !account) throw new Error("missing scoped token or account id");
const api = async (method, path, body) => {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
  });
  const answer = await response.json();
  if (!response.ok || !answer.success) throw new Error(`Cloudflare request failed (${response.status}); stopped`);
  return answer.result;
};
const query = async (sql, params = []) => {
  const results = await api("POST", `/d1/database/${config.databaseId}/query`, { sql, params });
  if (results.length !== 1 || results[0].success !== true) throw new Error("D1 query failed");
  return results[0].results;
};
const ports = {
  database: (id) => api("GET", `/d1/database/${id}`),
  worker: async (name) => {
    const { bindings } = await api("GET", `/workers/scripts/${name}/settings`);
    const text = (key) => bindings.find((binding) => binding.name === key && binding.type === "plain_text")?.text;
    return {
      controlDatabaseId: bindings.find((binding) => binding.name === "CONTROL" && binding.type === "d1")?.id,
      primaryDomain: text("MAIL_DOMAIN"),
      customMailDomainsVersion: text("CUSTOM_MAIL_DOMAINS_VERSION"),
    };
  },
  inbox: async (id) => {
    const [row] = await query(
      `SELECT i.organization_id, i.status, i.provisioned_at, a.local_part, a.domain, s.sender_name,
        (SELECT since FROM assisted_inboxes WHERE inbox_id = i.id) AS assisted_since,
        (SELECT count(*) FROM grants g WHERE g.inbox_id = i.id) AS grants,
        (SELECT json_group_array(address) FROM (SELECT address FROM attended_alert_recipients WHERE inbox_id = i.id ORDER BY address)) AS alerts
      FROM inboxes i JOIN addresses a ON a.inbox_id = i.id LEFT JOIN attended_inboxes s ON s.inbox_id = i.id WHERE i.id = ?`, [id]);
    if (!row) return undefined;
    const { alerts, ...inbox } = row;
    return { ...inbox, alert_addresses: JSON.parse(alerts) };
  },
  query: async (sql, params) => { await query(sql, params); },
  now: Date.now,
};
console.log(JSON.stringify(values.assistant === undefined
  ? await (values.release ? releaseInbox : attendInbox)(config, ports, values.apply)
  : await assistInbox(config, values.assistant === "on", ports, values.apply)));
