#!/usr/bin/env node
// Rotates a stage's DNS-read token (ADR 0008, amended): mints the new
// non-expiring token, saves it in Sigillo and copies it to Secrets Store,
// checks one address lookup with the host check's own code, revokes the old
// token by the id kept in Sigillo, records the new id and date, and opens a
// reminder issue due in 11 months. The steps live in `dns-read-rotation.ts`;
// this file wires them to Sigillo, the Cloudflare API and `gh`. No token value
// is printed. How to create the token for a new stage, and when to rotate:
// "DNS-read token lifecycle" in docs/agents/cloudflare-credentials.md.
//
// Without --yes it only prints the plan and touches nothing.
//
//   node scripts/rotate-dns-read-token.mjs --stage skeleton --check-host quickcloud.dev \
//     --sigillo-project <BNQ Agent Inbox> --sigillo-env dev [--manager-env ops] [--yes]
//
// Reads from the stage's Sigillo env: CLOUDFLARE_ACCOUNT_ID, MAIL_ZONE_ID and
// the token's value and id; and the token manager from --manager-env (`ops`).
// The reminder issue goes to this repository on GitHub.
import { execFile } from "node:child_process";
import { parseArgs } from "node:util";
import { dnsReadTokenNames, reminderDueDate, rotateDnsReadToken, STORE_PROPAGATION_MS } from "./dns-read-rotation.ts";

const { values } = parseArgs({
  options: {
    stage: { type: "string" },
    "check-host": { type: "string" },
    "sigillo-project": { type: "string" },
    "sigillo-env": { type: "string" },
    "manager-env": { type: "string", default: "ops" },
    yes: { type: "boolean", default: false },
  },
});
for (const option of ["stage", "check-host", "sigillo-project", "sigillo-env"]) {
  if (!values[option]) throw new Error(`--${option} is required (see the header of this script)`);
}
const stage = values.stage;
const checkHost = values["check-host"];
const project = values["sigillo-project"];
const env = values["sigillo-env"];
const REPO = "Quick-Release/bnq-agent-inbox";
const names = dnsReadTokenNames(stage);
const today = new Date();

/** Runs a command with `input` on stdin; resolves with its stdout. Arguments never carry a secret. */
const run = (command, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(command, args, { maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${command} ${args.slice(0, 3).join(" ")} failed: ${stderr.trim() || error.message}`));
      else resolve(stdout);
    });
    child.stdin.end(input ?? "");
  });
const sigilloGet = (name, slug) => run("sigillo", ["secrets", "get", name, "-p", project, "--env", slug, "--raw"]).then((v) => v.replace(/\r?\n$/, ""));

console.log(`Rotating the ${stage} DNS-read token (Sigillo env ${env}, Secrets Store ${names.value}):
  1. mint a new token with DNS Read on MAIL_ZONE_ID only, never expiring;
  2. save it in Sigillo as ${names.value} and copy it to Secrets Store;
  3. check that the host check finds ${checkHost} with it (on failure: put the old token back, revoke the new one);
  4. wait ${STORE_PROPAGATION_MS / 1000} s for the Worker, then revoke the old token by ${names.id};
  5. record ${names.id} and ${names.createdOn} (${today.toISOString().slice(0, 10)});
  6. open the issue "Rotate the ${stage} DNS-read token by ${reminderDueDate(today)}".`);
if (!values.yes) {
  console.log("Dry run: nothing was read or changed. Rerun with --yes to rotate.");
  process.exit(0);
}

try {
  await rotateDnsReadToken(
    {
      stage,
      accountId: await sigilloGet("CLOUDFLARE_ACCOUNT_ID", env),
      zoneId: await sigilloGet("MAIL_ZONE_ID", env),
      checkHost,
      managerToken: await sigilloGet("CLOUDFLARE_TOKEN_MANAGER_API_TOKEN", values["manager-env"]),
      today,
    },
    {
      cloudflare: { fetch: (input, init) => fetch(input, init) },
      vault: {
        get: (name) => sigilloGet(name, env),
        set: async (name, value) => void (await run("sigillo", ["secrets", "set", name, "-p", project, "--env", env], value)),
      },
      issues: { open: async (title, body) => (await run("gh", ["issue", "create", "--repo", REPO, "--title", title, "--body-file", "-"], body)).trim() },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: (line) => console.log(line),
    },
  );
} catch (error) {
  console.error(`Rotation failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
