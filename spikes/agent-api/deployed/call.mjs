#!/usr/bin/env node
// Calls one probe route. Secrets come only from the environment (run under
// `sigillo run`): PROBE_KEY for /probe/*, AGENT_TOKEN for a bearer token.
//   node call.mjs [-X POST] [--bearer] [--raw] [-H name:value] <path?query>
// PROBE_URL is the workers.dev URL. Prints status and body (JSON pretty).
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    X: { type: "string", default: "GET" },
    bearer: { type: "boolean", default: false },
    raw: { type: "boolean", default: false },
    H: { type: "string", multiple: true, default: [] },
    data: { type: "string" },
  },
});
const path = positionals[0] ?? "/";
const headers = {};
if (path.startsWith("/probe/")) headers["x-probe-key"] = process.env.PROBE_KEY ?? "";
if (values.bearer) headers.authorization = `Bearer ${process.env.AGENT_TOKEN ?? ""}`;
for (const h of values.H) {
  const i = h.indexOf(":");
  headers[h.slice(0, i).trim()] = h.slice(i + 1).trim();
}
const response = await fetch(process.env.PROBE_URL + path, { method: values.X, headers, body: values.data });
const text = await response.text();
if (values.raw) {
  process.stdout.write(text);
} else {
  console.log(response.status, [...response.headers].filter(([k]) => /^(content-|cf-placement|retry-after|www-authenticate|server-timing)/.test(k)).map(([k, v]) => `${k}: ${v}`).join("; "));
  try {
    console.log(JSON.stringify(JSON.parse(text), null, 1));
  } catch {
    console.log(text.slice(0, 2000));
  }
}
