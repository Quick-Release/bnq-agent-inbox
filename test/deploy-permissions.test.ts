import { describe, expect, it } from "vitest";
import stack from "../alchemy.run.ts?raw";
import { ACCOUNT_MONITOR_LIMIT, MONITORS, stageMonitors } from "../alerts.ts";
import { deployTokenPermissions, resolveStage, STAGE_NAMES } from "../stages.ts";

/**
 * Account facts the first `skeleton` deploy (2026-12-09) found only live: the
 * account allows 5 Monitors, shared by every stage, and the Issues automation
 * needs Workers Observability Write. These tests hold them before a deploy does.
 *
 * Each Alchemy resource kind `alchemy.run.ts` names maps to the permission
 * groups its create needs. A kind missing here fails the test: find what it
 * needs (Cloudflare's API docs for the endpoint, or a test deploy) and add it.
 */
interface Needs {
  readonly account?: ReadonlyArray<string>;
  readonly zone?: ReadonlyArray<string>;
  /** Only stages that onboard `send.<mailDomain>` create it. */
  readonly sendingSubdomainOnly?: true;
}

const NEEDS: Record<string, Needs> = {
  "Cloudflare.Worker": { account: ["Workers Scripts Write", "Secrets Store Write"], zone: ["Workers Routes Write"] },
  "Cloudflare.DurableObject": { account: ["Workers Scripts Write"] },
  "Cloudflare.Workflow": { account: ["Workers Scripts Write"] },
  "Cloudflare.RateLimit": { account: ["Workers Scripts Write"] },
  "Cloudflare.D1.Database": { account: ["D1 Write"] },
  "Cloudflare.R2.Bucket": { account: ["Workers R2 Storage Write"] },
  "Cloudflare.Queues.Queue": { account: ["Queues Write"] },
  "Cloudflare.Queues.Consumer": { account: ["Queues Write"] },
  "Cloudflare.SecretsStore.Store.lookup": { account: ["Secrets Store Read"] },
  "Cloudflare.SecretsStore.Secret.lookup": { account: ["Secrets Store Read"] },
  "Cloudflare.Email.SendEmail": { account: ["Workers Scripts Write"] },
  "Cloudflare.Email.CatchAll": { zone: ["Email Routing Rules Write"] },
  "Cloudflare.Email.SendingSubdomain": { account: ["Email Sending Write"], zone: ["DNS Write"], sendingSubdomainOnly: true },
  "Cloudflare.Alerting.NotificationPolicy": { account: ["Notifications Write"] },
  "Cloudflare.Alerting.CustomAlert": { account: ["Notifications Write"] },
  // The binding only; running a model needs no permission of the deployer's (skeleton deploy, 2026-12-25).
  "Cloudflare.Workers.AI": { account: ["Workers Scripts Write"] },
  "Cloudflare.Workers.IssueAutomation": { account: ["Workers Observability Write"] },
};

const kindsInStack = [...new Set(stack.match(/Cloudflare\.[A-Z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*/g) ?? [])];

const stageConfig = (stage: (typeof STAGE_NAMES)[number]) =>
  resolveStage(stage, { MAIL_ZONE_ID: "zone", ALERT_EMAIL: "alerts@example.test" });

describe("account limits (first skeleton deploy, 2026-12-09; #131)", () => {
  it("declares no more Monitors over every stage in the account than the account allows", () => {
    const total = STAGE_NAMES.reduce((sum, stage) => sum + stageMonitors(stageConfig(stage)).length, 0);
    expect(total).toBeLessThanOrEqual(ACCOUNT_MONITOR_LIMIT);
  });

  it("gives production all five Monitors and skeleton none", () => {
    expect(stageMonitors(stageConfig("production"))).toEqual(MONITORS);
    expect(stageMonitors(stageConfig("skeleton"))).toEqual([]);
  });

  it("declares only the stage's Monitors, and the Issues policy on every stage", () => {
    expect(stack).toContain("stageMonitors(config)");
    expect(stack).not.toMatch(/\bMONITORS\b/);
    // The flag acts only through `stageMonitors`: nothing else, the Issues
    // policy and automation included, is conditional on it.
    expect(stack).not.toContain("config.monitors");
    expect(stack).toContain('Cloudflare.Alerting.NotificationPolicy("IssuePolicy"');
    expect(stack).toContain('Cloudflare.Workers.IssueAutomation("IssueAutomation"');
  });
});

describe("deploy-token permissions cover the stack", () => {
  it("knows what every resource kind in alchemy.run.ts needs", () => {
    expect(kindsInStack.length).toBeGreaterThan(0);
    expect(kindsInStack.filter((kind) => !(kind in NEEDS))).toEqual([]);
  });

  for (const stage of STAGE_NAMES) {
    it(`gives the ${stage} token every group its resources need`, () => {
      const config = stageConfig(stage);
      const token = deployTokenPermissions(stage);
      const missing = kindsInStack.flatMap((kind) => {
        const needs = NEEDS[kind];
        if (needs === undefined || (needs.sendingSubdomainOnly && !config.testSendingSubdomain)) return [];
        return [
          ...(needs.account ?? []).filter((group) => !token.account.includes(group)).map((group) => `${kind}: account ${group}`),
          ...(needs.zone ?? []).filter((group) => !token.zone.includes(group)).map((group) => `${kind}: zone ${group}`),
        ];
      });
      expect(missing).toEqual([]);
    });
  }
});
