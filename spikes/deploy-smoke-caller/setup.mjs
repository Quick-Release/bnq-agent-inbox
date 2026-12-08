// Creates the smoke inbox, a read-only and a read+act principal with grants,
// and one credential each. Tokens go to Sigillo `dev` on stdin (never printed,
// never on disk); everything else (ids) is printed as JSON.
//   sigillo run -p <project> --env dev --command 'SMOKE_CALLER_URL=… node setup.mjs <localPart>'
import { spawnSync } from "node:child_process";
import { rpc } from "./rpc.mjs";

const localPart = process.argv[2] ?? "smoke-agent-api";
const project = process.env.SIGILLO_PROJECT;
if (!project) { console.error("Set SIGILLO_PROJECT to the Sigillo project id"); process.exit(1); }
const must = (step, res) => {
  if (!res.result?.ok) { console.error(step, JSON.stringify(res)); process.exit(1); }
  return res.result;
};
const store = (name, value) => {
  const r = spawnSync("sigillo", ["secrets", "set", name, "-p", project, "--env", "dev"], { input: value, stdio: ["pipe", "ignore", "inherit"] });
  if (r.status !== 0) throw new Error(`sigillo set ${name} failed`);
};

// With INBOX_ID set, reuse that inbox (for example one created while a DNS
// wildcard was lifted: the host check refuses every name under a wildcard).
const created = process.env.INBOX_ID
  ? await rpc("getInbox", { inboxId: process.env.INBOX_ID })
  : await rpc("createInbox", { localPart, purpose: "Smoke test of the first Agent API deploy (quickcloud.dev test zone)." });
const inbox = must("createInbox/getInbox", created).inbox;
console.log("inbox", created.wallMs, "ms (rpc", created.ms, "ms)", inbox.address);
must("addAllowlistEntries", await rpc("addAllowlistEntries", { inboxId: inbox.inboxId, entries: ["send.quickcloud.dev"] }));

const out = { inboxId: inbox.inboxId, address: inbox.address, principals: {} };
for (const [role, scopes] of [["reader", ["read"]], ["actor", ["read", "act"]]]) {
  const p = must(`createPrincipal ${role}`, await rpc("createPrincipal", { name: `smoke-${role}`, description: `Agent API smoke test, ${scopes.join("+")}` })).principal;
  must(`setGrant ${role}`, await rpc("setGrant", { principalId: p.principalId, inboxId: inbox.inboxId, scopes }));
  const issued = must(`issueCredential ${role}`, await rpc("issueCredential", { principalId: p.principalId, label: `smoke ${role}`, ttlDays: 1 }));
  store(`AGENT_API_SMOKE_${role.toUpperCase()}_TOKEN`, issued.token);
  out.principals[role] = { principalId: p.principalId, keyId: issued.credential.keyId, expiresAt: issued.credential.expiresAt };
}
console.log(JSON.stringify(out, null, 1));
