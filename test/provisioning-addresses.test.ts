import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { inboxIdOf } from "./mail-test-helpers.ts";
import { contextFor, orgA, orgB, TEST_PURPOSE } from "./provisioning-test-helpers.ts";

/**
 * Address rules (ADR 0001, amended 2026-12-03 and 2026-12-08): syntax,
 * reserved names on a skeleton, a host check against the zone's DNS records
 * that fails closed, and `isAddressAvailable`. The zone, with its wildcard
 * record, is `test/dns-zone.ts`.
 */

const unavailableFor = (reason: "invalid" | "reserved" | "taken") => ({
  ok: false,
  error: { code: "address_unavailable", message: expect.any(String), reason },
});
const lookupFailed = { ok: false, error: { code: "unavailable", message: expect.any(String) } };
const available = { ok: true, available: true };
const notAvailable = (reason: "invalid" | "reserved" | "taken") => ({ ok: true, available: false, reason });

const addressCount = async (localPart: string) =>
  (await env.CONTROL.prepare("SELECT count(*) AS n FROM addresses WHERE local_part = ?").bind(localPart).first<{ n: number }>())!.n;

const auditRows = async (requestId: string) =>
  (await env.CONTROL.prepare("SELECT method, outcome, target_type, details FROM control_audit WHERE request_id = ?").bind(requestId)
    .all<{ method: string; outcome: string; target_type: string | null; details: string | null }>()).results;

describe("address syntax", () => {
  it("accepts 3 to 40 characters and refuses 2 and 41", async () => {
    for (const localPart of ["abc", "x".repeat(40)]) {
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(available);
    }
    for (const localPart of ["ab", "y".repeat(41)]) {
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(notAvailable("invalid"));
      expect(await orgA.createInbox(localPart), localPart).toEqual(unavailableFor("invalid"));
    }
    expect(inboxIdOf(await orgA.createInbox("z".repeat(40)))).toBeTruthy();
    expect(inboxIdOf(await orgA.createInbox("len"))).toBeTruthy();
  });

  it("refuses a local part over 64 characters as invalid input, and the audit never holds it", async () => {
    // Up to 64 characters the address rule answers; past that the input itself is refused.
    expect(await orgA.isAddressAvailable("w".repeat(64))).toEqual(notAvailable("invalid"));
    const long = "v".repeat(10_000);
    for (const call of ["isAddressAvailable", "createInbox"] as const) {
      const ctx = contextFor("org-a");
      const result = call === "createInbox"
        ? await env.PROVISIONING.createInbox(ctx, { schemaVersion: 1, localPart: long, purpose: TEST_PURPOSE })
        : await env.PROVISIONING.isAddressAvailable(ctx, { schemaVersion: 1, localPart: long });
      expect(result, call).toEqual({ ok: false, error: { code: "invalid_input", message: "invalid input" } });
      expect(await auditRows(ctx.requestId), call).toEqual([
        { method: call, outcome: "invalid_input", target_type: null, details: JSON.stringify({ invalid: "input" }) },
      ]);
    }
  });

  it("refuses characters outside a-z 0-9 . - and leading, trailing or double dots", async () => {
    for (const localPart of [".lead", "trail.", "dou..ble", "-dash", "dash-", "under_score", "plus+tag", "spa ce", "açaí", "at@sign"]) {
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(notAvailable("invalid"));
    }
    expect(await orgA.isAddressAvailable("a.b-c.9")).toEqual(available);
  });

  it("lower-cases before checking", async () => {
    expect(await orgA.isAddressAvailable("MixedCase")).toEqual(available);
    expect(await orgA.isAddressAvailable("ADMIN")).toEqual(notAvailable("reserved"));
  });
});

describe("reserved names", () => {
  it("reserves the CA/B Forum domain-validation names", async () => {
    for (const localPart of ["admin", "administrator", "webmaster", "hostmaster", "postmaster"]) {
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(notAvailable("reserved"));
      expect(await orgA.createInbox(localPart), localPart).toEqual(unavailableFor("reserved"));
      expect(await addressCount(localPart)).toBe(0);
    }
  });

  it("compares on a skeleton: separators removed, look-alikes folded", async () => {
    for (const localPart of ["adm1n", "web-master", "post.master", "supp0rt", "abu.se", "secur1ty", "vvebmaster", "adrnin", "no-reply", "noreply"]) {
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(notAvailable("reserved"));
      expect(await orgA.createInbox(localPart), localPart).toEqual(unavailableFor("reserved"));
    }
  });

  it("reserves mail roles, plumbing, and Banquinha brand and role names", async () => {
    for (const localPart of ["abuse", "info", "sales", "noc", "mailer-daemon", "dmarc", "mta-sts", "banquinha", "bnq", "suporte", "faturacao", "privacidade", "seguranca", "docs"]) {
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(notAvailable("reserved"));
    }
  });

  it("reserves the agent API's planned host name, agent-inbox (agent-inbox.bnq.pt)", async () => {
    for (const localPart of ["agent-inbox", "agentinbox", "agent.inbox", "AGENT-INBOX"]) {
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(notAvailable("reserved"));
      expect(await orgA.createInbox(localPart), localPart).toEqual(unavailableFor("reserved"));
    }
    expect(await addressCount("agent-inbox")).toBe(0);
  });

  it("compares with reserved names only, so similar customer names stay open", async () => {
    expect(inboxIdOf(await orgA.createInbox("agent-one"))).toBeTruthy();
    expect(await orgB.isAddressAvailable("agent.one")).toEqual(available);
    expect(await orgB.isAddressAvailable("adminbot")).toEqual(available);
  });
});

describe("host check over the zone's DNS records", () => {
  it("allows a name covered only by the zone's wildcard record", async () => {
    expect(await orgA.isAddressAvailable("wild-only")).toEqual(available);
    expect(inboxIdOf(await orgA.createInbox("wild-only"))).toBeTruthy();
  });

  it("reserves a name with its own record of any type", async () => {
    for (const localPart of ["host-site", "host-v6", "host-cms", "host-verify", "host-mail"]) {
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(notAvailable("reserved"));
      expect(await orgA.createInbox(localPart), localPart).toEqual(unavailableFor("reserved"));
      expect(await addressCount(localPart)).toBe(0);
    }
  });

  it("reserves a name with a record below it, a wildcard below it included", async () => {
    for (const localPart of ["host-below", "host-wild"]) {
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(notAvailable("reserved"));
      expect(await orgA.createInbox(localPart), localPart).toEqual(unavailableFor("reserved"));
      expect(await addressCount(localPart)).toBe(0);
    }
  });

  it("fails closed: an API error, non-2xx answer, rate limit or timeout is unavailable and creates nothing", async () => {
    for (const localPart of ["dns-down-name", "dns-ratelimit-name", "dns-error-name", "dns-slow-name"]) {
      const requestId = crypto.randomUUID();
      expect(await env.PROVISIONING.createInbox(contextFor("org-a", { requestId }), { schemaVersion: 1, purpose: TEST_PURPOSE, localPart }), localPart)
        .toEqual(lookupFailed);
      // The address row and the inbox row are one batch, so no address means no inbox.
      expect(await addressCount(localPart)).toBe(0);
      expect(await auditRows(requestId)).toEqual([
        { method: "createInbox", outcome: "unavailable", target_type: null, details: JSON.stringify({ localPart, policyMode: "allowlist", retentionDays: 90, purposeLength: TEST_PURPOSE.length }) },
      ]);
      expect(await orgA.isAddressAvailable(localPart), localPart).toEqual(lookupFailed);
    }
  }, 30_000);
});

describe("taken names", () => {
  it("answers taken for an address in use and for a tombstoned one", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("taken-live"));
    expect(await orgB.isAddressAvailable("taken-live")).toEqual(notAvailable("taken"));
    expect(await orgB.createInbox("taken-live")).toEqual(unavailableFor("taken"));

    inboxIdOf(await orgA.createInbox("taken-tomb"));
    // Deletion is not built yet (#28): tombstone the address as it will.
    await env.CONTROL.prepare("UPDATE addresses SET tombstoned_at = ? WHERE local_part = 'taken-tomb'").bind(Date.now()).run();
    expect(await orgA.isAddressAvailable("taken-tomb")).toEqual(notAvailable("taken"));
    expect(await orgA.createInbox("taken-tomb")).toEqual(unavailableFor("taken"));
    expect(inboxId).toBeTruthy();
  });
});

describe("isAddressAvailable", () => {
  it("is a read: any role, impersonating or not, and it writes nothing but its audit row", async () => {
    for (const as of [{ actorRole: "viewer" as const }, { actorRole: "member" as const, impersonating: true }]) {
      expect(await orgA.as(as).isAddressAvailable("free-name")).toEqual(available);
    }
    expect(await addressCount("free-name")).toBe(0);
  });

  it("writes one audit row with the name and the answer", async () => {
    for (const [localPart, details] of [
      ["audit-free", { localPart: "audit-free", available: true }],
      ["admin", { localPart: "admin", available: false, reason: "reserved" }],
    ] as const) {
      const requestId = crypto.randomUUID();
      await env.PROVISIONING.isAddressAvailable(contextFor("org-a", { actorRole: "viewer", requestId }), { schemaVersion: 1, localPart });
      expect(await auditRows(requestId)).toEqual([
        { method: "isAddressAvailable", outcome: "ok", target_type: null, details: JSON.stringify(details) },
      ]);
    }
  });

  it("refuses an input with unknown keys or a non-string name", async () => {
    const ctx = contextFor("org-a");
    const invalid = { ok: false, error: { code: "invalid_input", message: "invalid input" } };
    expect(await env.PROVISIONING.isAddressAvailable(ctx, { schemaVersion: 1, purpose: TEST_PURPOSE, localPart: "abc", extra: 1 } as never)).toEqual(invalid);
    expect(await env.PROVISIONING.isAddressAvailable(ctx, { schemaVersion: 1, purpose: TEST_PURPOSE, localPart: 5 } as never)).toEqual(invalid);
  });
});
