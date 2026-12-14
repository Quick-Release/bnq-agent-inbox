#!/usr/bin/env node
// node scripts/register-custom-mail-domain.mjs --config /private/input.json [--apply]
// node scripts/register-custom-mail-domain.mjs --config /private/input.json --disable [--apply]
// Needs a short-lived token: account D1 Read/Write + Workers Scripts Read;
// custom zone Zone Read + DNS Read (not needed for --disable). No DNS Write
// and no token manager here. Without --apply it only checks and plans.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { disableCustomMailDomain, parseCustomMailDomainInput, registerCustomMailDomain } from "./custom-mail-domain.ts";

const { values } = parseArgs({ options: { config: { type: "string" }, apply: { type: "boolean", default: false }, disable: { type: "boolean", default: false } } });
if (!values.config) throw new Error("--config is required (private JSON; see docs/runbooks/custom-mail-domain.md)");
const config = parseCustomMailDomainInput(JSON.parse(await readFile(values.config, "utf8")));
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token || process.env.CLOUDFLARE_ACCOUNT_ID !== config.accountId) throw new Error("missing scoped token or account mismatch");
const api = async (method, path, body) => {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
  });
  const answer = await response.json();
  if (!response.ok || !answer.success) throw new Error(`Cloudflare request failed (${response.status}); registration stopped`);
  return answer.result;
};
const query = async (sql, params = []) => {
  const results = await api("POST", `/accounts/${config.accountId}/d1/database/${config.databaseId}/query`, { sql, params });
  if (results.length !== 1 || results[0].success !== true) throw new Error("D1 query failed");
  return results[0].results;
};
const ports = {
  zone: async (id) => {
    const zone = await api("GET", `/zones/${id}`);
    return { name: zone.name, accountId: zone.account.id, status: zone.status };
  },
  database: (id) => api("GET", `/accounts/${config.accountId}/d1/database/${id}`),
  worker: async (name) => {
    const settings = await api("GET", `/accounts/${config.accountId}/workers/scripts/${name}/settings`);
    return {
      controlDatabaseId: settings.bindings.find((binding) => binding.name === "CONTROL" && binding.type === "d1")?.id,
      primaryDomain: settings.bindings.find((binding) => binding.name === "MAIL_DOMAIN" && binding.type === "plain_text")?.text,
      customMailDomainsVersion: settings.bindings.find((binding) => binding.name === "CUSTOM_MAIL_DOMAINS_VERSION" && binding.type === "plain_text")?.text,
    };
  },
  registrations: (domain, organizationId) => query("SELECT domain, organization_id, zone_id, enabled FROM mail_domains WHERE domain = ? OR organization_id = ?", [domain, organizationId]),
  approvedRecipients: async (domain) => (await query("SELECT local_part FROM mail_domain_recipients WHERE domain = ?", [domain])).map((row) => row.local_part),
  isHost: async (zoneId, host) => {
    for (const filter of [{ "name.exact": host }, { "name.endswith": `.${host}` }]) {
      const records = await api("GET", `/zones/${zoneId}/dns_records?${new URLSearchParams({ ...filter, per_page: "1" })}`);
      if (records.length > 0) return true;
    }
    return false;
  },
  lastOperatorDecision: async (domain) => (await query(
    "SELECT method FROM control_audit WHERE caller = 'operator' AND target_type = 'mail_domain' AND target_id = ? ORDER BY id DESC LIMIT 1", [domain],
  ))[0]?.method,
  query: async (sql, params) => { await query(sql, params); },
  now: Date.now,
};
const run = values.disable ? disableCustomMailDomain : registerCustomMailDomain;
console.log(JSON.stringify(await run(config, ports, values.apply)));
