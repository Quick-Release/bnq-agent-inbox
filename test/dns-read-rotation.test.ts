import { describe, expect, it } from "vitest";
import { reminderDueDate, type RotationPorts, rotateDnsReadToken, STORE_PROPAGATION_MS } from "../scripts/dns-read-rotation.ts";
import { fakeCloudflareAccount } from "./fake-cloudflare-account.ts";

/**
 * The DNS-read token rotation (ADR 0008, amended): mint the new token, copy
 * it to Secrets Store, check one address lookup through the host check,
 * revoke the old token, record the new id and date, open a reminder issue.
 * Every external system is a fake; the token value must never be printed.
 */

const ACCOUNT_ID = "account-under-test";
const ZONE_ID = "zone-under-test";
const MANAGER = "token-manager-value";
const NAME = "BNQ_AGENT_INBOX_SKELETON_DNS_READ_TOKEN";

const setup = () => {
  const cloudflare = fakeCloudflareAccount({
    accountId: ACCOUNT_ID,
    managerToken: MANAGER,
    zoneId: ZONE_ID,
    records: [{ name: "example.test", type: "MX" }, { name: "*.example.test", type: "A" }],
  });
  const old = cloudflare.existingToken({ name: "skeleton dns read (old)" });
  cloudflare.putStoreValue(NAME, old.value);
  const vault = new Map<string, string>([
    [NAME, old.value],
    [`${NAME}_ID`, old.id],
    [`${NAME}_CREATED_ON`, "2025-12-01"],
  ]);
  const issues: Array<{ title: string; body: string }> = [];
  const lines: string[] = [];
  const ports: RotationPorts = {
    cloudflare: cloudflare.api,
    vault: {
      get: async (name) => {
        const value = vault.get(name);
        if (value === undefined) throw new Error(`no secret ${name}`);
        return value;
      },
      set: async (name, value) => void vault.set(name, value),
    },
    issues: {
      open: async (title, body) => {
        issues.push({ title, body });
        return `https://github.test/issues/${issues.length}`;
      },
    },
    sleep: async () => {},
    log: (line) => void lines.push(line),
  };
  const request = { stage: "skeleton", accountId: ACCOUNT_ID, zoneId: ZONE_ID, checkHost: "example.test", managerToken: MANAGER, today: new Date("2026-12-08T10:00:00Z") };
  return { cloudflare, old, vault, issues, lines, ports, request };
};

describe("DNS-read token rotation", () => {
  it("replaces the stage's token everywhere, revokes the old one and opens a reminder", async () => {
    const { cloudflare, old, vault, issues, ports, request } = setup();

    await rotateDnsReadToken(request, ports);

    const fresh = cloudflare.tokens.find((t) => t.value === vault.get(NAME));
    expect(fresh).toBeDefined();
    expect(fresh).toMatchObject({ revoked: false, expiresOn: undefined, zoneId: ZONE_ID, zoneGroups: ["DNS Read"], accountGroups: [] });
    expect(cloudflare.storeValue(NAME)).toBe(fresh?.value);
    expect(vault.get(`${NAME}_ID`)).toBe(fresh?.id);
    expect(vault.get(`${NAME}_CREATED_ON`)).toBe("2026-12-08");
    expect(old.revoked).toBe(true);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.title).toBe("Rotate the skeleton DNS-read token by 2027-11-08");
  });

  it("leaves no token live but the new one, and gives no other token anything beyond Secrets Store for an hour", async () => {
    const { cloudflare, vault, ports, request } = setup();

    await rotateDnsReadToken(request, ports);

    expect(cloudflare.tokens.filter((t) => !t.revoked).map((t) => t.value)).toEqual([vault.get(NAME)]);
    for (const helper of cloudflare.tokens.filter((t) => t.accountGroups.length > 0)) {
      expect(helper.accountGroups).toEqual(["Secrets Store Read", "Secrets Store Write"]);
      expect(helper.zoneGroups).toEqual([]);
      expect(helper.expiresOn).toBe("2026-12-08T11:00:00Z");
    }
  });

  it("puts the old token back and revokes the new one when the lookup check fails", async () => {
    const { cloudflare, old, vault, issues, ports, request } = setup();

    await expect(rotateDnsReadToken({ ...request, checkHost: "no-record.example.test" }, ports)).rejects.toThrow(/no-record\.example\.test/);

    expect(old.revoked).toBe(false);
    expect(cloudflare.tokens.filter((t) => !t.revoked)).toEqual([old]);
    expect(vault.get(NAME)).toBe(old.value);
    expect(cloudflare.storeValue(NAME)).toBe(old.value);
    expect(vault.get(`${NAME}_ID`)).toBe(old.id);
    expect(vault.get(`${NAME}_CREATED_ON`)).toBe("2025-12-01");
    expect(issues).toEqual([]);
  });

  it("never prints a token value, whether it succeeds or rolls back", async () => {
    for (const checkHost of ["example.test", "no-record.example.test"]) {
      const { cloudflare, issues, lines, ports, request } = setup();
      const error = await rotateDnsReadToken({ ...request, checkHost }, ports).then(() => undefined, (e: unknown) => e);

      const printed = [...lines, ...issues.flatMap((i) => [i.title, i.body]), String(error), (error as Error | undefined)?.stack ?? ""].join("\n");
      expect(cloudflare.tokens.length).toBeGreaterThan(2);
      for (const value of [MANAGER, ...cloudflare.tokens.map((t) => t.value)]) expect(printed, checkHost).not.toContain(value);
    }
  });

  it("retries the check while the new token is not yet accepted", async () => {
    const { cloudflare, old, ports, request } = setup();
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) cloudflare.failNext("GET", /\/dns_records$/);

    await rotateDnsReadToken(request, { ...ports, sleep: async (ms) => void waits.push(ms) });

    expect(old.revoked).toBe(true);
    expect(waits.filter((ms) => ms < STORE_PROPAGATION_MS).length).toBeGreaterThanOrEqual(1);
  });

  it("keeps the new token and says what is left to do when revoking the old one fails", async () => {
    const { cloudflare, old, vault, issues, ports, request } = setup();
    cloudflare.failNext("DELETE", new RegExp(`/tokens/${old.id}$`));

    const error = await rotateDnsReadToken(request, ports).then(() => undefined, (e: unknown) => e as Error);

    expect(error?.message).toMatch(new RegExp(`revoke the old token ${old.id}`));
    const fresh = cloudflare.tokens.find((t) => t.value === vault.get(NAME));
    expect(fresh?.revoked).toBe(false);
    expect(cloudflare.storeValue(NAME)).toBe(fresh?.value);
    expect(old.revoked).toBe(false);
    expect(issues).toEqual([]);
  });

  it("leaves the old token alone and no new one live when a mint fails", async () => {
    for (const skip of [0, 1]) {
      const { cloudflare, old, vault, ports, request } = setup();
      cloudflare.failNext("POST", /\/tokens$/, skip);

      await expect(rotateDnsReadToken(request, ports)).rejects.toThrow();

      expect(cloudflare.tokens.filter((t) => !t.revoked), `mint ${skip + 1} fails`).toEqual([old]);
      expect(vault.get(NAME)).toBe(old.value);
      expect(cloudflare.storeValue(NAME)).toBe(old.value);
    }
  });

  it("keeps the new token live and keeps the first failure when putting the old one back in Secrets Store fails", async () => {
    const { cloudflare, old, vault, ports, request } = setup();
    cloudflare.failNext("PATCH", /\/secrets\/[^/]+$/, 1);

    const error = await rotateDnsReadToken({ ...request, checkHost: "no-record.example.test" }, ports).then(() => undefined, (e: unknown) => e as Error);

    expect(error?.message).toMatch(/no-record\.example\.test/);
    expect(error?.message).toMatch(/copy the old value back to Secrets Store/);
    // The Worker still reads the new token from Secrets Store: revoking it would break the host check.
    const fresh = cloudflare.tokens.find((t) => t.value === cloudflare.storeValue(NAME));
    expect(fresh).toBeDefined();
    expect(fresh).not.toBe(old);
    expect(fresh!.revoked).toBe(false);
    expect(old.revoked).toBe(false);
    expect(error?.message).toMatch(new RegExp(`then revoke the new token ${fresh!.id}`));
    expect(vault.get(NAME)).toBe(old.value);
  });

  it("keeps the new token live when putting the old value back in Sigillo fails", async () => {
    const { cloudflare, old, ports, request } = setup();
    let sets = 0;
    const failingSecondSet: RotationPorts = {
      ...ports,
      vault: { ...ports.vault, set: async (name, value) => {
        // The first set saves the new value; the second, the rollback, fails.
        if (++sets === 2) throw new Error("Sigillo unavailable");
        await ports.vault.set(name, value);
      } },
    };

    const error = await rotateDnsReadToken({ ...request, checkHost: "no-record.example.test" }, failingSecondSet).then(() => undefined, (e: unknown) => e as Error);

    expect(error?.message).toMatch(/Sigillo unavailable/);
    expect(cloudflare.storeValue(NAME)).toBe(old.value);
    // Sigillo still holds the new value, so the new token stays live until that is fixed by hand.
    const fresh = cloudflare.tokens.find((t) => t.name === "bnq-agent-inbox skeleton dns read (2026-12-08)");
    expect(fresh?.revoked).toBe(false);
    expect(old.revoked).toBe(false);
    expect(error?.message).toMatch(new RegExp(`then revoke the new token ${fresh!.id}`));
  });

  it("refuses before minting anything when Sigillo has no id for the current token", async () => {
    const { cloudflare, vault, ports, request } = setup();
    vault.delete(`${NAME}_ID`);

    await expect(rotateDnsReadToken(request, ports)).rejects.toThrow(`${NAME}_ID`);

    expect(cloudflare.tokens).toHaveLength(1);
  });
});

describe("the reminder's due date", () => {
  it("is eleven calendar months later, on the month's last day when the day does not exist", () => {
    expect(reminderDueDate(new Date("2026-12-08T23:59:00Z"))).toBe("2027-11-08");
    expect(reminderDueDate(new Date("2026-01-31T00:00:00Z"))).toBe("2026-12-31");
    expect(reminderDueDate(new Date("2026-03-31T00:00:00Z"))).toBe("2027-02-28");
    expect(reminderDueDate(new Date("2027-03-30T00:00:00Z"))).toBe("2028-02-29");
  });
});
