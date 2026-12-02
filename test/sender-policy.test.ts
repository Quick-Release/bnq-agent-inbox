// Spike 0004, question 4: the sender policy rule (ADR 0007, research note §2),
// as a pure function.
import { describe, expect, it } from "vitest";
import { headerFields, readCloudflareAuthResults, type AuthResultsOutcome } from "../src/auth-results.ts";
import { decideSenderPolicy as decide, type PolicyInput } from "../src/sender-policy.ts";

const decideSenderPolicy = (input: Omit<PolicyInput, "mode"> & Partial<Pick<PolicyInput, "mode">>) =>
  decide({ mode: "allowlist", ...input });

const auth = (dmarc: string, headerFrom?: string): AuthResultsOutcome =>
  readCloudflareAuthResults(
    `Authentication-Results: mx.cloudflare.net; dkim=pass header.d=corp.example; dmarc=${dmarc}${headerFrom ? ` header.from=${headerFrom}` : ""}\r\n`,
  );

const PASS = auth("pass", "corp.example");
const ALICE = "Alice <alice@corp.example>";

describe("decideSenderPolicy: deliver", () => {
  it("delivers an allowlisted address whose domain passes DMARC", () => {
    expect(decideSenderPolicy({ auth: PASS, fromFields: [ALICE], allowlist: ["alice@corp.example"] })).toEqual({
      action: "deliver",
      mailbox: "alice@corp.example",
      authorDomain: "corp.example",
      verdict: "dmarc_pass",
    });
  });

  it("delivers an allowlisted author without DMARC when a passing DKIM domain matches exactly", () => {
    expect(decideSenderPolicy({ auth: auth("none", "corp.example"), fromFields: [ALICE], allowlist: ["corp.example"] })).toEqual({
      action: "deliver",
      mailbox: "alice@corp.example",
      authorDomain: "corp.example",
      verdict: "aligned_no_dmarc",
    });
  });

  it("delivers an allowlisted author without DMARC when a passing SPF mail-from domain matches in A-label form", () => {
    const spf = readCloudflareAuthResults(
      "Authentication-Results: mx.cloudflare.net; dmarc=none header.from=xn--mnchen-3ya.de; " +
        "spf=pass smtp.helo=other.example; spf=pass smtp.mailfrom=mailer@XN--MNCHEN-3YA.DE\r\n",
    );
    expect(decideSenderPolicy({ auth: spf, fromFields: ["author@münchen.de"], allowlist: ["münchen.de"] })).toMatchObject({
      action: "deliver", mailbox: "author@xn--mnchen-3ya.de", verdict: "aligned_no_dmarc",
    });
  });

  it("delivers an unlisted but authenticated author in any_authenticated mode", () => {
    expect(decideSenderPolicy({ auth: PASS, fromFields: [ALICE], mode: "any_authenticated", allowlist: [] })).toMatchObject({
      action: "deliver", mailbox: "alice@corp.example", verdict: "dmarc_pass",
    });
  });

  it("matches a domain entry, and matches case-insensitively", () => {
    expect(decideSenderPolicy({ auth: PASS, fromFields: ["BOB@Corp.Example"], allowlist: ["corp.example"] }).action).toBe("deliver");
    expect(decideSenderPolicy({ auth: PASS, fromFields: [ALICE], allowlist: ["ALICE@CORP.EXAMPLE"] }).action).toBe("deliver");
    expect(decideSenderPolicy({ auth: PASS, fromFields: [ALICE], allowlist: ["@corp.example"] }).action).toBe("deliver");
  });

  it("compares internationalised domains in A-label form", () => {
    const idn = auth("pass", "xn--mnchen-3ya.de");
    expect(decideSenderPolicy({ auth: idn, fromFields: ["a@münchen.de"], allowlist: ["münchen.de"] }).action).toBe("deliver");
  });

  it("reads a folded From field", () => {
    expect(decideSenderPolicy({ auth: PASS, fromFields: ["Alice\r\n <alice@corp.example>"], allowlist: ["corp.example"] }).action).toBe(
      "deliver",
    );
  });

  it("reads From fields straight from a header block", () => {
    const block = "Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=corp.example\r\nFrom: Alice <alice@corp.example>\r\n\r\n";
    expect(
      decideSenderPolicy({ auth: readCloudflareAuthResults(block), fromFields: headerFields(block, "from"), allowlist: ["corp.example"] }),
    ).toMatchObject({ action: "deliver" });
  });
});

describe("decideSenderPolicy: quarantine", () => {
  const q = (input: Partial<Parameters<typeof decideSenderPolicy>[0]>) =>
    decideSenderPolicy({ auth: PASS, fromFields: [ALICE], allowlist: ["corp.example"], ...input });

  it("auth_unavailable: no Cloudflare result, malformed, too long or a foreign authserv-id", () => {
    for (const reason of ["missing", "malformed", "too_long", "wrong_authserv_id", "unsupported_version"] as const) {
      expect(q({ auth: { ok: false, reason }, mode: "any_authenticated" })).toEqual({
        action: "quarantine", reason: "auth_unavailable", mailbox: "alice@corp.example", verdict: null,
      });
    }
  });

  it("does not use SPF HELO as an aligned mail-from identity", () => {
    const spf = readCloudflareAuthResults(
      "Authentication-Results: mx.cloudflare.net; dmarc=none header.from=corp.example; spf=pass smtp.helo=corp.example\r\n",
    );
    expect(q({ auth: spf, mode: "any_authenticated" })).toMatchObject({ action: "quarantine", reason: "dmarc_not_pass", verdict: null });
  });

  it("does not treat header.from as an author when no unique mailbox can be parsed", () => {
    expect(q({ auth: auth("none", "corp.example"), fromFields: [ALICE, "other@corp.example"] })).toEqual({
      action: "quarantine", reason: "dmarc_not_pass", mailbox: null, verdict: null,
    });
  });

  it("dmarc_not_pass: fail, temperror, permerror, or no dmarc result at all", () => {
    for (const r of ["fail", "temperror", "permerror"]) {
      expect(q({ auth: auth(r, "corp.example") })).toMatchObject({ action: "quarantine", reason: "dmarc_not_pass", verdict: null });
    }
    const noDmarc = readCloudflareAuthResults("Authentication-Results: mx.cloudflare.net; dkim=pass header.d=corp.example\r\n");
    expect(q({ auth: noDmarc })).toMatchObject({ action: "quarantine", reason: "dmarc_not_pass" });
  });

  it("dmarc_not_pass: a pass without header.from", () => {
    expect(q({ auth: auth("pass") })).toMatchObject({ action: "quarantine", reason: "dmarc_not_pass", verdict: null });
  });

  it("from_field_count: no From field, or two", () => {
    expect(q({ fromFields: [] })).toMatchObject({ action: "quarantine", reason: "from_field_count" });
    expect(q({ fromFields: [ALICE, "x@evil.example"] })).toMatchObject({ action: "quarantine", reason: "from_field_count" });
  });

  it("from_mailbox_count: two mailboxes, a group, a name with no address, or an empty field", () => {
    for (const f of [
      "alice@corp.example, x@evil.example",
      "g: alice@corp.example;",
      "undisclosed-recipients:;",
      "=?utf-8?q?CEO_=3Cceo=40corp.example=3E?=",
      "alice",
      "",
    ]) {
      expect(q({ fromFields: [f] }), f).toMatchObject({ action: "quarantine", reason: "from_mailbox_count" });
    }
  });

  it("from_domain_mismatch: the mailbox's domain is not the domain Cloudflare evaluated", () => {
    expect(q({ fromFields: ["x@evil.example"], allowlist: ["evil.example"] })).toMatchObject({
      action: "quarantine",
      reason: "from_domain_mismatch",
    });
    // A subdomain passes relaxed DMARC but is not header.from.
    expect(q({ fromFields: ["x@sub.corp.example"], allowlist: ["sub.corp.example"] })).toMatchObject({
      action: "quarantine",
      reason: "from_domain_mismatch",
    });
  });

  it("from_domain_mismatch: a display name that looks like the allowlisted address does not count", () => {
    expect(q({ fromFields: ['"alice@corp.example" <x@evil.example>'], allowlist: ["alice@corp.example"] })).toMatchObject({
      action: "quarantine",
      reason: "from_domain_mismatch",
    });
  });

  it("own_domain: bnq.pt and its subdomains are never delivered, even if allowlisted", () => {
    for (const domain of ["bnq.pt", "client.bnq.pt", "BNQ.PT"]) {
      const lower = domain.toLowerCase();
      expect(
        decideSenderPolicy({ auth: auth("pass", lower), fromFields: [`a@${domain}`], allowlist: [lower, `a@${lower}`] }),
      ).toMatchObject({ action: "quarantine", reason: "own_domain" });
    }
  });

  it("own_domain does not catch look-alikes such as notbnq.pt", () => {
    expect(decideSenderPolicy({ auth: auth("pass", "notbnq.pt"), fromFields: ["a@notbnq.pt"], allowlist: ["notbnq.pt"] }).action).toBe(
      "deliver",
    );
  });

  it("not_allowlisted: another address in the domain, a parent-domain entry, or an empty list", () => {
    expect(q({ allowlist: ["bob@corp.example"] })).toMatchObject({ action: "quarantine", reason: "not_allowlisted" });
    expect(
      decideSenderPolicy({ auth: auth("pass", "sub.corp.example"), fromFields: ["a@sub.corp.example"], allowlist: ["corp.example"] }),
    ).toMatchObject({ action: "quarantine", reason: "not_allowlisted" });
    expect(q({ auth: auth("none", "corp.example"), allowlist: [] })).toEqual({
      action: "quarantine", reason: "not_allowlisted", mailbox: "alice@corp.example", verdict: "aligned_no_dmarc",
    });
  });

  it("checks in a fixed order: auth before From, From before allowlist", () => {
    expect(decideSenderPolicy({ auth: { ok: false, reason: "missing" }, fromFields: [], allowlist: [] })).toMatchObject({
      reason: "auth_unavailable",
    });
    expect(decideSenderPolicy({ auth: PASS, fromFields: [], allowlist: [] })).toMatchObject({ reason: "from_field_count" });
  });
});
