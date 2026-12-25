import { describe, expect, it } from "vitest";
import { deployTokenPermissions, resolveStage } from "../stages.ts";

const env = { MAIL_ZONE_ID: "zone-123", ALERT_EMAIL: "alerts@example.test" };

describe("stage table (ADR 0012)", () => {
  it("resolves skeleton on the test zone, with a test sending subdomain, no Monitors and the catch-all", () => {
    expect(resolveStage("skeleton", env)).toEqual({
      name: "skeleton",
      mailDomain: "quickcloud.dev",
      agentHostname: "agent-inbox.quickcloud.dev",
      prefix: "bnq-agent-inbox-skeleton",
      testSendingSubdomain: true,
      releaseGuard: false,
      monitors: false,
      catchAll: true,
      attendedAddresses: ["suporte@cutuc.app", "privacidade@cutuc.app"],
      assistedAddresses: ["suporte@cutuc.app"],
      staffScreenUrl: "https://my.bnq.pt/admin/mail",
      privacyProofDays: 1,
      zoneId: "zone-123",
      alertEmail: "alerts@example.test",
    });
  });

  it("resolves production on bnq.pt, without a sending subdomain, behind the release guard, with the Monitors and the approved catch-all", () => {
    expect(resolveStage("production", env)).toEqual({
      name: "production",
      mailDomain: "bnq.pt",
      agentHostname: "agent-inbox.bnq.pt",
      prefix: "bnq-agent-inbox-production",
      testSendingSubdomain: false,
      releaseGuard: true,
      monitors: true,
      catchAll: true,
      attendedAddresses: ["suporte@banquinha.pt", "privacidade@banquinha.pt", "pedidos@banquinha.pt"],
      assistedAddresses: ["suporte@banquinha.pt", "pedidos@banquinha.pt"],
      staffScreenUrl: "https://my.banquinha.pt/admin/mail",
      privacyProofDays: 3653,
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

  it("adds an agent-readable alert inbox on skeleton's own mail domain", () => {
    expect(resolveStage("skeleton", { ...env, ALERT_EMAIL_AGENT: "alerts-agent@quickcloud.dev" }).agentAlertEmail)
      .toBe("alerts-agent@quickcloud.dev");
    expect(resolveStage("skeleton", env).agentAlertEmail).toBeUndefined();
  });

  it("refuses an agent alert inbox elsewhere, or on production", () => {
    expect(() => resolveStage("skeleton", { ...env, ALERT_EMAIL_AGENT: "someone@example.test" })).toThrow(
      "ALERT_EMAIL_AGENT must be an inbox on quickcloud.dev, which an agent can read",
    );
    expect(() => resolveStage("production", { ...env, ALERT_EMAIL_AGENT: "alerts-agent@bnq.pt" })).toThrow(
      "Unset ALERT_EMAIL_AGENT: the production stage e-mails alerts only to ALERT_EMAIL",
    );
  });

  it("lists skeleton's deploy token permissions, DNS Write included for the sending subdomain", () => {
    expect(deployTokenPermissions("skeleton")).toEqual({
      account: [
        "Workers Scripts Read", "Workers Scripts Write", "D1 Read", "D1 Write",
        "Workers R2 Storage Read", "Workers R2 Storage Write", "Queues Read", "Queues Write",
        "Secrets Store Read", "Secrets Store Write", "Email Sending Read", "Email Sending Write",
        "Workers Tail Read", "Workers Observability Read", "Email Routing Addresses Read", "Account Analytics Read",
        "Notifications Write", "Workers Observability Write",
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
    expect(account.filter((group) => group.startsWith("Email Sending"))).toEqual([]);
    // Still enough to deploy the stack: the Worker, its custom domain and the catch-all.
    expect(account).toContain("Workers Scripts Write");
    expect(account).toContain("Secrets Store Write");
    expect(zone).toContain("Email Routing Rules Write");
    // The alerts (ADR 0011): Monitors and the Issues policy, then its automation.
    expect(account).toContain("Notifications Write");
    expect(account).toContain("Workers Observability Write");
  });
});
