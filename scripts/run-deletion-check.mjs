#!/usr/bin/env node
// The live deletion check on `skeleton` (#70): proves on the platform that a
// purge empties the inbox's R2 prefix, removes its dead letters and
// reconciliation rows, sets `purgedAt` and leaves a Durable Object that
// refuses as not provisioned; and records which fields our console lines carry
// in Workers Logs. The procedure lives in `deletion-check.ts`; this file wires
// it to Sigillo, the Cloudflare API, Wrangler, Email Sending, the agent API and
// the Workers Logs telemetry API. The runbook is "Live deletion check (#70)" in
// docs/features/12-retention-and-quotas.md.
//
// Without --yes it only prints the plan and touches nothing. With --yes it
// takes about 30 minutes (the purge waits 20 minutes for in-flight mail).
//
//   node scripts/run-deletion-check.mjs --sigillo-project <BNQ Agent Inbox> \
//     [--sigillo-env dev] [--manager-env ops] [--out findings.md] [--yes]
//
// Reads CLOUDFLARE_ACCOUNT_ID from --sigillo-env and the token manager from
// --manager-env. Mints its own token with scripts/mint-token.mjs and revokes
// it at the end; stores nothing in Sigillo. The findings hold no token,
// address, inbox id or log value; the console shows the token's id (to revoke
// it by hand if need be) and, on a failure, Cloudflare's or Wrangler's error.
// Ctrl-C stops the waits and still cleans up; press it twice to quit at once.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveStage } from "../stages.ts";
import {
  CALLER_WORKER_NAME, CHECK_TOKEN_HOURS, CHECK_TOKEN_PERMISSIONS, DEFAULT_TIMING,
  callerWranglerConfig, findingsMarkdown, runDeletionCheck, withCheckAccess,
} from "./deletion-check.ts";

const { values } = parseArgs({
  options: {
    stage: { type: "string", default: "skeleton" },
    "sigillo-project": { type: "string" },
    "sigillo-env": { type: "string", default: "dev" },
    "manager-env": { type: "string", default: "ops" },
    messages: { type: "string", default: "2" },
    out: { type: "string" },
    yes: { type: "boolean", default: false },
  },
});
// The check writes test rows into the stage's control database: never on production.
if (values.stage !== "skeleton") throw new Error("The live deletion check runs on `skeleton` only");
if (!values["sigillo-project"]) throw new Error("--sigillo-project is required (see the header of this script)");
const messages = Number(values.messages);
if (!Number.isInteger(messages) || messages < 1 || messages > 10) throw new Error("--messages must be 1 to 10");
// Only the stage row's names are used; the zone id and alert address are not needed here.
const stage = resolveStage(values.stage, { MAIL_ZONE_ID: "-", ALERT_EMAIL: "-" });
const project = values["sigillo-project"];
const API = "https://api.cloudflare.com/client/v4";
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const request = {
  sender: `test@send.${stage.mailDomain}`,
  allowlistEntry: `send.${stage.mailDomain}`,
  messages,
  timing: DEFAULT_TIMING,
};

console.log(`Live deletion check on ${stage.name} (${stage.prefix}):
  1. mint a ${CHECK_TOKEN_HOURS} h token with ${CHECK_TOKEN_PERMISSIONS.join(", ")} (account only);
  2. deploy the caller Worker ${CALLER_WORKER_NAME} (workers.dev, behind a fresh probe key) bound to
     ${stage.prefix}'s ProvisioningEntrypoint, ${stage.prefix}-mail, ${stage.prefix}-control and InboxDO;
  3. create a test inbox (allowlisting ${request.allowlistEntry}), a read-only principal and a one-day credential;
  4. seed one dead letter and one reconciliation row for it;
  5. send ${messages} messages from ${request.sender} and wait until the agent API lists them;
  6. delete the inbox and poll getInbox for purgedAt (every ${DEFAULT_TIMING.pollMs / 60_000} min, up to ${DEFAULT_TIMING.purgeTimeoutMs / 60_000} min);
  7. check purgedAt, the purpose, the R2 prefix, dead letters, reconciliation rows and the Durable Object;
  8. read Workers Logs since the start: field names and presence of $workers.event on our lines;
  9. revoke the credential, delete the principal, delete the caller Worker, revoke the token;
 10. print the findings section${values.out ? ` and write it to ${values.out}` : ""}.`);
if (!values.yes) {
  console.log("Dry run: nothing was read or changed. Rerun with --yes to run the check.");
  process.exit(0);
}

/** Runs a command with `input` on stdin; resolves with its stdout and stderr. Arguments never carry a secret. */
const run = (command, args, { input, env } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(command, args, { maxBuffer: 16 << 20, cwd: REPO_ROOT, env: env ?? process.env }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${command} ${args.slice(0, 2).join(" ")} failed: ${stderr.trim().slice(-2000) || error.message}`));
      else resolve({ stdout, stderr });
    });
    child.stdin.end(input ?? "");
  });
const sigilloGet = (name, env) =>
  run("sigillo", ["secrets", "get", name, "-p", project, "--env", env, "--raw"]).then(({ stdout }) => stdout.replace(/\r?\n$/, ""));

// The first Ctrl-C (or SIGTERM) makes every wait throw, so the cleanup in the
// procedure and in withCheckAccess still runs; a second one quits at once.
const stop = new AbortController();
let signals = 0;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (++signals > 1) process.exit(130);
    console.error("Stopping: cleaning up first (press Ctrl-C again to quit at once and clean up by hand).");
    stop.abort();
  });
}
const sleep = (ms) => new Promise((resolve, reject) => {
  if (stop.signal.aborted) return reject(new Error("interrupted"));
  const timer = setTimeout(resolve, ms);
  stop.signal.addEventListener("abort", () => {
    clearTimeout(timer);
    reject(new Error("interrupted"));
  }, { once: true });
});

const accountId = await sigilloGet("CLOUDFLARE_ACCOUNT_ID", values["sigillo-env"]);
const manager = await sigilloGet("CLOUDFLARE_TOKEN_MANAGER_API_TOKEN", values["manager-env"]);

/** One Cloudflare API call; a failure names the call and Cloudflare's errors, never a token. */
const cf = async (token, method, path, body) => {
  const response = await fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await response.json().catch(() => null);
  if (!response.ok || answer?.success !== true) {
    const error = new Error(`${method} ${path.replace(accountId, "<account>")} failed (${response.status}): ${JSON.stringify(answer?.errors ?? [])}`);
    error.status = response.status;
    throw error;
  }
  return answer.result;
};

const access = {
  async mintToken() {
    const { stdout, stderr } = await run("node", [
      "scripts/mint-token.mjs", "--name", `${stage.name} live deletion check`, "--hours", String(CHECK_TOKEN_HOURS),
      ...CHECK_TOKEN_PERMISSIONS.flatMap((group) => ["--account", group]),
    ], { input: manager, env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId } });
    const id = stderr.match(/minted token id (\S+),/)?.[1];
    const value = stdout.trim();
    if (!id || !value) throw new Error("mint-token.mjs printed no token id or value");
    // A new token can take a few seconds before every API accepts it.
    await sleep(10_000);
    return { id, value };
  },
  revokeToken: (id) => cf(manager, "DELETE", `/accounts/${accountId}/tokens/${id}`).then(() => undefined),
  async deployCaller(token) {
    const databases = await cf(token, "GET", `/accounts/${accountId}/d1/database?name=${encodeURIComponent(`${stage.prefix}-control`)}`);
    const database = databases.find((d) => d.name === `${stage.prefix}-control`);
    if (!database) throw new Error(`no D1 database ${stage.prefix}-control`);
    const key = randomBytes(32).toString("base64url");
    const config = callerWranglerConfig({
      prefix: stage.prefix,
      controlDatabaseId: database.uuid,
      probeKeySha256: createHash("sha256").update(key).digest("hex"),
      main: join(REPO_ROOT, "scripts", "deletion-check-caller.ts"),
    });
    const dir = await mkdtemp(join(tmpdir(), "deletion-check-"));
    try {
      await writeFile(join(dir, "wrangler.json"), JSON.stringify(config, null, 2));
      const { stdout } = await run("npx", ["wrangler", "deploy", "--config", join(dir, "wrangler.json")], {
        env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: accountId },
      });
      const url = stdout.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0];
      if (!url) throw new Error("wrangler deploy printed no workers.dev URL");
      // workers.dev can take a little while to answer for a new Worker: wait for its 401.
      for (let attempt = 0; ; attempt++) {
        const status = await fetch(url, { method: "POST" }).then((r) => r.status, () => 0);
        if (status === 401) break;
        if (attempt >= 24) throw new Error(`the caller Worker never answered (last status ${status})`);
        await sleep(5_000);
      }
      return { url, probeKey: key };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  async deleteCaller(token) {
    try {
      await cf(token, "DELETE", `/accounts/${accountId}/workers/scripts/${CALLER_WORKER_NAME}?force=true`);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  },
};

const callCaller = async ({ url, probeKey }, body) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${probeKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`caller ${body.op}${body.method ? ` ${body.method}` : ""} answered ${response.status}: ${JSON.stringify(answer)}`);
  return answer;
};

const ctx = () => ({
  schemaVersion: 1,
  organizationId: "deletion-check",
  actorUserId: "deletion-check",
  actorRole: "owner",
  impersonating: false,
  requestId: crypto.randomUUID(),
});

/** Raw Workers Logs events of the stage's Worker, page by page (as spikes/observability/logs.mjs). */
const telemetryEvents = async (token, from, to) => {
  const out = [];
  let offset;
  for (let page = 0; page < 20; page++) {
    const result = await cf(token, "POST", `/accounts/${accountId}/workers/observability/telemetry/query`, {
      queryId: `deletion-check-${Date.now()}`,
      timeframe: { from, to },
      view: "events",
      limit: 1000,
      ...(offset && { offset }),
      parameters: { datasets: [], filters: [{ key: "$metadata.service", operation: "eq", type: "string", value: stage.prefix }] },
    });
    const events = result?.events?.events ?? [];
    out.push(...events);
    if (events.length < 1000) break;
    offset = events.at(-1)?.$metadata?.id;
  }
  return out;
};

const ports = (token, caller) => ({
  caller: {
    rpc: async (method, input) => (await callCaller(caller, { op: "rpc", method, ctx: ctx(), input: { schemaVersion: 1, ...input } })).result,
    evidence: async (inboxId) => (await callCaller(caller, { op: "evidence", inboxId })).evidence,
    seed: async (inboxId) => void (await callCaller(caller, { op: "seed", inboxId })),
  },
  agent: {
    async listMessages(agentToken, inboxId) {
      const response = await fetch(`https://${stage.agentHostname}/v1/inboxes/${inboxId}/messages`, { headers: { authorization: `Bearer ${agentToken}` } });
      const body = await response.json().catch(() => null);
      return { status: response.status, messages: Array.isArray(body?.messages) ? body.messages.length : 0 };
    },
  },
  mail: {
    async send({ from, to, subject, body }) {
      const mime = [
        `From: Deletion Check <${from}>`,
        `To: ${to}`,
        `Subject: ${subject}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${crypto.randomUUID()}@send.${stage.mailDomain}>`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "",
        body,
        "",
      ].join("\r\n");
      await cf(token, "POST", `/accounts/${accountId}/email/sending/send_raw`, { from, recipients: [to], mime_message: mime });
    },
  },
  logs: { events: (from, to) => telemetryEvents(token, from, to) },
  now: () => Date.now(),
  sleep,
  log: (line) => console.log(line),
});

try {
  const report = await withCheckAccess(access, (line) => console.log(line), (token, caller) => runDeletionCheck(request, ports(token, caller)));
  const markdown = findingsMarkdown(report, new Date());
  if (values.out) await writeFile(values.out, markdown);
  console.log(`\n${markdown}`);
  if (!report.passed) process.exit(1);
} catch (error) {
  console.error(`The check stopped: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
