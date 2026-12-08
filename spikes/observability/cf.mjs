#!/usr/bin/env node
// Spike 0007 (throwaway): one Cloudflare API call.
//   node cf.mjs GET /accounts/{account}/analytics/sql/introspection
//   node cf.mjs POST /accounts/{account}/... '{"json":1}'   (or @file.json, or a raw SQL string with --text)
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (injected by `sigillo run`).
import { readFileSync } from "node:fs";
const [method, path, arg, flag] = process.argv.slice(2);
const A = process.env.CLOUDFLARE_ACCOUNT_ID;
const url = `https://api.cloudflare.com/client/v4${path.replaceAll("{account}", A).replaceAll("{zone}", process.env.MAIL_ZONE_ID ?? "")}`;
const raw = arg === undefined ? undefined : arg.startsWith("@") ? readFileSync(arg.slice(1), "utf8") : arg;
const text = flag === "--text";
const r = await fetch(url, {
  method,
  headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": text ? "text/plain" : "application/json" },
  body: raw,
});
const t = await r.text();
try { console.log(r.status, JSON.stringify(JSON.parse(t), null, 1)); } catch { console.log(r.status, t); }
