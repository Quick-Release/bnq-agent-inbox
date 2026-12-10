/**
 * The balancing test (#144) is the Art. 6(1)(f) basis for the Provider's own
 * service data, which the controller Art. 30 record relies on (#112 A3). It
 * covers the IP block (T01), abuse reports (T04), and the address tombstones
 * and control audit kept after termination (DPA S6(f)); it excludes the
 * invocation logs, which are the organization's data (#114 E1); and it says
 * NIS2 scope was not checked. Its periods must be the ones the code and the
 * controller record state.
 */
import { describe, expect, it } from "vitest";
import record from "../docs/data-protection/art30-controller-record.md?raw";
import assessment from "../docs/data-protection/legitimate-interest-assessment.md?raw";
import { retentionLimits } from "../retention-limits.ts";
import { RETRY_AFTER_SECONDS } from "../src/agent-gate.ts";
import { section as rawSection } from "./markdown-helpers.ts";

/** A section on one line, so a phrase may cross a line break. */
const section = (text: string, heading: string) => rawSection(text, heading).replace(/\s+/g, " ");

describe("the balancing test", () => {
  it.each([
    ["T01", "## T01. The failed-authentication IP block", `${RETRY_AFTER_SECONDS} seconds`],
    ["T04", "## T04. Abuse reports", "1 year"],
    ["T05", "## T05. Address tombstones after termination", "kept for good"],
    ["T06", "## T06. The control audit after termination", `${retentionLimits.servicePeriodsDays.controlAudit} days`],
  ])("takes %s through interest, necessity and balancing, with its period", (_, heading, period) => {
    const text = section(assessment, heading);
    expect(text).toContain("**1. Legitimate interest.**");
    expect(text).toContain("**2. Necessity.**");
    expect(text).toContain("**3. Balancing.**");
    expect(text).toContain("**Outcome:**");
    expect(text).toContain(period);
  });

  it("treats the tombstones and the control audit as kept after termination under DPA S6(f)", () => {
    expect(section(assessment, "## T05. Address tombstones after termination")).toContain("S6(f)");
    expect(section(assessment, "## T06. The control audit after termination")).toContain("S6(f)");
  });

  it("excludes the invocation logs as the organization's data, with us as processor", () => {
    const excluded = section(assessment, "## Excluded: the invocation logs");
    expect(excluded).toMatch(/organization's data/);
    expect(excluded).toMatch(/processor/);
    expect(excluded).toContain("issues/114");
  });

  it("records that NIS2 scope was not checked", () => {
    const nis2 = section(assessment, "## NIS2");
    expect(nis2).toMatch(/not (\*\*)?(been )?checked/);
    expect(nis2).toMatch(/likely outside/);
  });
});

describe("the controller Art. 30 record", () => {
  it("links the balancing test and no longer says it is unwritten", () => {
    expect(record).toContain("(legitimate-interest-assessment.md");
    expect(record.replace(/\s+/g, " ")).not.toMatch(/not written yet/);
  });

  it("records the tombstones and the control audit after termination as its own processing", () => {
    const processing = section(record, "## 4. Processing (tratamentos)");
    expect(processing).toMatch(/\| T05 \|.*tombstone/i);
    expect(processing).toMatch(/\| T06 \|.*control audit/i);
  });

  it("keeps the control audit as long as the balancing test and the config say", () => {
    const processing = section(record, "## 4. Processing (tratamentos)");
    expect(processing).toMatch(new RegExp(`\\| T06 \\|.*${retentionLimits.servicePeriodsDays.controlAudit} days`));
  });
});
