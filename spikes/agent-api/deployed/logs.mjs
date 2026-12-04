#!/usr/bin/env node
// Workers Logs for the probe Worker, raw events as JSON lines (questions 9, 11, 13).
//   node logs.mjs <fromISO> [toISO]
// CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN from the environment.
const [from, to] = process.argv.slice(2);
const A = process.env.CLOUDFLARE_ACCOUNT_ID;
const out = [];
let offset;
for (let page = 0; page < 10; page++) {
  const body = {
    queryId: "spike0006-events",
    timeframe: { from: Date.parse(from), to: to ? Date.parse(to) : Date.now() },
    view: "events",
    limit: 2000,
    ...(offset ? { offset } : {}),
    parameters: { datasets: [], filters: [{ key: "$metadata.service", operation: "eq", type: "string", value: "bnq-agent-inbox-spike-agent-api" }] },
  };
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${A}/workers/observability/telemetry/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const d = await res.json();
  if (!d.success) {
    console.error(res.status, JSON.stringify(d.errors));
    process.exit(1);
  }
  const events = d.result?.events?.events ?? [];
  out.push(...events);
  if (events.length < 2000) break;
  offset = events.at(-1)?.$metadata?.id;
}
for (const e of out) console.log(JSON.stringify(e));
console.error(`${out.length} events`);
