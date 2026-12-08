#!/usr/bin/env node
// Spike 0007 (throwaway): raw events from the Workers Logs telemetry query API
// (the Workers Logs product itself, not the SQL API).
//   node logs.mjs <from ISO or minutes back> [to ISO] [needle]  -> JSON lines of matching events
// Needs CLOUDFLARE_API_TOKEN (Workers Observability Read) and CLOUDFLARE_ACCOUNT_ID.
const [since = "60", until, needle] = process.argv.slice(2);
const A = process.env.CLOUDFLARE_ACCOUNT_ID;
const to = until && until !== "-" ? Date.parse(until) : Date.now();
const from = /^\d+$/.test(since) ? to - Number(since) * 60_000 : Date.parse(since);
const out = [];
let offset;
for (let page = 0; page < 20; page++) {
  const body = {
    queryId: `spike0007-${Date.now()}`,
    timeframe: { from, to },
    view: "events",
    limit: 1000,
    ...(offset && { offset }),
    parameters: { datasets: [], filters: [{ key: "$metadata.service", operation: "eq", type: "string", value: process.env.SCRIPT ?? "bnq-agent-inbox-skeleton" }] },
  };
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${A}/workers/observability/telemetry/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const d = await res.json();
  if (!d.success) { console.error(res.status, JSON.stringify(d.errors)); process.exit(1); }
  const events = d.result?.events?.events ?? [];
  out.push(...events);
  if (page === 0) console.error("statistics", JSON.stringify(d.result?.statistics), "count", d.result?.events?.count);
  if (events.length < 1000) break;
  offset = events.at(-1)?.$metadata?.id;
}
for (const e of out) {
  const line = JSON.stringify(e);
  if (!needle || line.includes(needle)) console.log(line);
}
console.error(`${out.length} events`);
