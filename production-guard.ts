/**
 * The release guard (ADR 0012): a stage with `releaseGuard` (production)
 * deploys only from a clean `main` that equals `origin/main`, at a commit
 * whose CI passed. The checks are passed in, so the rule is tested without
 * git or GitHub; `production-guard-git.ts` answers them for real.
 */

/**
 * The GitHub Actions job whose check run must have succeeded on the commit.
 * The CI workflow (#62) must keep a job with this name (a job's check run is
 * named after its `name:`, or its id when it has none).
 */
export const CI_CHECK_NAME = "check";

/** What the guard asks of the checkout and of GitHub. */
export interface ReleaseChecks {
  /** `git status --porcelain` lines: modified, staged and untracked paths. */
  readonly uncommittedChanges: () => ReadonlyArray<string>;
  /** The checked-out branch, or `undefined` on a detached `HEAD`. */
  readonly currentBranch: () => string | undefined;
  readonly head: () => string;
  /** `main` on the remote as it is now (not a possibly stale local `origin/main`), or `undefined` if absent. */
  readonly originMain: () => string | undefined;
  /** The conclusions of the commit's `CI_CHECK_NAME` check runs (`null` while one runs). */
  readonly ciConclusions: (commit: string) => ReadonlyArray<string | null>;
}

const short = (commit: string) => commit.slice(0, 12);

/** Why CI does not clear `commit`, or `undefined` when every `CI_CHECK_NAME` run succeeded. */
const ciVerdict = (checks: ReleaseChecks, commit: string): string | undefined => {
  let conclusions: ReadonlyArray<string | null>;
  try {
    conclusions = checks.ciConclusions(commit);
  } catch (error) {
    return `CI could not be checked (${error instanceof Error ? error.message.trim() : String(error)})`;
  }
  if (conclusions.length > 0 && conclusions.every((conclusion) => conclusion === "success")) return undefined;
  const seen = conclusions.length === 0 ? `no '${CI_CHECK_NAME}' run` : conclusions.map((c) => c ?? "in progress").join(", ");
  return `CI has not passed for ${short(commit)} (${seen})`;
};

/** Refuses with every reason found; returns when the deploy may go ahead. */
export const guardRelease = (checks: ReleaseChecks): void => {
  const reasons: string[] = [];
  const changes = checks.uncommittedChanges();
  if (changes.length > 0) reasons.push(`the working tree is not clean (${changes.length} changed paths)`);
  const branch = checks.currentBranch();
  if (branch === undefined) reasons.push("HEAD is detached, not on main");
  else if (branch !== "main") reasons.push(`HEAD is on '${branch}', not main`);
  const head = checks.head();
  const originMain = checks.originMain();
  if (head !== originMain) reasons.push(`HEAD ${short(head)} is not origin/main (${originMain === undefined ? "none" : short(originMain)})`);
  const ci = ciVerdict(checks, head);
  if (ci !== undefined) reasons.push(ci);
  if (reasons.length > 0) throw new Error(`Refusing to deploy production: ${reasons.join("; ")}`);
};
