#!/usr/bin/env node
// node scripts/run-assistant-quality.mjs --set tuning|held_out|fresh|last|final|languages [--rounds 3] [--drafts]
// Runs the made-up mail through the assistant's own code against Workers AI
// (ADR 0020). Needs a short-lived token with account "Workers AI Read". Exits 1
// when a mark is missed. --drafts prints every draft, for a person to judge.
import { parseArgs } from "node:util";
import { leftToTheModel, marks, runQuality } from "./assistant-quality.ts";
import { MADE_UP_MAIL } from "../test/fixtures/assistant-mail.ts";

const { values } = parseArgs({ options: { set: { type: "string" }, rounds: { type: "string", default: "3" }, drafts: { type: "boolean", default: false } } });
if (!["tuning", "held_out", "fresh", "last", "final", "languages"].includes(values.set)) throw new Error("--set tuning, held_out, fresh, last, final or languages");
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
if (!token || !account) throw new Error("missing scoped token or account id");

const models = {
  run: async (model, input, { signal }) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(input), signal,
    });
    const answer = await response.json();
    if (!response.ok || !answer.success) throw new Error(`${answer.errors?.[0]?.code ?? response.status}`);
    if (process.env.SHOW_ANSWERS && answer.result.answers) {
      console.log(JSON.stringify([(input.state.message ?? input.state.draft).slice(0, 50), Object.fromEntries(Object.entries(answer.result.answers).map(([id, { noul }]) => [id, Number(noul?.toFixed(2))]))]));
    }
    return answer.result;
  },
};
const mail = MADE_UP_MAIL.filter(({ set }) => set === values.set);
console.log(`privacy requests the word list leaves to the model: ${leftToTheModel(mail).join(", ") || "none"}`);
const results = await runQuality(mail, Number(values.rounds), models);
for (const { mail: one, round, sorting, ms } of results) {
  console.log(`${one.id} #${round} ${sorting.outcome}${sorting.reason ? `:${sorting.reason}` : sorting.code ? `:${sorting.code}` : ""} ${ms}ms`);
  if (values.drafts && round === 1 && sorting.draft) console.log(`  > ${one.text.replaceAll("\n", "\n  > ")}\n\n  ${sorting.draft.replaceAll("\n", "\n  ")}\n`);
}
const report = marks(results);
for (const { name, cases, reached, needed, passed } of report) console.log(`${passed ? "PASS" : "FAIL"} ${name}: ${(reached * 100).toFixed(0)}% of ${cases} (needed ${needed * 100}%)`);
process.exitCode = report.every(({ passed }) => passed) ? 0 : 1;
