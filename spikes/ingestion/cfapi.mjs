#!/usr/bin/env node
// Tiny Cloudflare API helper for spike 0003, run under `sigillo run` with
// CLOUDFLARE_API_TOKEN set:  node cfapi.mjs GET /zones/<id>/dns_records [json-body]
// Prints the JSON result (or the error) on stdout.
import { readFileSync } from "node:fs";
const [method, path, rawBody] = process.argv.slice(2);
const body = rawBody?.startsWith("@") ? readFileSync(rawBody.slice(1), "utf8") : rawBody;
const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
  method,
  headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
  body,
});
const text = await res.text();
let d;
try { d = JSON.parse(text); } catch { console.log(res.status, text); process.exit(1); }
if (!d.success) { console.log(res.status, JSON.stringify(d.errors)); process.exit(1); }
console.log(JSON.stringify(d.result, null, 1));
