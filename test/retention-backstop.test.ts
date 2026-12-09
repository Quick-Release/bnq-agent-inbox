/**
 * The R2 backstop (ADR 0010): one bucket-wide lifecycle rule on the mail
 * bucket deletes any object 760 days after upload, the longest retention
 * period plus a margin, in case the Durable Object path missed it.
 */
import { describe, expect, it } from "vitest";
import stack from "../alchemy.run.ts?raw";
import { mailBackstopRule, retentionLimits } from "../retention-limits.ts";

describe("the R2 retention backstop", () => {
  it("deletes every object 760 days after upload, past the longest retention period", () => {
    expect(mailBackstopRule).toEqual({
      id: "retention-backstop",
      prefix: "",
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 760 * 24 * 60 * 60 } },
    });
    expect(retentionLimits.storageBackstopDays).toBeGreaterThan(retentionLimits.mailRetentionDays.max);
  });

  it("is declared on the stack's mail bucket, as its only lifecycle rule", () => {
    const bucket = stack.match(/Cloudflare\.R2\.Bucket\("Mail", \{[\s\S]*?\n {4}\}\);/)?.[0];
    expect(bucket).toBeDefined();
    expect(bucket).toMatch(/^\s+lifecycleRules: \[mailBackstopRule\],$/m);
  });
});
