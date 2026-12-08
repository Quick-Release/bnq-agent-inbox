import { describe, expect, it } from "vitest";
import { guardRelease, type ReleaseChecks } from "../production-guard.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

/** A clean `main` at `origin/main`, whose CI passed; each test changes one thing. */
const released = (overrides: Partial<ReleaseChecks> = {}): ReleaseChecks => ({
  uncommittedChanges: () => [],
  currentBranch: () => "main",
  head: () => COMMIT,
  originMain: () => COMMIT,
  ciConclusions: (commit) => (commit === COMMIT ? ["success"] : []),
  ...overrides,
});

describe("production deploy guard (ADR 0012)", () => {
  it("lets a clean main at origin/main whose CI passed deploy", () => {
    expect(() => guardRelease(released())).not.toThrow();
  });

  it("refuses a working tree with uncommitted or untracked changes", () => {
    expect(() => guardRelease(released({ uncommittedChanges: () => [" M alchemy.run.ts", "?? notes.txt"] }))).toThrow(
      "the working tree is not clean (2 changed paths)",
    );
  });

  it("refuses a branch other than main, and a detached HEAD", () => {
    expect(() => guardRelease(released({ currentBranch: () => "feat/ops-63-stage-table" }))).toThrow(
      "HEAD is on 'feat/ops-63-stage-table', not main",
    );
    expect(() => guardRelease(released({ currentBranch: () => undefined }))).toThrow("HEAD is detached, not on main");
  });

  it("refuses a commit that is not origin/main", () => {
    expect(() => guardRelease(released({ originMain: () => "fedcba9876543210fedcba9876543210fedcba98" }))).toThrow(
      `HEAD ${COMMIT.slice(0, 12)} is not origin/main (fedcba987654)`,
    );
    expect(() => guardRelease(released({ originMain: () => undefined }))).toThrow(
      `HEAD ${COMMIT.slice(0, 12)} is not origin/main (none)`,
    );
  });

  it("refuses a commit without passing CI: none ran, one failed, or one is still running", () => {
    expect(() => guardRelease(released({ ciConclusions: () => [] }))).toThrow(
      `CI has not passed for ${COMMIT.slice(0, 12)} (no 'check' run)`,
    );
    expect(() => guardRelease(released({ ciConclusions: () => ["failure"] }))).toThrow(
      `CI has not passed for ${COMMIT.slice(0, 12)} (failure)`,
    );
    expect(() => guardRelease(released({ ciConclusions: () => ["success", null] }))).toThrow(
      `CI has not passed for ${COMMIT.slice(0, 12)} (success, in progress)`,
    );
  });

  it("names every reason at once", () => {
    expect(() =>
      guardRelease(released({ uncommittedChanges: () => ["?? x"], currentBranch: () => "dev", ciConclusions: () => ["cancelled"] })),
    ).toThrow(
      "Refusing to deploy production: the working tree is not clean (1 changed paths); HEAD is on 'dev', not main; " +
        `CI has not passed for ${COMMIT.slice(0, 12)} (cancelled)`,
    );
  });

  it("refuses when CI cannot be checked, for example gh signed out, and still names the other reasons", () => {
    const signedOut = () => {
      throw new Error("gh: To get started with GitHub CLI, please run: gh auth login");
    };
    expect(() => guardRelease(released({ currentBranch: () => "dev", ciConclusions: signedOut }))).toThrow(
      "Refusing to deploy production: HEAD is on 'dev', not main; CI could not be checked " +
        "(gh: To get started with GitHub CLI, please run: gh auth login)",
    );
  });
});
