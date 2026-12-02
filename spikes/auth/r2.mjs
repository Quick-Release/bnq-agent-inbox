#!/usr/bin/env node
// Spike 0004: list and fetch raw messages from the skeleton's EU bucket via the
// Cloudflare REST API, and print each message's header block (headers only).
//   node r2.mjs list            -> keys with size and upload time
//   node r2.mjs get <key> [n]   -> first n header lines (default all headers)
//   node r2.mjs raw <key> > f   -> whole object
const A = process.env.CLOUDFLARE_ACCOUNT_ID, B = "bnq-agent-inbox-skeleton-mail";
if (!A) throw new Error("Set CLOUDFLARE_ACCOUNT_ID");
const base = `https://api.cloudflare.com/client/v4/accounts/${A}/r2/buckets/${B}/objects`;
const h = { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "cf-r2-jurisdiction": "eu" };
const [cmd, key, n] = process.argv.slice(2);
if (cmd === "list") {
  const r = await (await fetch(`${base}?per_page=1000`, { headers: h })).json();
  if (!r.success) throw Error(JSON.stringify(r.errors));
  for (const o of r.result.sort((x, y) => x.last_modified.localeCompare(y.last_modified))) console.log(o.last_modified, o.size, o.key);
} else if (cmd !== "del") {
  const res = await fetch(`${base}/${encodeURIComponent(key)}`, { headers: h });
  if (!res.ok) throw Error(`${res.status} ${await res.text()}`);
  const text = await res.text();
  if (cmd === "raw") { process.stdout.write(text); process.exit(0); }
  const end = text.search(/\r?\n\r?\n/);
  const lines = text.slice(0, end).split(/\r?\n(?![ \t])/);
  console.log(lines.slice(0, n ? Number(n) : lines.length).join("\n"));
}
// node r2.mjs del <key>  (teardown)
if (cmd === "del") { const r = await fetch(`${base}/${encodeURIComponent(key)}`, { method: "DELETE", headers: h }); console.log(r.status); }
