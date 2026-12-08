#!/usr/bin/env node
// Spike 0007 (throwaway): one SQL API query. `{account}` in the SQL becomes the account tag.
//   node sql.mjs "SELECT COUNT(*) AS value FROM logs.workersLogs WHERE accountTag = '{account}' AND timestamp >= NOW() - INTERVAL '1' HOUR"
// Needs CLOUDFLARE_API_TOKEN (Account Analytics Read) and CLOUDFLARE_ACCOUNT_ID.
const sql = process.argv[2].replaceAll("{account}", process.env.CLOUDFLARE_ACCOUNT_ID);
const r = await fetch("https://api.cloudflare.com/client/v4/analytics/sql", {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "text/plain" },
  body: sql,
});
const t = await r.text();
try { console.log(r.status, JSON.stringify(JSON.parse(t), null, 1)); } catch { console.log(r.status, t); }
