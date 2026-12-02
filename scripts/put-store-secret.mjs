#!/usr/bin/env node
// Copies one secret from Sigillo into the account's Cloudflare Secrets Store
// (ADR 0008). The value comes on stdin and is never printed or written to disk.
// Creates the secret if missing, otherwise replaces its value (same secret id).
//
//   sigillo secrets get NAME -p <project> --env <env> --raw \
//     | sigillo run -p <project> --env dev --command \
//         'CLOUDFLARE_API_TOKEN=$X node scripts/put-store-secret.mjs STORE_SECRET_NAME'
//
// Needs CLOUDFLARE_API_TOKEN (Secrets Store Read/Write) and CLOUDFLARE_ACCOUNT_ID.
// Optional STORE_NAME (default: default_secrets_store).
const name = process.argv[2];
if (!name || !/^[A-Za-z0-9_]+$/.test(name)) throw new Error("usage: put-store-secret.mjs SECRET_NAME (letters, digits, _)");
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, STORE_NAME = "default_secrets_store" } = process.env;
if (!token || !account) throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required");
const value = (await new Response(process.stdin).text()).replace(/\r?\n$/, "");
if (!value) throw new Error("empty value on stdin");

const base = `https://api.cloudflare.com/client/v4/accounts/${account}/secrets_store/stores`;
const call = async (method, url, body) => {
  const r = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d?.success) throw new Error(`${method} ${url.replace(base, "")} failed (${r.status}): ${JSON.stringify(d?.errors ?? [])}`);
  return d.result;
};

const store = (await call("GET", `${base}?per_page=100`)).find((s) => s.name === STORE_NAME);
if (!store) throw new Error(`no Secrets Store named ${STORE_NAME}; create it once in the dashboard or API`);
const existing = (await call("GET", `${base}/${store.id}/secrets?search=${encodeURIComponent(name)}&per_page=100`)).find((s) => s.name === name);
if (existing) {
  await call("PATCH", `${base}/${store.id}/secrets/${existing.id}`, { value });
  console.log(`updated ${name} in ${STORE_NAME} (store ${store.id}, secret ${existing.id})`);
} else {
  const [created] = await call("POST", `${base}/${store.id}/secrets`, [{ name, value, scopes: ["workers"], comment: "bnq-agent-inbox, from Sigillo" }]);
  console.log(`created ${name} in ${STORE_NAME} (store ${store.id}, secret ${created.id})`);
}
