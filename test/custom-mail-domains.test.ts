import { createScheduledController, env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { recipientIdentity } from "../src/address.ts";
import { agent, freshOrganization, ok } from "./agent-test-helpers.ts";
import worker from "../src/index.ts";
import { HOUR_MS } from "../src/time.ts";
import { accept, acceptAndConsume, authenticatedMime, captureEnqueuedMail } from "./mail-test-helpers.ts";
import { invalidInput, organization } from "./provisioning-test-helpers.ts";

const register = async (organizationId: string, domain: string, recipients = ["editorial"], enabled = 1) => {
  await env.CONTROL.batch([
    env.CONTROL.prepare("INSERT INTO mail_domains (domain, organization_id, zone_id, verified_at, enabled) VALUES (?, ?, 'test-zone', ?, ?)")
      .bind(domain, organizationId, Date.now(), enabled),
    ...recipients.map((local) => env.CONTROL.prepare("INSERT INTO mail_domain_recipients (domain, local_part, approved_at) VALUES (?, ?, ?)")
      .bind(domain, local, Date.now())),
  ]);
};

const freshDomain = () => `project-${crypto.randomUUID().slice(0, 8)}.test`;

const auditRows = async (organizationId: string, method: string) =>
  (await env.CONTROL.prepare("SELECT actor_role, outcome, details FROM control_audit WHERE organization_id = ? AND method = ? ORDER BY id")
    .bind(organizationId, method).all<{ actor_role: string | null; outcome: string; details: string | null }>()).results;

const approvedAt = async (domain: string) => Object.fromEntries((await env.CONTROL
  .prepare("SELECT local_part, approved_at FROM mail_domain_recipients WHERE domain = ?").bind(domain)
  .all<{ local_part: string; approved_at: number }>()).results.map((row) => [row.local_part, row.approved_at]));

describe("tenant-owned custom mail domains", () => {
  it("keeps shared addresses, scopes the same local part by domain, and advertises the server-owned default", async () => {
    const org = freshOrganization();
    const other = freshOrganization();
    const shared = ok(await org.createInbox("editorial")).inbox;
    const domain = freshDomain();
    await register(org.organizationId, domain);
    const custom = ok(await org.createInbox("editorial")).inbox;
    const foreign = ok(await other.createInbox("other-editorial")).inbox;
    expect(shared.address).toBe("editorial@example.test");
    expect(custom.address).toBe(`editorial@${domain}`);
    expect(foreign.address).toBe("other-editorial@example.test");
    expect(await org.listInboxes()).toMatchObject({ ok: true, mailDomain: domain, inboxes: [shared, custom] });
    expect(await other.listInboxes()).toMatchObject({ ok: true, mailDomain: "example.test" });
    expect(await org.getInbox(shared.inboxId)).toEqual({ ok: true, inbox: shared });
    expect(await other.getInbox(custom.inboxId)).toMatchObject({ ok: false, error: { code: "not_found" } });

    const second = freshOrganization();
    const secondDomain = freshDomain();
    await register(second.organizationId, secondDomain);
    expect(ok(await second.createInbox("editorial")).inbox.address).toBe(`editorial@${secondDomain}`);
  });

  it("fails closed for unapproved names, reserved roles and a disabled domain; never falls back to the shared domain", async () => {
    const org = freshOrganization();
    const domain = freshDomain();
    await register(org.organizationId, domain, ["editorial", "admin"]);
    expect(await org.isAddressAvailable("editorial")).toEqual({ ok: true, available: true });
    for (const local of ["unapproved", "admin"]) {
      expect(await org.isAddressAvailable(local)).toMatchObject({ ok: true, available: false, reason: "reserved" });
      expect(await org.createInbox(local)).toMatchObject({ ok: false, error: { code: "address_unavailable", reason: "reserved" } });
    }
    await env.CONTROL.prepare("UPDATE mail_domains SET enabled = 0 WHERE domain = ?").bind(domain).run();
    expect(await org.createInbox("editorial")).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await org.isAddressAvailable("editorial")).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await org.listInboxes()).toMatchObject({ ok: true, mailDomain: domain, inboxes: [] });
  });

  it("keeps request idempotency across registration and races, and keeps full-address tombstones", async () => {
    const org = freshOrganization();
    const requestId = crypto.randomUUID();
    const shared = ok(await org.createInbox("domain-retry", {}, requestId)).inbox;
    const domain = freshDomain();
    await register(org.organizationId, domain, ["domain-tombstone"]);
    expect(await org.createInbox("domain-tombstone", {}, requestId)).toEqual({ ok: true, inbox: shared });
    const request = crypto.randomUUID();
    const results = await Promise.all([org.createInbox("domain-tombstone", {}, request), org.createInbox("domain-tombstone", {}, request)]);
    const custom = ok(results[0]!).inbox;
    expect(results[1]).toEqual(results[0]);
    ok(await org.deleteInbox(custom.inboxId));
    expect(await org.isAddressAvailable("domain-tombstone")).toMatchObject({ ok: true, available: false, reason: "taken" });
    expect(await org.createInbox("domain-tombstone")).toMatchObject({ ok: false, error: { code: "address_unavailable", reason: "taken" } });
    expect(ok(await freshOrganization().createInbox("domain-tombstone")).inbox.address).toBe("domain-tombstone@example.test");
  });

  it("recovers accepted mail that never reached the queue, as on the shared domain", async () => {
    const org = freshOrganization();
    const domain = freshDomain();
    await register(org.organizationId, domain);
    const { inboxId, address } = ok(await org.createInbox("editorial")).inbox;
    const { sent: [lost] } = await accept(address, authenticatedMime(address, "Lost", "Synthetic mail"));
    const { sent, testEnv } = captureEnqueuedMail();
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now() + 2 * HOUR_MS }), testEnv);
    expect(sent.filter((pointer) => pointer.inboxId === inboxId)).toEqual([lost]);
  });

  it("routes only registered envelope domains and preserves sender policy, agent address and tenant isolation", async () => {
    const org = freshOrganization();
    const domain = freshDomain();
    await register(org.organizationId, domain);
    const inbox = ok(await org.createInbox("editorial")).inbox;
    const to = `EDITORIAL+tag@${domain.toUpperCase()}`;
    const raw = authenticatedMime("unrelated@example.test", "Custom domain test", "Synthetic mail");
    const pointer = await acceptAndConsume(to, raw);
    expect(pointer.inboxId).toBe(inbox.inboxId);
    // Default allowlist is still empty: authenticated mail is quarantined.
    expect(await org.listQuarantine(inbox.inboxId)).toMatchObject({ ok: true, messages: [expect.anything()] });
    const { principalId, token } = await agent(org);
    ok(await org.setGrant(principalId, inbox.inboxId, ["read"]));
    const response = await exports.default.fetch(new Request("https://agents.example.test/v1/inboxes", {
      headers: { authorization: `Bearer ${token}` },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ inboxes: [{ id: inbox.inboxId, address: `editorial@${domain}`, scopes: ["read"] }] });

    for (const invalid of [`editorial@unregistered.test`, `unknown@${domain}`, `admin@${domain}`]) {
      expect((await accept(invalid, raw)).rejected).toEqual(["Address not accepted"]);
    }
    await env.CONTROL.prepare("UPDATE mail_domains SET enabled = 0 WHERE domain = ?").bind(domain).run();
    expect((await accept(to, raw)).rejected).toEqual(["Address not accepted"]);
    await env.CONTROL.prepare("UPDATE mail_domains SET enabled = 1 WHERE domain = ?").bind(domain).run();
    ok(await org.pauseInbox(inbox.inboxId));
    expect((await accept(to, raw)).rejected).toEqual(["Address not accepted"]);
    ok(await org.resumeInbox(inbox.inboxId));
    ok(await org.deleteInbox(inbox.inboxId));
    expect((await accept(to, raw)).rejected).toEqual(["Address not accepted"]);
  });

  it("enforces immutable ownership and approved recipient scope in D1 itself", async () => {
    const org = freshOrganization();
    const domain = freshDomain();
    await register(org.organizationId, domain);
    const inbox = ok(await org.createInbox("editorial")).inbox;
    for (const sql of [
      "UPDATE mail_domains SET organization_id = 'another-org' WHERE domain = ?",
      "UPDATE mail_domains SET domain = 'changed.test' WHERE domain = ?",
      "DELETE FROM mail_domains WHERE domain = ?",
    ]) await expect(env.CONTROL.prepare(sql).bind(domain).run()).rejects.toThrow("MAIL_DOMAIN_IDENTITY_IMMUTABLE");
    await expect(env.CONTROL.prepare("UPDATE inboxes SET organization_id = 'another-org' WHERE id = ?")
      .bind(inbox.inboxId).run()).rejects.toThrow("MAIL_DOMAIN_IDENTITY_IMMUTABLE");
    await expect(env.CONTROL.prepare("UPDATE addresses SET domain = '' WHERE inbox_id = ?")
      .bind(inbox.inboxId).run()).rejects.toThrow("ADDRESS_IDENTITY_IMMUTABLE");
    const foreign = ok(await organization("foreign-custom-scope").createInbox("domain-foreign-scope")).inbox;
    await expect(env.CONTROL.prepare("INSERT INTO addresses (domain, local_part, inbox_id) VALUES (?, 'editorial', ?)")
      .bind(domain, foreign.inboxId).run()).rejects.toThrow("CUSTOM_DOMAIN_NOT_APPROVED");
    await expect(env.CONTROL.prepare("INSERT OR IGNORE INTO addresses (domain, local_part, inbox_id) VALUES (?, 'unapproved', ?)")
      .bind(domain, inbox.inboxId).run()).rejects.toThrow("CUSTOM_DOMAIN_NOT_APPROVED");
  });

  it("normalizes full envelope identity without folding another domain onto the primary", () => {
    expect(recipientIdentity("Editorial+tag@Example.Test", "example.test")).toEqual({ localPart: "editorial", domain: "" });
    expect(recipientIdentity("Editorial+tag@Project.Test", "example.test")).toEqual({ localPart: "editorial", domain: "project.test" });
    for (const invalid of ["x@y@project.test", "editorial@project.test.", "editorial@ project.test", "editorial@-project.test", "editorial@project..test"]) {
      expect(recipientIdentity(invalid, "example.test")).toBeUndefined();
    }
  });
});

describe("listMailDomains", () => {
  it("answers no domains for an organization on the shared domain only", async () => {
    const org = freshOrganization();
    ok(await org.createInbox("shared-only"));
    expect(await org.listMailDomains()).toEqual({ ok: true, mailDomains: [] });
  });

  it("lists the registration and its recipients by local part, with each one's state", async () => {
    const org = freshOrganization();
    const domain = freshDomain();
    await register(org.organizationId, domain, ["reports", "orders", "editorial", "half"]);
    const { verified_at: verifiedAt } = (await env.CONTROL.prepare("SELECT verified_at FROM mail_domains WHERE domain = ?")
      .bind(domain).first<{ verified_at: number }>())!;
    const approved = await approvedAt(domain);
    const recipient = (localPart: string, state: string, inboxId?: string) => ({
      localPart, address: `${localPart}@${domain}`, approvedAt: approved[localPart], state, ...inboxId === undefined ? {} : { inboxId },
    });
    expect(await org.listMailDomains()).toEqual({
      ok: true,
      mailDomains: [{
        domain, enabled: true, verifiedAt,
        recipients: [recipient("editorial", "available"), recipient("half", "available"), recipient("orders", "available"), recipient("reports", "available")],
      }],
    });

    const editorial = ok(await org.createInbox("editorial")).inbox;
    const orders = ok(await org.createInbox("orders")).inbox;
    ok(await org.pauseInbox(orders.inboxId));
    const reports = ok(await org.createInbox("reports")).inbox;
    ok(await org.deleteInbox(reports.inboxId));
    // A create that has claimed the address but not finished: held, yet its inbox stays hidden.
    const half = ok(await org.createInbox("half")).inbox;
    await env.CONTROL.prepare("UPDATE inboxes SET provisioned_at = NULL WHERE id = ?").bind(half.inboxId).run();

    expect(await org.listMailDomains()).toEqual({
      ok: true,
      mailDomains: [{
        domain, enabled: true, verifiedAt,
        recipients: [
          recipient("editorial", "in_use", editorial.inboxId),
          recipient("half", "in_use"),
          recipient("orders", "in_use", orders.inboxId),
          recipient("reports", "tombstoned", reports.inboxId),
        ],
      }],
    });
  });

  it("still lists a disabled domain, and never shows one organization's domain to another", async () => {
    const org = freshOrganization();
    const other = freshOrganization();
    const domain = freshDomain();
    await register(org.organizationId, domain, ["editorial"], 0);
    expect(await org.listMailDomains()).toMatchObject({ ok: true, mailDomains: [{ domain, enabled: false, recipients: [{ localPart: "editorial", state: "available" }] }] });
    expect(await other.listMailDomains()).toEqual({ ok: true, mailDomains: [] });
    const result = await org.listMailDomains();
    expect(JSON.stringify(result)).not.toContain("test-zone");
  });

  it("is a read for every role, impersonating or not, audited once per call with counts only", async () => {
    const org = freshOrganization();
    const domain = freshDomain();
    await register(org.organizationId, domain, ["editorial", "orders"]);
    ok(await org.createInbox("editorial"));
    const roles = [
      { actorRole: "owner" }, { actorRole: "admin" }, { actorRole: "member" }, { actorRole: "viewer" },
      { actorRole: "viewer", impersonating: true },
    ] as const;
    for (const as of roles) {
      expect(await org.as(as).listMailDomains(), JSON.stringify(as)).toMatchObject({ ok: true, mailDomains: [{ domain }] });
    }
    expect(await env.PROVISIONING.listMailDomains(
      { schemaVersion: 1, organizationId: org.organizationId, actorUserId: "user-a", actorRole: "viewer", impersonating: false, requestId: crypto.randomUUID() },
      { schemaVersion: 1, extra: true } as never,
    )).toEqual(invalidInput);
    const rows = await auditRows(org.organizationId, "listMailDomains");
    expect(rows).toEqual([
      ...roles.map((as) => ({ actor_role: as.actorRole, outcome: "ok", details: JSON.stringify({ domains: 1, recipients: 2 }) })),
      { actor_role: "viewer", outcome: "invalid_input", details: JSON.stringify({ invalid: "input" }) },
    ]);
  });
});

describe("listInboxes domain filter", () => {
  it("splits shared-domain and custom-domain inboxes, the shared domain matching the stored empty domain", async () => {
    const org = freshOrganization();
    const sharedOne = ok(await org.createInbox("filter-shared-one")).inbox;
    const sharedTwo = ok(await org.createInbox("filter-shared-two")).inbox;
    const domain = freshDomain();
    await register(org.organizationId, domain, ["editorial", "orders"]);
    const editorial = ok(await org.createInbox("editorial")).inbox;
    const orders = ok(await org.createInbox("orders")).inbox;

    expect(await org.listInboxes({ domain: "example.test" })).toEqual({ ok: true, mailDomain: domain, inboxes: [sharedOne, sharedTwo], nextCursor: null });
    expect(await org.listInboxes({ domain })).toEqual({ ok: true, mailDomain: domain, inboxes: [editorial, orders], nextCursor: null });
    expect(await org.listInboxes({ domain: domain.toUpperCase() })).toMatchObject({ ok: true, inboxes: [editorial, orders] });
    expect(await org.listInboxes({ domain: "EXAMPLE.test" })).toMatchObject({ ok: true, inboxes: [sharedOne, sharedTwo] });
    expect(await org.listInboxes({ domain: "unknown.test" })).toEqual({ ok: true, mailDomain: domain, inboxes: [], nextCursor: null });
    expect(await org.listInboxes({ domain: "" })).toEqual(invalidInput);
    expect(await org.listInboxes({ domain: "not a domain" })).toEqual(invalidInput);
  });

  it("pages under the filter and combines with includeDeleted", async () => {
    const org = freshOrganization();
    ok(await org.createInbox("filter-page-shared"));
    const domain = freshDomain();
    await register(org.organizationId, domain, ["first", "second", "third"]);
    const first = ok(await org.createInbox("first")).inbox;
    const second = ok(await org.createInbox("second")).inbox;
    const third = ok(await org.createInbox("third")).inbox;
    const deletedAt = ok(await org.deleteInbox(second.inboxId)).deletedAt;

    const page = ok(await org.listInboxes({ domain, limit: 1 }));
    expect(page.inboxes).toEqual([first]);
    expect(page.nextCursor).toEqual({ createdAt: first.createdAt, inboxId: first.inboxId });
    expect(await org.listInboxes({ domain, limit: 1, cursor: page.nextCursor! })).toMatchObject({ ok: true, inboxes: [third], nextCursor: null });

    const withDeleted = ok(await org.listInboxes({ domain, includeDeleted: true }));
    expect(withDeleted.inboxes.map((inbox) => [inbox.inboxId, inbox.deletedAt])).toEqual([
      [first.inboxId, undefined], [second.inboxId, deletedAt], [third.inboxId, undefined],
    ]);
    const details = (await auditRows(org.organizationId, "listInboxes")).map((row) => JSON.parse(row.details!));
    expect(details.at(-1)).toEqual({ limit: 50, includeDeleted: true, domain });
  });

  it("finds nothing when an organization filters on another organization's domain", async () => {
    const owner = freshOrganization();
    const other = freshOrganization();
    const domain = freshDomain();
    await register(owner.organizationId, domain);
    ok(await owner.createInbox("editorial"));
    ok(await other.createInbox("filter-other"));
    expect(await other.listInboxes({ domain })).toEqual({ ok: true, mailDomain: "example.test", inboxes: [], nextCursor: null });
  });
});
