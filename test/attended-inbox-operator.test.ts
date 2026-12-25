import { describe, expect, it } from "vitest";
import { mailBackstopRule, privacyProofRules } from "../retention-limits.ts";
import { assistInbox, attendInbox, type AttendedInboxPorts, parseAttendedInboxInput, releaseInbox } from "../scripts/attended-inbox.ts";
import { parseCustomMailDomainInput } from "../scripts/custom-mail-domain.ts";
import { answerDeadline } from "../src/attended-mail.ts";
import { assistedAddressesOf, attendedAddressesOf, resolveStage, STAGE_NAMES } from "../stages.ts";

const config = {
  stage: "production", databaseId: "11111111-1111-4111-8111-111111111111", inboxId: "inbox-1", organizationId: "org-1",
  operatorUserId: "operator-1", alertAddresses: ["Rui@Pessoal.example", "ana@pessoal.example"], senderName: "Loja",
};
type Inbox = NonNullable<Awaited<ReturnType<AttendedInboxPorts["inbox"]>>>;
const setup = (inbox: Partial<Inbox> = {}) => {
  const writes: { sql: string; params: ReadonlyArray<string | number> }[] = [];
  const ports: AttendedInboxPorts = {
    database: async () => ({ name: "bnq-agent-inbox-production-control" }),
    worker: async () => ({ controlDatabaseId: config.databaseId, primaryDomain: "bnq.pt" }),
    inbox: async () => ({
      organization_id: "org-1", status: "active", provisioned_at: 1, local_part: "suporte", domain: "banquinha.pt", grants: 0, sender_name: null, assisted_since: null, alert_addresses: [], ...inbox,
    }),
    query: async (sql, params) => { writes.push({ sql, params }); }, now: () => 5,
  };
  return { ports, writes };
};

describe("operator: attend an inbox", () => {
  it("plans without writing, then applies; addresses stay out of the output and the audit", async () => {
    const { ports, writes } = setup();
    expect(await attendInbox(config, ports)).toMatchObject({ applied: false });
    expect(writes).toEqual([]);
    const result = await attendInbox(config, ports, true);
    expect(result).toEqual({ applied: true, alreadyAttended: false, stage: "production", alertAddresses: 2 });
    expect(JSON.stringify([result, writes[0]])).not.toContain("pessoal");
    expect(writes.at(-1)!.params).toEqual(["inbox-1", '["ana@pessoal.example","rui@pessoal.example"]']);
  });

  it("accepts its own parsed input, as the command passes it", () => {
    const parsed = parseAttendedInboxInput(config);
    expect(parseAttendedInboxInput(parsed)).toEqual(parsed);
  });

  it("changes nothing when already set so", async () => {
    const { ports, writes } = setup({ sender_name: "Loja", alert_addresses: ["ana@pessoal.example", "rui@pessoal.example"] });
    expect(await attendInbox(config, ports, true)).toMatchObject({ applied: false, alreadyAttended: true });
    expect(writes).toEqual([]);
  });

  it.each([
    [{}, { organization_id: "other" }], [{}, { status: "deleted" }], [{}, { domain: "" }], [{}, { local_part: "outro" }], [{ alertAddresses: ["x@banquinha.pt"] }, {}], [{}, { grants: 1 }],
    [{ alertAddresses: [] }, {}], [{ alertAddresses: ["pessoal.example"] }, {}], [{ alertAddresses: ["a@b.example", "A@b.example"] }, {}],
    [{ senderName: "a\r\nBcc: x" }, {}], [{ stage: "other" }, {}],
  ])("refuses %j on %j without writing", async (input, inbox) => {
    const { ports, writes } = setup(inbox);
    await expect(attendInbox({ ...config, ...input }, ports, true)).rejects.toThrow();
    expect(writes).toEqual([]);
  });
});

describe("operator: release an inbox", () => {
  it("plans, then audits and removes the people's addresses with it", async () => {
    const { ports, writes } = setup({ sender_name: "Loja", alert_addresses: ["ana@pessoal.example"] });
    expect(await releaseInbox(config, ports)).toEqual({ applied: false, attended: true, stage: "production" });
    expect(writes).toEqual([]);
    expect(await releaseInbox(config, ports, true)).toEqual({ applied: true, attended: false, stage: "production" });
    expect(writes.map(({ sql }) => sql.split(" ").slice(0, 3).join(" "))).toEqual([
      "INSERT INTO control_audit", "DELETE FROM assisted_inboxes", "DELETE FROM attended_alert_recipients", "DELETE FROM attended_inboxes",
    ]);
  });

  it("does nothing to an inbox that isn't attended, and refuses another organization's", async () => {
    const { ports, writes } = setup();
    expect(await releaseInbox(config, ports, true)).toMatchObject({ applied: false, attended: false });
    await expect(releaseInbox(config, setup({ organization_id: "other" }).ports, true)).rejects.toThrow();
    expect(writes).toEqual([]);
  });
});

describe("operator: switch the assistant (ADR 0020)", () => {
  const told = { ...config, noticePublished: true };

  it("plans, then audits and switches on from now, and off again", async () => {
    const off = setup({ sender_name: "Loja" });
    expect(await assistInbox(told, true, off.ports)).toEqual({ applied: false, assistant: "off", stage: "production" });
    expect(off.writes).toEqual([]);
    expect(await assistInbox(told, true, off.ports, true)).toMatchObject({ applied: true, assistant: "on" });
    expect(off.writes.map(({ params }) => params)).toEqual([[5, "org-1", "operator-1", "assistInbox", "inbox-1"], ["inbox-1", 5]]);
    const on = setup({ sender_name: "Loja", assisted_since: 5 });
    expect(await assistInbox(config, false, on.ports, true)).toMatchObject({ applied: true, assistant: "off" });
    expect(on.writes.at(-1)!.sql).toContain("DELETE FROM assisted_inboxes");
    expect(await assistInbox(told, true, on.ports, true)).toMatchObject({ applied: false, assistant: "on" });
  });

  it.each([
    ["the privacy address", told, { sender_name: "Loja", local_part: "privacidade" }], ["an inbox that isn't attended", told, {}],
    ["people who weren't told", config, { sender_name: "Loja" }], ["another organization's inbox", told, { sender_name: "Loja", organization_id: "other" }],
  ])("refuses %s", async (_name, input, inbox) => {
    const { ports, writes } = setup(inbox);
    await expect(assistInbox(input, true, ports, true)).rejects.toThrow();
    expect(writes).toEqual([]);
  });

  it("may never list the privacy address, nor one that isn't attended", () => {
    for (const stage of STAGE_NAMES) {
      const assisted = assistedAddressesOf(stage);
      expect(assisted.filter((address) => address.startsWith("privacidade@"))).toEqual([]);
      expect(assisted.filter((address) => !attendedAddressesOf(stage).includes(address))).toEqual([]);
    }
  });
});

describe("contact names on an organization's own domain", () => {
  const domain = {
    stage: "production", accountId: "a".repeat(32), zoneId: "b".repeat(32), databaseId: config.databaseId, domain: "loja.example",
    organizationId: "org-1", operatorUserId: "operator-1", recipients: ["suporte", "privacidade", "pedidos"], recipientInventoryConfirmed: true,
  };
  it("needs each reserved name confirmed, and never allows a CA or mail-system name", () => {
    expect(() => parseCustomMailDomainInput(domain)).toThrow();
    const parsed = parseCustomMailDomainInput({ ...domain, contactNamesConfirmed: ["suporte", "privacidade"] });
    expect(parsed.recipients).toEqual(domain.recipients);
    // The command parses its file, then the registration parses that again.
    expect(parseCustomMailDomainInput(parsed)).toEqual(parsed);
    for (const name of ["postmaster", "sup0rte"]) {
      expect(() => parseCustomMailDomainInput({ ...domain, recipients: [name], contactNamesConfirmed: [name] })).toThrow();
    }
  });
});

describe("dates", () => {
  it("locks each proof for as long as it is kept: ten years in production, a day on the test stage", () => {
    const stage = (name: string) => resolveStage(name, { MAIL_ZONE_ID: "z", ALERT_EMAIL: "a@b.example" }).privacyProofDays;
    expect(stage("skeleton")).toBe(1);
    const { locks, lifecycleRules } = privacyProofRules(stage("production"));
    const tenYears = (Date.UTC(2036, 11, 25) - Date.UTC(2026, 11, 25)) / 1000;
    expect(locks[0]!.condition.maxAgeSeconds).toBeGreaterThanOrEqual(tenYears);
    expect(lifecycleRules[0]!.deleteObjectsTransition.condition.maxAge).toBe(locks[0]!.condition.maxAgeSeconds);
    expect(mailBackstopRule.deleteObjectsTransition.condition.maxAge).toBeLessThan(tenYears);
  });

  it("gives one calendar month to answer, the last day of a shorter one", () => {
    expect(answerDeadline(Date.UTC(2026, 11, 25))).toBe(Date.UTC(2027, 0, 25));
    expect(answerDeadline(Date.UTC(2027, 0, 31))).toBe(Date.UTC(2027, 1, 28));
  });
});
