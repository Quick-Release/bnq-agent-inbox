/**
 * The release guard's checks answered by git and the GitHub CLI, on the
 * operator's workstation (Node only; `alchemy.run.ts` imports it, the Workers
 * tests do not). `gh` must be signed in to read the repository's check runs.
 */
import { CI_CHECK_NAME, type ReleaseChecks } from "./production-guard.ts";

type ExecFileSync = (
  file: string,
  args: ReadonlyArray<string>,
  options: { readonly encoding: "utf8"; readonly stdio: ReadonlyArray<"ignore" | "pipe"> },
) => string;

// Through `getBuiltinModule`: the project's types are the Workers types, which
// declare `process` but not Node's modules.
const { execFileSync } = process.getBuiltinModule("node:child_process") as { readonly execFileSync: ExecFileSync };

const run = (file: string, args: ReadonlyArray<string>): string =>
  execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export const gitReleaseChecks: ReleaseChecks = {
  uncommittedChanges: () => run("git", ["status", "--porcelain"]).split("\n").filter((line) => line !== ""),
  currentBranch: () => {
    try {
      return run("git", ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    } catch {
      return undefined; // detached HEAD
    }
  },
  head: () => run("git", ["rev-parse", "HEAD"]),
  // Asks the remote, so a stale local `origin/main` cannot pass.
  originMain: () => run("git", ["ls-remote", "origin", "refs/heads/main"]).split(/\s/)[0] || undefined,
  // `{owner}/{repo}` is filled in by `gh` from the checkout's remote.
  ciConclusions: (commit) =>
    JSON.parse(
      run("gh", ["api", `repos/{owner}/{repo}/commits/${commit}/check-runs?check_name=${CI_CHECK_NAME}`, "--jq", "[.check_runs[].conclusion]"]),
    ) as ReadonlyArray<string | null>,
};
