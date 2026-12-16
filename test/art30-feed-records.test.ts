/**
 * Feed subscriptions (ADR 0014, #203) add processing to both Art. 30
 * records: feed items and feed URLs are the organization's data, processed
 * on its instruction as its processor, kept like mail, with no new
 * sub-processor. The controller record keeps them out of its own processing.
 */
import { describe, expect, it } from "vitest";
import controllerRecord from "../docs/data-protection/art30-controller-record.md?raw";
import processorRecord from "../docs/data-protection/art30-processor-record.md?raw";
import { retentionLimits } from "../retention-limits.ts";
import { flatSection as section } from "./markdown-helpers.ts";

const processing = section(processorRecord, "## 4. Processing carried out (tratamentos)");

/** The table row in the processor record whose first cell starts with `first`, after that cell. */
const row = (first: string) => {
  const line = processorRecord.split("\n").find((l) => l.startsWith(`| ${first}`));
  if (line === undefined) throw new Error(`no row ${first}`);
  return line.slice(line.indexOf(" |", 2) + 2);
};

describe("the processor record", () => {
  it("has a processing activity for following feeds, on the organization's instruction", () => {
    const p6 = row("P6");
    expect(p6).toMatch(/feed/i);
    expect(p6).toMatch(/subscri/i);
    expect(processing).toMatch(/same six processing activities/);
  });

  it("lists feed items and feed URLs among the categories, as publicly published content", () => {
    expect(processing).toMatch(/\| Identity and identification \|(?:[^|]*\|){5} [^|]*author/i);
    expect(processing).toMatch(/feed URL/);
    expect(processing).toMatch(/publicly published|published publicly|made public/i);
  });

  it("names the people in feed items as data subjects", () => {
    expect(processing).toMatch(/\*\*Categories of data subjects:\*\*.*feed item/);
  });

  it("keeps feed items as mail, and removed subscriptions for their configured period", () => {
    expect(row("Delivered mail, feed items and stubs")).toMatch(/The inbox's retention period/);
    const days = retentionLimits.servicePeriodsDays.removedFeedSubscriptions;
    expect(row("Removed feed subscriptions")).toMatch(new RegExp(`^ ${days} day`));
  });

  it("adds no sub-processor for feeds", () => {
    const recipients = section(processorRecord, "## 5. Recipients and international transfers (destinatários e transf intern)");
    expect(recipients).toMatch(/P1–P6/);
    expect(recipients).toMatch(/[Ff]eed hosts are not recipients/);
  });

  it("records the change in its history", () => {
    expect(section(processorRecord, "## Change history (histórico de alterações)")).toMatch(/feed/i);
  });
});

describe("the controller record", () => {
  it("excludes feed items and subscriptions as processed for organizations", () => {
    const controller = section(controllerRecord, "## 4. Processing (tratamentos)");
    expect(controller).toMatch(/\*\*Feed items and feed subscriptions\*\*.*processor record/);
    expect(section(controllerRecord, "## Change history (histórico de alterações)")).toMatch(/feed/i);
  });
});
