#!/usr/bin/env node
// Reads recent Workers Logs for the skeleton Worker (spike 0003).
//   node logs.mjs [minutes=15] [needle]
// Prints one line per event: time, outcome, and our JSON log line (or the raw message).
// The first argument is either minutes back from now or an ISO time to start from.
const [since = "15", needle] = process.argv.slice(2);
const A = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!A) throw new Error("Set CLOUDFLARE_ACCOUNT_ID");
const to = Date.now();
const body = {
  queryId: "spike0003-events",
  timeframe: { from: /^\d+$/.test(since) ? to - Number(since) * 60_000 : Date.parse(since), to },
  view: "events",
  limit: 2000,
  parameters: { datasets: [], filters: [{ key: "$metadata.service", operation: "eq", type: "string", value: process.env.SERVICE ?? "bnq-agent-inbox-skeleton" }] },
};
const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${A}/workers/observability/telemetry/query`, {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
  body: JSON.stringify(body),
});
const d = await res.json();
if (!d.success) { console.log(res.status, JSON.stringify(d.errors)); process.exit(1); }
const events = d.result?.events?.events ?? [];
const rows = events
  .map((e) => {
    const t = new Date(e.timestamp).toISOString().slice(11, 23);
    const m = e.$metadata ?? {};
    const w = e.$workers ?? {};
    const msg = typeof e.source === "object" ? JSON.stringify(e.source) : (m.message ?? "");
    return { t, line: `${t} ${w.eventType ?? ""} ${w.outcome ?? ""} cpu=${w.cpuTimeMs ?? ""} wall=${w.wallTimeMs ?? ""} ${m.error ?? ""} ${msg}`.slice(0, 400) };
  })
  .filter((r) => !needle || r.line.includes(needle))
  .sort((a, b) => a.t.localeCompare(b.t));
for (const r of rows) console.log(r.line);
console.error(`${rows.length} events`);
