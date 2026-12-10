#!/usr/bin/env node
// The sub-processor watch's scheduled run (#138): fetches Cloudflare's feed
// and both list pages, compares them with the state, and opens or comments on
// issues. The logic lives in `subprocessor-watch.ts`; this file wires it to
// the state file, `fetch` and GitHub's REST API. Run by
// `.github/workflows/subprocessor-watch.yml`, which reads `state.json` from
// the orphan branch `subprocessor-watch-state` before the run and commits it
// back after.
//
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo WATCH_ASSIGNEE=<login> \
//     node scripts/run-subprocessor-watch.mjs --state state.json [--baseline] [--dry-run]
//
// --baseline builds the first state (only when there is none) and opens nothing.
// --dry-run fetches and prints what it would post; it writes nothing anywhere.
// A missing state, a challenge page or a fake-alarm guard fails the run.
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { FEED_URL, LABEL, PAGES, WatchFailure, keyMarker, runWatch } from "./subprocessor-watch.ts";

const { values } = parseArgs({
  options: {
    state: { type: "string" },
    baseline: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
});
if (!values.state) throw new Error("--state <path to state.json> is required");
const statePath = values.state;
const dryRun = values["dry-run"];
const repository = process.env.GITHUB_REPOSITORY;
const token = process.env.GITHUB_TOKEN;
const assignee = process.env.WATCH_ASSIGNEE;
if (!dryRun && (!repository || !token || !assignee)) throw new Error("GITHUB_REPOSITORY, GITHUB_TOKEN and WATCH_ASSIGNEE are required (or use --dry-run)");

const get = async (url) => {
  const response = await fetch(url, { headers: { "user-agent": "bnq-agent-inbox subprocessor-watch", accept: "*/*" }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new WatchFailure(`${url}: HTTP ${response.status}`);
  return response.text();
};

const github = async (method, path, body) => {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "bnq-agent-inbox subprocessor-watch",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw Object.assign(new Error(`GitHub ${method} ${path}: HTTP ${response.status} ${await response.text()}`), { status: response.status });
  return response.status === 204 ? null : response.json();
};

/** Every page of a list endpoint. */
const all = async (path) => {
  const items = [];
  for (let page = 1; ; page++) {
    const batch = await github("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    items.push(...batch);
    if (batch.length < 100) return items;
  }
};

/** The issue-key search: the watch's labelled issues (open or closed), their bodies and comments. */
const findByKey = async (key) => {
  const marker = keyMarker(key);
  for (const issue of await all(`/repos/${repository}/issues?labels=${LABEL}&state=all`)) {
    if (issue.body?.includes(marker)) return issue.number;
    if (issue.comments > 0 && (await all(`/repos/${repository}/issues/${issue.number}/comments`)).some((comment) => comment.body?.includes(marker))) return issue.number;
  }
  return null;
};

const ensureLabel = async () => {
  try {
    await github("GET", `/repos/${repository}/labels/${LABEL}`);
  } catch (error) {
    if (error.status !== 404) throw error;
    await github("POST", `/repos/${repository}/labels`, { name: LABEL, color: "d93f0b", description: "Cloudflare sub-processor change to pass on (sub-processor watch)" });
  }
};

const ports = {
  readState: async () => {
    try {
      return JSON.parse(await readFile(statePath, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  },
  writeState: async (state) => {
    if (dryRun) return;
    await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
  },
  fetchRaw: async () => {
    const [feed, services, professional] = await Promise.all([get(FEED_URL), get(PAGES.services), get(PAGES.professional)]);
    return { feed, services, professional };
  },
  github: dryRun
    ? {
        findByKey: async () => null,
        openIssue: async ({ title, body }) => (console.log(`--- would open: ${title}\n\n${body}\n`), 0),
        comment: async (issue, body) => console.log(`--- would comment on #${issue}:\n\n${body}\n`),
      }
    : {
        findByKey,
        openIssue: async (issue) => {
          await ensureLabel();
          return (await github("POST", `/repos/${repository}/issues`, issue)).number;
        },
        comment: async (issue, body) => {
          await github("POST", `/repos/${repository}/issues/${issue}/comments`, { body });
        },
      },
  now: () => Date.now(),
  log: (line) => console.log(line),
};

try {
  const { opened, commented } = await runWatch(ports, { baseline: values.baseline, assignee: assignee ?? "" });
  console.log(`opened: ${opened.map((n) => `#${n}`).join(", ") || "none"}; commented: ${commented.map((n) => `#${n}`).join(", ") || "none"}`);
} catch (error) {
  if (!(error instanceof WatchFailure)) throw error;
  console.error(`::error::sub-processor watch: ${error.message}`);
  process.exit(1);
}
