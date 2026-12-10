#!/usr/bin/env node
// Read-only checks of a stage's alerts (ADR 0011) against Cloudflare. Never
// changes anything. Run with the stage's Sigillo env and a deploy token
// (Account Analytics Read for `sql`/`validate`, Notifications Write or Read
// for `history`):
//
//   sigillo run -p <BNQ Agent Inbox> --env dev --command \
//     'CLOUDFLARE_API_TOKEN=$SKELETON_CLOUDFLARE_API_TOKEN node scripts/alerts-check.mjs validate skeleton'
//
// Commands:
//   validate <stage>  Run every Monitor query of alerts.ts through the SQL API
//                     over its trigger's window. Each must answer one row with
//                     a numeric `value`. Run it before every deploy that
//                     changes alerts.ts: Cloudflare refuses a query it cannot
//                     type only when the deploy creates the Monitor, after the
//                     rest of the stack has already changed (2026-12-09).
//                     It checks every Monitor, also on a stage whose
//                     `monitors` flag is off: `skeleton` deploys none (#131),
//                     but its logs test a query before production gets it.
//   history [hours]   Alert e-mails Cloudflare sent (default 12 h), addresses
//                     and the account id redacted.
//   sql '<query>'     One SQL API query; `{acct}` is replaced by the account id.
//                     The API needs a time range: add `AND timestamp > NOW() -
//                     INTERVAL '15' MINUTE`.
//
// A valid query is not a working Monitor: Monitors on `events.*` datasets
// never fired though their queries were valid (feature 13). Prove a new
// kind of Monitor live.
import { MONITORS } from "../alerts.ts";
import { resolveStage } from "../stages.ts";

const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
const token = process.env.CLOUDFLARE_API_TOKEN ?? "";
if (account === "" || token === "") {
  console.error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Sigillo env and a minted deploy token).");
  process.exit(2);
}

const redact = (text) => text.replaceAll(account, "<account>").replace(/[\w.+-]+@[\w.-]+/g, "<address>");

const sql = async (query) => {
  const response = await fetch("https://api.cloudflare.com/client/v4/analytics/sql", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" },
    body: query,
  });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = undefined; }
  return { status: response.status, text, body };
};

const WINDOW = /^(\d+)([mh])$/;
const windowOf = (trigger) => {
  const window = trigger.type === "slo" ? trigger.shortWindow : trigger.window;
  const match = WINDOW.exec(window ?? "");
  if (match === null) throw new Error(`Unknown window ${window}`);
  return `INTERVAL '${match[1]}' ${match[2] === "m" ? "MINUTE" : "HOUR"}`;
};

const [command, argument] = process.argv.slice(2);

if (command === "validate") {
  const config = resolveStage(argument ?? "", process.env);
  let failures = 0;
  for (const monitor of MONITORS) {
    const query = `${monitor.query({ accountTag: account, scriptName: config.prefix })} AND timestamp > NOW() - ${windowOf(monitor.trigger)}`;
    const { status, text, body } = await sql(query);
    const rows = body?.data ?? [];
    const value = rows[0]?.value;
    const ok = status === 200 && rows.length === 1 && typeof value === "number";
    if (!ok) failures += 1;
    console.log(`${ok ? "ok  " : "FAIL"} ${monitor.key}: ${ok ? `value ${value}` : `${status} ${redact(text).slice(0, 300)}`}`);
  }
  console.log(failures === 0 ? `All ${MONITORS.length} Monitor queries are valid.` : `${failures} Monitor queries failed.`);
  process.exit(failures === 0 ? 0 : 1);
} else if (command === "history") {
  const hours = Number(argument ?? 12);
  const since = new Date(Date.now() - hours * 3_600_000).toISOString();
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/alerting/v3/history?since=${since}&per_page=50`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = await response.json();
  if (!body.success) {
    console.error(redact(JSON.stringify(body.errors)));
    process.exit(1);
  }
  for (const alert of body.result) console.log(alert.sent, alert.alert_type, redact(alert.name ?? ""));
  console.log(`${body.result.length} alert e-mails sent since ${since}`);
} else if (command === "sql") {
  const { status, text } = await sql((argument ?? "").replaceAll("{acct}", account));
  console.log(status, redact(text).slice(0, 4000));
  process.exit(status === 200 ? 0 : 1);
} else {
  console.error("Usage: alerts-check.mjs validate <stage> | history [hours] | sql '<query>'");
  process.exit(2);
}
