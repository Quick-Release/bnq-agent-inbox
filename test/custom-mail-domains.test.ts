import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { recipientIdentity } from "../src/address.ts";
import { agent, freshOrganization, ok } from "./agent-test-helpers.ts";
import { accept, acceptAndConsume, authenticatedMime } from "./mail-test-helpers.ts";
import { organization } from "./provisioning-test-helpers.ts";

const register = async (organizationId: string, domain: string, recipients = ["editorial"], enabled = 1) => {
  await env.CONTROL.batch([
    env.CONTROL.prepare("INSERT INTO mail_domains (domain, organization_id, zone_id, verified_at, enabled) VALUES (?, ?, 'test-zone', ?, ?)")
      .bind(domain, organizationId, Date.now(), enabled),
    ...recipients.map((local) => env.CONTROL.prepare("INSERT INTO mail_domain_recipients (domain, local_part, approved_at) VALUES (?, ?, ?)")
      .bind(domain, local, Date.now())),
  ]);
};

const freshDomain = () => `project-${crypto.randomUUID().slice(0, 8)}.test`;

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
