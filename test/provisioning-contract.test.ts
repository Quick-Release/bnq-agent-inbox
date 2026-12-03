import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import contractSource from "../src/contract/provisioning.ts?raw";
import type * as Contract from "../src/contract/provisioning.ts";
import * as Schemas from "../src/provisioning-schema.ts";

/**
 * The contract file is copied into Banquinha and both sides check its hash
 * (ADR 0004). Changing the file means changing this hash on purpose, and
 * telling Banquinha.
 */
const CONTRACT_SHA256 = "703311aff41837530e27d5cf49b1393f3061732662143c603d122d4742154b4d";

const sha256 = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");

// Type-level: each Effect Schema decodes to exactly the contract's type.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Same<A, B> = Equal<A, B> extends true ? true : Mutual<A, B>;
const typeChecks: {
  context: Same<typeof Schemas.ProvisioningContextV1.Type, Contract.ProvisioningContextV1>;
  createInbox: Same<typeof Schemas.CreateInboxInputV1.Type, Contract.CreateInboxInputV1>;
  isAddressAvailable: Same<typeof Schemas.IsAddressAvailableInputV1.Type, Contract.IsAddressAvailableInputV1>;
  inboxRef: Same<typeof Schemas.InboxRefInputV1.Type, Contract.InboxRefInputV1>;
  setPolicyMode: Same<typeof Schemas.SetPolicyModeInputV1.Type, Contract.SetPolicyModeInputV1>;
  allowlist: Same<typeof Schemas.AllowlistEntriesInputV1.Type, Contract.AllowlistEntriesInputV1>;
  listQuarantine: Same<typeof Schemas.ListQuarantineInputV1.Type, Contract.ListQuarantineInputV1>;
} = { context: true, createInbox: true, isAddressAvailable: true, inboxRef: true, setPolicyMode: true, allowlist: true, listQuarantine: true };

const context: Contract.ProvisioningContextV1 = {
  schemaVersion: 1, organizationId: "org_01H.x:y-z", actorUserId: "user-1", actorRole: "viewer",
  impersonating: true, requestId: "req-1", traceId: "trace-1", correlationId: "corr-1",
};

/** One full example of each shape; every optional key present, so dropping any key tests "required". */
const examples: ReadonlyArray<{
  readonly name: string;
  readonly schema: Schema.Top & { readonly DecodingServices: never };
  readonly value: Record<string, unknown>;
  readonly optional: ReadonlyArray<string>;
}> = [
  { name: "context", schema: Schemas.ProvisioningContextV1, value: { ...context }, optional: ["traceId", "correlationId"] },
  { name: "createInbox", schema: Schemas.CreateInboxInputV1, value: { schemaVersion: 1, localPart: "name" }, optional: [] },
  { name: "isAddressAvailable", schema: Schemas.IsAddressAvailableInputV1, value: { schemaVersion: 1, localPart: "name" }, optional: [] },
  { name: "inboxRef", schema: Schemas.InboxRefInputV1, value: { schemaVersion: 1, inboxId: crypto.randomUUID() }, optional: [] },
  {
    name: "setPolicyMode", schema: Schemas.SetPolicyModeInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), mode: "any_authenticated" }, optional: [],
  },
  {
    name: "allowlist", schema: Schemas.AllowlistEntriesInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), entries: ["outside.test"] }, optional: [],
  },
  {
    name: "listQuarantine", schema: Schemas.ListQuarantineInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), limit: 100, cursor: { receivedAt: 0, id: "m" } },
    optional: ["limit", "cursor"],
  },
];

describe("provisioning contract", () => {
  it("is the file Banquinha copies, by hash", async () => {
    expect(await sha256(contractSource)).toBe(CONTRACT_SHA256);
  });

  it("imports nothing, so Banquinha needs no dependency to use it", () => {
    expect(contractSource).not.toMatch(/^\s*(import|export\s+\*|export\s+\{[^}]*\}\s+from)\b/m);
    expect(contractSource).not.toMatch(/\brequire\(|\bimport\(/);
  });

  it("has Effect Schemas whose types are the contract's types", () => {
    expect(Object.values(typeChecks).every(Boolean)).toBe(true);
  });

  it.each(examples)("$name: accepts the contract's shape exactly", ({ schema, value, optional }) => {
    const decode = Schemas.decodeStrict(schema);
    expect(decode(value)).toEqual(value);
    expect(decode({ ...value, unexpected: 1 })).toBeUndefined();
    expect(decode({ ...value, schemaVersion: 2 })).toBeUndefined();
    for (const key of Object.keys(value)) {
      const { [key]: _, ...without } = value;
      if (optional.includes(key)) expect(decode(without), `without ${key}`).toEqual(without);
      else expect(decode(without), `without ${key}`).toBeUndefined();
    }
  });

  it("checks ids against the contract's safe-id pattern and roles against its list", () => {
    const decode = Schemas.decodeStrict(Schemas.ProvisioningContextV1);
    const pattern = new RegExp(contractSourcePattern());
    for (const id of ["a", "A1", "org_1.2:3-4", "x".repeat(128)]) {
      expect(pattern.test(id)).toBe(true);
      expect(decode({ ...context, organizationId: id }), id).toBeDefined();
    }
    for (const id of ["", "-a", ".a", "a b", "a/b", "x".repeat(129), "é", "a\n"]) {
      expect(decode({ ...context, organizationId: id }), JSON.stringify(id)).toBeUndefined();
    }
    for (const role of ["owner", "admin", "member", "viewer"] satisfies ReadonlyArray<Contract.ActorRole>) {
      expect(decode({ ...context, actorRole: role })).toBeDefined();
    }
    expect(decode({ ...context, actorRole: "staff" })).toBeUndefined();
  });
});

const contractSourcePattern = (): string => {
  const match = /SAFE_ID_PATTERN = "([^"]+)"/.exec(contractSource);
  if (!match) throw new Error("SAFE_ID_PATTERN not found in the contract");
  return match[1]!;
};
