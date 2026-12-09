import { describe, expect, it } from "vitest";
import workflow from "../.github/workflows/ci.yml?raw";
import contractWorkflow from "../.github/workflows/contract.yml?raw";

/**
 * CI checks every push and pull request and never deploys (ADR 0012). The
 * production deploy guard (#63) asks `gh` whether every check run named
 * `check` passed for the commit it deploys (`CI_CHECK_NAME`), so the job name
 * is a contract; the workflow name is pinned with it so the two stay found
 * together. The rest is pinned only as far as the ticket asks.
 */
const withoutCommentsOf = (yaml: string) => yaml.replace(/\s*#.*$/gm, "");
const withoutComments = withoutCommentsOf(workflow);

describe("the CI workflow", () => {
  it("runs on every push and pull request", () => {
    expect(withoutComments).toMatch(/^on:\n(?: {2}\S.*\n)*? {2}push:\s*$/m);
    expect(withoutComments).toMatch(/^on:\n(?: {2}\S.*\n)*? {2}pull_request:\s*$/m);
  });

  it("keeps the names the deploy guard checks: workflow `ci`, job `check`", () => {
    expect(withoutComments).toMatch(/^name: ci$/m);
    expect(withoutComments).toMatch(/^jobs:\n {2}check:\n(?: {4}.*\n)*? {4}name: check$/m);
  });

  it("installs, typechecks, lints, checks the contract hash and runs the tests", () => {
    const runs = [...withoutComments.matchAll(/^\s+run: (.+)$/gm)].map((match) => match[1]);
    expect(runs).toEqual(expect.arrayContaining([
      "npm ci",
      "npm run typecheck",
      "npm run lint",
      "npx vitest run test/provisioning-contract.test.ts",
      "npm test",
    ]));
  });

  it("holds no secret and no Cloudflare credential", () => {
    expect(withoutComments).not.toMatch(/\bsecrets\b|CLOUDFLARE|ALCHEMY|SIGILLO|_TOKEN\b|API_KEY/i);
  });

  it("can only read the repository", () => {
    expect(withoutComments).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
  });
});

describe("the contract workflow", () => {
  const contract = withoutCommentsOf(contractWorkflow);

  it("names no job `check`, which only the CI workflow may use", () => {
    expect(contract).not.toMatch(/^ {4}name: check$/m);
    expect(contract).not.toMatch(/^ {2}check:$/m);
  });

  it("fails a pull request that changes the contract without the contract-change label", () => {
    expect(contract).toMatch(/types: \[opened, synchronize, reopened, labeled, unlabeled\]/);
    expect(contract).toContain("git diff --quiet \"$BASE\" HEAD -- src/contract/provisioning.ts");
    expect(contract).toContain("contains(github.event.pull_request.labels.*.name, 'contract-change')");
  });

  it("holds no secret and can only read the repository", () => {
    expect(contract).not.toMatch(/\bsecrets\b|CLOUDFLARE|ALCHEMY|SIGILLO|_TOKEN\b|API_KEY/i);
    expect(contract).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
  });
});
