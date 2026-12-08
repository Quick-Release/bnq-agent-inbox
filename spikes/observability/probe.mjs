#!/usr/bin/env node
// Spike 0007 (throwaway): calls the probe routes of probe-entry.ts.
//   node probe.mjs <event|worker-error|do-alarm> [marker] [count]
// Needs AGENT_API_SMOKE_PROBE_KEY (from `sigillo run`).
const [action, marker = `m${Date.now()}`, count = "1"] = process.argv.slice(2);
const base = process.env.AGENT_URL ?? "https://agent-inbox.quickcloud.dev";
for (let i = 0; i < Number(count); i++) {
  const r = await fetch(`${base}/__spike0007/${action}?marker=${encodeURIComponent(marker)}`, {
    headers: { "x-spike-key": process.env.AGENT_API_SMOKE_PROBE_KEY ?? "" },
  });
  console.log(new Date().toISOString(), action, r.status, await r.text());
}
