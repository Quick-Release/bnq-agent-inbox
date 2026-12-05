#!/usr/bin/env node
// Question 7: read latency, server-side split (auth D1 / inbox DO / R2 TTFB),
// plus the client's round trip. PROBE_URL, PROBE_KEY, AGENT_TOKEN from env.
//   node measure.mjs warm <n> <do>                 n reads of one warm DO
//   node measure.mjs idle <rounds> <sleepS> <do-prefix> <count>
//        each round reads every DO <prefix>0..count-1 once, then sleeps
//   node measure.mjs seed <do-prefix> <count>      one message + R2 object per DO
const base = process.env.PROBE_URL;
const probeKey = process.env.PROBE_KEY ?? "";
const token = process.env.AGENT_TOKEN ?? "";

const read = async (doName) => {
  const t0 = performance.now();
  const r = await fetch(`${base}/probe/read?do=${encodeURIComponent(doName)}&id=m000000`, {
    headers: { "x-probe-key": probeKey, authorization: `Bearer ${token}` },
  });
  const body = await r.json();
  return { ...body, clientMs: performance.now() - t0, placement: r.headers.get("cf-placement"), status: r.status };
};

const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

const summary = (label, rows) => {
  const ok = rows.filter((r) => r.status === 200 && r.found);
  const f = (k) => {
    const xs = ok.map((r) => r[k]).filter((x) => typeof x === "number");
    return `${pct(xs, 50).toFixed(1)} / ${pct(xs, 95).toFixed(1)}`;
  };
  const tally = (k) => Object.entries(ok.reduce((m, r) => ((m[r[k]] = (m[r[k]] ?? 0) + 1), m), {})).map(([v, n]) => `${v}×${n}`).join(" ");
  console.log(JSON.stringify({
    label, n: ok.length, failed: rows.length - ok.length,
    "auth p50/p95": f("authMs"), "do p50/p95": f("doMs"), "r2Ttfb p50/p95": f("r2TtfbMs"), "r2Body p50/p95": f("r2BodyMs"),
    "server total p50/p95": f("totalMs"), "client p50/p95": f("clientMs"),
    colo: tally("colo"), placement: tally("placement"),
  }));
};

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const [mode, ...args] = process.argv.slice(2);

if (mode === "seed") {
  const [prefix, count] = args;
  for (let i = 0; i < Number(count); i++) {
    const r = await fetch(`${base}/probe/seed?do=${prefix}${i}&from=0&n=1&readable=1&r2=1`, { headers: { "x-probe-key": probeKey } });
    if (r.status !== 200) console.log("seed failed", i, r.status, await r.text());
  }
  console.log("seeded", count);
} else if (mode === "warm") {
  const [n, doName] = args;
  await read(doName);
  const rows = [];
  for (let i = 0; i < Number(n); i++) rows.push(await read(doName));
  summary(`warm ${doName}`, rows);
} else if (mode === "idle") {
  const [rounds, sleepS, prefix, count] = args;
  const rows = [];
  for (let round = 0; round < Number(rounds); round++) {
    await sleep(Number(sleepS));
    for (let i = 0; i < Number(count); i++) rows.push(await read(`${prefix}${i}`));
    process.stderr.write(`round ${round + 1} done\n`);
  }
  summary(`idle>${sleepS}s ${prefix}*`, rows);
}
