import { describe, expect, it } from "vitest";
import workflow from "../.github/workflows/ci.yml?raw";

/**
 * CI checks every push and pull request and never deploys (ADR 0012). The
 * production deploy guard asks `gh` whether the check run named `check`
 * passed for the commit it deploys, so that name is part of a contract.
 */
describe("the CI workflow", () => {
  it("runs on every push and pull request", () => {
    expect(workflow).toMatch(/^on:\n {2}push:\n {2}pull_request:\n/m);
  });

  it("is one job whose check run is named `check`", () => {
    expect(workflow).toMatch(/^jobs:\n {2}check:\n {4}name: check\n/m);
    expect(workflow.match(/^ {2}[\w-]+:\n {4}(?:name|runs-on):/gm)).toHaveLength(1);
  });

  it("installs, typechecks, checks the contract hash and runs the tests", () => {
    const runs = [...workflow.matchAll(/^ {8}run: (.+)$/gm)].map((match) => match[1]);
    expect(runs).toEqual([
      "npm ci",
      "npm run typecheck",
      "npx vitest run test/provisioning-contract.test.ts",
      "npm test",
    ]);
  });

  it("holds no secret and no Cloudflare credential", () => {
    const withoutComments = workflow.replace(/\s*#.*$/gm, "");
    expect(withoutComments).not.toMatch(/\bsecrets\b|\benv:|CLOUDFLARE|ALCHEMY|SIGILLO/i);
  });

  it("can only read the repository", () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
  });
});
