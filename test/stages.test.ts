import { describe, expect, it } from "vitest";
import { deployTokenPermissions, resolveStage } from "../stages.ts";

const env = { MAIL_ZONE_ID: "zone-123", ALERT_EMAIL: "alerts@example.test" };

describe("stage table (ADR 0012)", () => {
  it("resolves skeleton on the test zone, with a test sending subdomain", () => {
    expect(resolveStage("skeleton", env)).toEqual({
      name: "skeleton",
      mailDomain: "quickcloud.dev",
      agentHostname: "agent-inbox.quickcloud.dev",
      prefix: "bnq-agent-inbox-skeleton",
      testSendingSubdomain: true,
      releaseGuard: false,
      zoneId: "zone-123",
      alertEmail: "alerts@example.test",
    });
  });

  it("resolves production on bnq.pt, without a sending subdomain and behind the release guard", () => {
    expect(resolveStage("production", env)).toEqual({
      name: "production",
      mailDomain: "bnq.pt",
      agentHostname: "agent-inbox.bnq.pt",
      prefix: "bnq-agent-inbox-production",
      testSendingSubdomain: false,
      releaseGuard: true,
      zoneId: "zone-123",
      alertEmail: "alerts@example.test",
    });
  });

  it("refuses a stage it does not know", () => {
    expect(() => resolveStage("staging", env)).toThrow("Refusing to deploy stage 'staging'; allowed: skeleton, production");
  });

  it("refuses a stage without its zone id", () => {
    expect(() => resolveStage("production", { ALERT_EMAIL: "alerts@example.test" })).toThrow(
      "Set MAIL_ZONE_ID to the zone id of bnq.pt",
    );
    expect(() => resolveStage("skeleton", { ...env, MAIL_ZONE_ID: "" })).toThrow("Set MAIL_ZONE_ID to the zone id of quickcloud.dev");
  });

  it("refuses a stage without its alert address", () => {
    expect(() => resolveStage("skeleton", { MAIL_ZONE_ID: "zone-123" })).toThrow("Set ALERT_EMAIL to the skeleton stage's alert address");
  });

  it("lists skeleton's deploy token permissions, DNS Write included for the sending subdomain", () => {
    expect(deployTokenPermissions("skeleton")).toEqual({
      account: [
        "Workers Scripts Read", "Workers Scripts Write", "D1 Read", "D1 Write",
        "Workers R2 Storage Read", "Workers R2 Storage Write", "Queues Read", "Queues Write",
        "Secrets Store Read", "Secrets Store Write", "Email Sending Read", "Email Sending Write",
        "Workers Tail Read", "Workers Observability Read", "Email Routing Addresses Read", "Account Analytics Read",
      ],
      zone: [
        "Zone Read", "DNS Read", "DNS Write", "Email Routing Rules Read", "Email Routing Rules Write",
        "Zone Settings Read", "Zone Settings Write", "Workers Routes Read", "Workers Routes Write",
      ],
    });
  });

  it("gives production's deploy token no DNS Write on bnq.pt, and no Email Sending", () => {
    const { account, zone } = deployTokenPermissions("production");
    expect(zone).not.toContain("DNS Write");
    expect(account).not.toContain("DNS Write");
    expect(account).not.toContain("Email Sending Write");
    expect(zone).toEqual([
      "Zone Read", "DNS Read", "Email Routing Rules Read", "Email Routing Rules Write",
      "Zone Settings Read", "Workers Routes Read", "Workers Routes Write",
    ]);
    expect(account).toEqual([
      "Workers Scripts Read", "Workers Scripts Write", "D1 Read", "D1 Write",
      "Workers R2 Storage Read", "Workers R2 Storage Write", "Queues Read", "Queues Write",
      "Secrets Store Read", "Workers Tail Read", "Workers Observability Read", "Email Routing Addresses Read",
      "Account Analytics Read",
    ]);
  });
});
