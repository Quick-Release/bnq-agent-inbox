#!/usr/bin/env node
// Question 9: the 15 MiB attachment through the Effect raw-Response path
// and the plain path. PROBE_URL, PROBE_KEY, AGENT_TOKEN from env.
const base = process.env.PROBE_URL;
const effectPath = "/v1/inboxes/ibx_spike0006_a/messages/m000003/attachments/0";
const plainPath = "/probe/attachment/plain?do=ibx_spike0006_a&id=m000003";

const get = async (label, path, range, auth = true) => {
  const headers = { "x-probe-key": process.env.PROBE_KEY ?? "" };
  if (auth) headers.authorization = `Bearer ${process.env.AGENT_TOKEN}`;
  if (range) headers.range = range;
  const t0 = performance.now();
  const r = await fetch(base + path, { headers });
  const tHead = performance.now() - t0;
  let bytes = 0;
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
  }
  const pick = ["content-length", "content-range", "content-type", "content-disposition", "accept-ranges", "content-encoding", "transfer-encoding", "etag"];
  console.log(JSON.stringify({
    label, range: range ?? null, status: r.status,
    headers: Object.fromEntries(pick.filter((k) => r.headers.has(k)).map((k) => [k, r.headers.get(k)])),
    bytes, headMs: Math.round(tHead), totalMs: Math.round(performance.now() - t0),
  }));
};

for (const [label, path] of [["effect-raw", effectPath], ["plain", plainPath]]) {
  await get(label, path);
  await get(label, path, "bytes=0-1023");
  await get(label, path, "bytes=15728000-");
  await get(label, path, "bytes=-100");
  await get(label, path, "bytes=99999999-");
  await get(label, path, "bytes=0-10,20-30");
}
await get("effect-raw no token", effectPath, undefined, false);
