import { describe, expect, it } from "vitest";
import {
  disableCustomMailDomain, parseCustomMailDomainInput, registerCustomMailDomain,
  type CustomMailDomainInput, type CustomMailDomainPorts, type DisableMailDomainPorts,
} from "../scripts/custom-mail-domain.ts";

const config: CustomMailDomainInput = {
  stage: "skeleton", accountId: "a".repeat(32), zoneId: "b".repeat(32), databaseId: "11111111-1111-4111-8111-111111111111",
  domain: "publication.example", organizationId: "org-publication", operatorUserId: "operator-a",
  recipients: ["editorial"], recipientInventoryConfirmed: true,
};

const setup = (overrides: Partial<CustomMailDomainPorts> = {}) => {
  const writes: { sql: string; params: ReadonlyArray<string | number> }[] = [];
  const ports: CustomMailDomainPorts = {
    zone: async () => ({ name: config.domain, accountId: config.accountId, status: "active" }),
    database: async () => ({ name: "bnq-agent-inbox-skeleton-control" }),
    worker: async () => ({ controlDatabaseId: config.databaseId, primaryDomain: "quickcloud.dev", customMailDomainsVersion: "1" }),
    isHost: async () => false,
    registrations: async () => [], approvedRecipients: async () => [],
    query: async (sql, params) => { writes.push({ sql, params }); }, now: () => 123,
    ...overrides,
  };
  return { ports, writes };
};

describe("operator domain registration", () => {
  it("defaults to a checked, read-only plan; apply approves recipients and audits before enabling", async () => {
    const { ports, writes } = setup();
    expect(await registerCustomMailDomain(config, ports)).toMatchObject({ applied: false });
    expect(writes).toEqual([]);
    expect(await registerCustomMailDomain(config, ports, true)).toEqual({ applied: true, alreadyRegistered: false, stage: "skeleton", recipientCount: 1 });
    expect(writes).toHaveLength(4);
    expect(writes.map(({ sql }) => sql.split(" ").slice(0, 3).join(" "))).toEqual([
      "INSERT INTO mail_domains", "INSERT INTO mail_domain_recipients", "INSERT INTO control_audit", "UPDATE mail_domains SET",
    ]);
    expect(writes[0]!.sql).toContain("DO UPDATE SET organization_id = excluded.organization_id");
    expect(writes[2]!.params).toEqual([123, config.organizationId, config.operatorUserId, config.domain, '{"recipientCount":1}']);
  });

  it.each([
    { stage: undefined }, { stage: "other" }, { recipientInventoryConfirmed: false }, { domain: "bnq.pt" },
    { domain: "quickcloud.dev" }, { domain: "Publication.example" }, { domain: "pub.example; DELETE" },
    { recipients: ["admin"] }, { recipients: ["adm1n"] }, { recipients: ["editorial", "editorial"] },
    { recipients: [] }, { organizationId: "unsafe'org" }, { zoneId: "not-a-zone" },
  ])("rejects unsafe input before I/O: %j", async (invalid) => {
    const { ports, writes } = setup({ zone: async () => { throw new Error("must not reach I/O"); } });
    expect(() => parseCustomMailDomainInput({ ...config, ...invalid })).toThrow();
    await expect(registerCustomMailDomain({ ...config, ...invalid }, ports, true)).rejects.not.toThrow("must not reach I/O");
    expect(writes).toEqual([]);
  });

  it.each([
    { zone: async () => ({ name: "wrong.example", accountId: config.accountId, status: "active" }) },
    { zone: async () => ({ name: config.domain, accountId: "c".repeat(32), status: "active" }) },
    { zone: async () => ({ name: config.domain, accountId: config.accountId, status: "pending" }) },
    { database: async () => ({ name: "bnq-agent-inbox-production-control" }) },
    { worker: async () => ({ controlDatabaseId: "wrong-db", primaryDomain: "quickcloud.dev" }) },
    { worker: async () => ({ controlDatabaseId: config.databaseId, primaryDomain: "bnq.pt" }) },
    { isHost: async () => true },
    { isHost: async () => { throw new Error("API timeout"); } },
    { registrations: async () => [{ domain: config.domain, organization_id: "another-org", zone_id: config.zoneId, enabled: 0 }] },
    { registrations: async () => [{ domain: "another.example", organization_id: config.organizationId, zone_id: config.zoneId, enabled: 0 }] },
    { approvedRecipients: async () => ["editorial", "omitted"] },
    { registrations: async () => [{ domain: config.domain, organization_id: config.organizationId, zone_id: config.zoneId, enabled: 1 }] },
  ] satisfies Partial<CustomMailDomainPorts>[])("refuses mismatched targets or incomplete approvals without writing (%#)", async (overrides) => {
    const { ports, writes } = setup(overrides);
    await expect(registerCustomMailDomain(config, ports, true)).rejects.toThrow();
    expect(writes).toEqual([]);
  });

  it("does not enable intake if approval or its audit fails", async () => {
    for (const failure of ["mail_domain_recipients", "control_audit"]) {
      const { ports, writes } = setup();
      const query = ports.query;
      ports.query = async (sql, params) => {
        if (sql.includes(failure)) throw new Error("D1 unavailable");
        return query(sql, params);
      };
      await expect(registerCustomMailDomain(config, ports, true)).rejects.toThrow("D1 unavailable");
      expect(writes.some(({ sql }) => sql.startsWith("UPDATE"))).toBe(false);
    }
  });
});

describe("operator domain disable", () => {
  const registered = (enabled: number) => async () => [{ domain: config.domain, organization_id: config.organizationId, zone_id: config.zoneId, enabled }];
  const setupDisable = (overrides: Partial<DisableMailDomainPorts> = {}) => {
    const writes: { sql: string; params: ReadonlyArray<string | number> }[] = [];
    const ports: DisableMailDomainPorts = {
      database: async () => ({ name: "bnq-agent-inbox-skeleton-control" }),
      worker: async () => ({ controlDatabaseId: config.databaseId, primaryDomain: "quickcloud.dev", customMailDomainsVersion: "1" }),
      registrations: registered(1),
      lastOperatorDecision: async () => "registerMailDomain",
      query: async (sql, params) => { writes.push({ sql, params }); }, now: () => 456,
      ...overrides,
    };
    return { ports, writes };
  };

  it("plans read-only; apply disables intake first, then audits the operator decision", async () => {
    const { ports, writes } = setupDisable();
    expect(await disableCustomMailDomain(config, ports)).toEqual({ applied: false, alreadyDisabled: false, stage: "skeleton", wasEnabled: true });
    expect(writes).toEqual([]);
    expect(await disableCustomMailDomain(config, ports, true)).toEqual({ applied: true, alreadyDisabled: false, stage: "skeleton" });
    expect(writes.map(({ sql }) => sql.split(" ").slice(0, 3).join(" "))).toEqual(["UPDATE mail_domains SET", "INSERT INTO control_audit"]);
    expect(writes[0]!.sql).toContain("SET enabled = 0 WHERE domain = ? AND organization_id = ? AND zone_id = ?");
    expect(writes[0]!.params).toEqual([config.domain, config.organizationId, config.zoneId]);
    expect(writes[1]!.sql).toContain("'operator', 'disableMailDomain', 'mail_domain'");
    expect(writes[1]!.params).toEqual([456, config.organizationId, config.operatorUserId, config.domain, '{"wasEnabled":true}']);
  });

  it("needs no zone access and no custom-domain Worker version, so it works in an emergency", async () => {
    const { ports, writes } = setupDisable({ worker: async () => ({ controlDatabaseId: config.databaseId, primaryDomain: "quickcloud.dev" }) });
    expect("zone" in ports).toBe(false);
    await expect(disableCustomMailDomain(config, ports, true)).resolves.toMatchObject({ applied: true });
    expect(writes).toHaveLength(2);
  });

  it("is a no-op once disabled and audited", async () => {
    const { ports, writes } = setupDisable({ registrations: registered(0), lastOperatorDecision: async () => "disableMailDomain" });
    expect(await disableCustomMailDomain(config, ports, true)).toEqual({ applied: false, alreadyDisabled: true, stage: "skeleton" });
    expect(writes).toEqual([]);
  });

  it("a rerun after a failed audit writes only the missing audit row", async () => {
    const first = setupDisable({ query: async (sql) => { if (sql.includes("control_audit")) throw new Error("D1 unavailable"); } });
    await expect(disableCustomMailDomain(config, first.ports, true)).rejects.toThrow("D1 unavailable");
    const { ports, writes } = setupDisable({ registrations: registered(0) });
    expect(await disableCustomMailDomain(config, ports, true)).toMatchObject({ applied: true });
    expect(writes.map(({ sql }) => sql.split(" ").slice(0, 3).join(" "))).toEqual(["INSERT INTO control_audit"]);
    expect(writes[0]!.params.at(-1)).toBe('{"wasEnabled":false}');
  });

  it.each([
    { registrations: async () => [] },
    { registrations: async () => [{ domain: config.domain, organization_id: "another-org", zone_id: config.zoneId, enabled: 1 }] },
    { registrations: async () => [{ domain: config.domain, organization_id: config.organizationId, zone_id: "c".repeat(32), enabled: 1 }] },
    { registrations: async () => [{ domain: "another.example", organization_id: config.organizationId, zone_id: config.zoneId, enabled: 1 }] },
    { registrations: async () => [
      { domain: config.domain, organization_id: config.organizationId, zone_id: config.zoneId, enabled: 1 },
      { domain: "another.example", organization_id: config.organizationId, zone_id: config.zoneId, enabled: 1 },
    ] },
    { database: async () => ({ name: "bnq-agent-inbox-production-control" }) },
    { worker: async () => ({ controlDatabaseId: "wrong-db", primaryDomain: "quickcloud.dev" }) },
    { worker: async () => ({ controlDatabaseId: config.databaseId, primaryDomain: "bnq.pt" }) },
  ] satisfies Partial<DisableMailDomainPorts>[])("refuses a registration or target that does not match exactly, without writing (%#)", async (overrides) => {
    const { ports, writes } = setupDisable(overrides);
    await expect(disableCustomMailDomain(config, ports, true)).rejects.toThrow();
    expect(writes).toEqual([]);
  });

  it("rejects unsafe input before I/O", async () => {
    const { ports, writes } = setupDisable({ database: async () => { throw new Error("must not reach I/O"); } });
    await expect(disableCustomMailDomain({ ...config, stage: "other" }, ports, true)).rejects.toThrow("explicit known stage is required");
    expect(writes).toEqual([]);
  });

  it("register --apply re-enables a disabled registration with a new audit row", async () => {
    const { ports, writes } = setup({ registrations: registered(0), approvedRecipients: async () => ["editorial"] });
    expect(await registerCustomMailDomain(config, ports, true)).toMatchObject({ applied: true, alreadyRegistered: false });
    expect(writes.map(({ sql }) => sql.split(" ").slice(0, 3).join(" "))).toEqual([
      "INSERT INTO mail_domains", "INSERT INTO mail_domain_recipients", "INSERT INTO control_audit", "UPDATE mail_domains SET",
    ]);
    expect(writes[3]!.sql).toContain("SET enabled = 1");
  });
});
