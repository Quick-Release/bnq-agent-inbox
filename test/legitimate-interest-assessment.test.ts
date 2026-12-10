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
import assessment from "../docs/data-protection/legitimate-interest-assessment.md?raw";
import record from "../docs/data-protection/art30-controller-record.md?raw";
import { RETRY_AFTER_SECONDS } from "../src/agent-gate.ts";
import { retentionLimits } from "../retention-limits.ts";

const flat = (text: string) => text.replace(/\s+/g, " ");

/** The section of a Markdown text from a heading to the next heading of its level or higher. */
const section = (text: string, heading: string) => {
  const at = text.indexOf(`\n${heading}\n`);
  if (at < 0) throw new Error(`no heading ${heading}`);
  const level = heading.match(/^#+/)?.[0].length ?? 2;
  const next = text.slice(at + heading.length + 2).search(new RegExp(`\\n#{1,${level}} `));
  return flat(next < 0 ? text.slice(at) : text.slice(at, at + heading.length + 2 + next));
};

describe("the balancing test", () => {
  it("assesses the IP block for the period the code blocks for", () => {
    const t01 = section(assessment, "## T01. The failed-authentication IP block");
    expect(t01).toContain(`${RETRY_AFTER_SECONDS} seconds`);
    expect(t01).toMatch(/legitimate interest/i);
    expect(t01).toMatch(/necess/i);
    expect(t01).toMatch(/balanc/i);
  });

  it("assesses abuse reports, kept 1 year", () => {
    const t04 = section(assessment, "## T04. Abuse reports");
    expect(t04).toContain("1 year");
    expect(t04).toMatch(/necess/i);
    expect(t04).toMatch(/balanc/i);
  });

  it("assesses the address tombstones kept after termination", () => {
    const t05 = section(assessment, "## T05. Address tombstones after termination");
    expect(t05).toContain("S6(f)");
    expect(t05).toMatch(/misdeliver/i);
    expect(t05).toMatch(/balanc/i);
  });

  it("assesses the control audit after termination, for the period the config keeps it", () => {
    const t06 = section(assessment, "## T06. The control audit after termination");
    expect(t06).toContain("S6(f)");
    expect(t06).toContain(`${retentionLimits.servicePeriodsDays.controlAudit} days`);
    expect(t06).toMatch(/balanc/i);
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
    expect(flat(record)).not.toMatch(/not written yet/);
  });

  it("records the tombstones and the control audit after termination as its own processing", () => {
    const processing = section(record, "## 4. Processing (tratamentos)");
    expect(processing).toMatch(/\| T05 \|.*tombstone/i);
    expect(processing).toMatch(/\| T06 \|.*control audit/i);
  });
});
