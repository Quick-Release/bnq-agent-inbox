import type { Schema } from "effect";
import { describe, expect, it } from "vitest";
import contractSource from "../src/contract/provisioning.ts?raw";
import type * as Contract from "../src/contract/provisioning.ts";
import * as Schemas from "../src/provisioning-schema.ts";
import type { ActFailure, PlanRefusal } from "../src/inbox-acts.ts";
import type { AgentState } from "../src/message-view.ts";

/**
 * The contract file is copied into Banquinha and both sides check its hash
 * (ADR 0004). Changing the file means changing this hash on purpose, and
 * telling Banquinha.
 */
const CONTRACT_SHA256 = "79c96a44a276b3c572b88b203c12690701d8f8beb70bc8b8f03f4a7319ce8709";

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
  listInboxes: Same<typeof Schemas.ListInboxesInputV1.Type, Contract.ListInboxesInputV1>;
  listMailDomains: Same<typeof Schemas.ListMailDomainsInputV1.Type, Contract.ListMailDomainsInputV1>;
  updateInbox: Same<typeof Schemas.UpdateInboxInputV1.Type, Contract.UpdateInboxInputV1>;
  isAddressAvailable: Same<typeof Schemas.IsAddressAvailableInputV1.Type, Contract.IsAddressAvailableInputV1>;
  inboxRef: Same<typeof Schemas.InboxRefInputV1.Type, Contract.InboxRefInputV1>;
  setPolicyMode: Same<typeof Schemas.SetPolicyModeInputV1.Type, Contract.SetPolicyModeInputV1>;
  allowlist: Same<typeof Schemas.AllowlistEntriesInputV1.Type, Contract.AllowlistEntriesInputV1>;
  listQuarantine: Same<typeof Schemas.ListQuarantineInputV1.Type, Contract.ListQuarantineInputV1>;
  createPrincipal: Same<typeof Schemas.CreatePrincipalInputV1.Type, Contract.CreatePrincipalInputV1>;
  listPrincipals: Same<typeof Schemas.ListPrincipalsInputV1.Type, Contract.ListPrincipalsInputV1>;
  principalRef: Same<typeof Schemas.PrincipalRefInputV1.Type, Contract.PrincipalRefInputV1>;
  issueCredential: Same<typeof Schemas.IssueCredentialInputV1.Type, Contract.IssueCredentialInputV1>;
  rotateCredential: Same<typeof Schemas.RotateCredentialInputV1.Type, Contract.RotateCredentialInputV1>;
  credentialRef: Same<typeof Schemas.CredentialRefInputV1.Type, Contract.CredentialRefInputV1>;
  listCredentials: Same<typeof Schemas.ListCredentialsInputV1.Type, Contract.ListCredentialsInputV1>;
  setGrant: Same<typeof Schemas.SetGrantInputV1.Type, Contract.SetGrantInputV1>;
  grantRef: Same<typeof Schemas.GrantRefInputV1.Type, Contract.GrantRefInputV1>;
  listGrants: Same<typeof Schemas.ListGrantsInputV1.Type, Contract.ListGrantsInputV1>;
  listInboxActivity: Same<typeof Schemas.ListInboxActivityInputV1.Type, Contract.ListInboxActivityInputV1>;
  getInboxUsage: Same<typeof Schemas.GetInboxUsageInputV1.Type, Contract.GetInboxUsageInputV1>;
  listControlAudit: Same<typeof Schemas.ListControlAuditInputV1.Type, Contract.ListControlAuditInputV1>;
  findMessages: Same<typeof Schemas.FindMessagesInputV1.Type, Contract.FindMessagesInputV1>;
  eraseMessages: Same<typeof Schemas.EraseMessagesInputV1.Type, Contract.EraseMessagesInputV1>;
  restoreMessages: Same<typeof Schemas.RestoreMessagesInputV1.Type, Contract.RestoreMessagesInputV1>;
  addFeedSubscription: Same<typeof Schemas.AddFeedSubscriptionInputV1.Type, Contract.AddFeedSubscriptionInputV1>;
  feedSubscriptionRef: Same<typeof Schemas.FeedSubscriptionRefInputV1.Type, Contract.FeedSubscriptionRefInputV1>;
  listAttendedInboxes: Same<typeof Schemas.ListAttendedInboxesInputV1.Type, Contract.ListAttendedInboxesInputV1>;
  listAttendedMessages: Same<typeof Schemas.ListAttendedMessagesInputV1.Type, Contract.ListAttendedMessagesInputV1>;
  attendedMessageRef: Same<typeof Schemas.AttendedMessageRefInputV1.Type, Contract.AttendedMessageRefInputV1>;
  openAttendedFile: Same<typeof Schemas.OpenAttendedFileInputV1.Type, Contract.OpenAttendedFileInputV1>;
  answerAttendedMessage: Same<typeof Schemas.AnswerAttendedMessageInputV1.Type, Contract.AnswerAttendedMessageInputV1>;
  recordPrivacyRequest: Same<typeof Schemas.RecordPrivacyRequestInputV1.Type, Contract.RecordPrivacyRequestInputV1>;
  // The contract repeats these lists (it imports nothing); they must match the act pipeline's own.
  actOutcomes: Same<Contract.ActOutcomeV1, "applied" | "no_op" | "replayed" | ActFailure["failure"] | PlanRefusal["failure"]>;
  agentStates: Same<Contract.AgentStateV1, AgentState>;
} = {
  context: true, createInbox: true, listInboxes: true, listMailDomains: true, updateInbox: true, isAddressAvailable: true, inboxRef: true, setPolicyMode: true, allowlist: true, listQuarantine: true,
  createPrincipal: true, listPrincipals: true, principalRef: true, issueCredential: true, rotateCredential: true, credentialRef: true, listCredentials: true,
  setGrant: true, grantRef: true, listGrants: true, listInboxActivity: true, getInboxUsage: true, listControlAudit: true,
  findMessages: true, eraseMessages: true, restoreMessages: true, addFeedSubscription: true, feedSubscriptionRef: true,
  listAttendedInboxes: true, listAttendedMessages: true, attendedMessageRef: true, openAttendedFile: true, answerAttendedMessage: true, recordPrivacyRequest: true,
  actOutcomes: true, agentStates: true,
};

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
  {
    name: "createInbox", schema: Schemas.CreateInboxInputV1,
    value: { schemaVersion: 1, localPart: "name", purpose: "Invoices", policyMode: "any_authenticated", retentionDays: 30 },
    optional: ["policyMode", "retentionDays"],
  },
  {
    name: "listInboxes", schema: Schemas.ListInboxesInputV1,
    value: { schemaVersion: 1, limit: 100, cursor: { createdAt: 0, inboxId: "i" }, includeDeleted: true, domain: "example.com" },
    optional: ["limit", "cursor", "includeDeleted", "domain"],
  },
  { name: "listMailDomains", schema: Schemas.ListMailDomainsInputV1, value: { schemaVersion: 1 }, optional: [] },
  {
    name: "updateInbox", schema: Schemas.UpdateInboxInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), purpose: "Invoices", retentionDays: 30 }, optional: ["retentionDays"],
  },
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
  {
    name: "createPrincipal", schema: Schemas.CreatePrincipalInputV1,
    value: { schemaVersion: 1, name: "Invoice agent", description: "" }, optional: ["description"],
  },
  {
    name: "listPrincipals", schema: Schemas.ListPrincipalsInputV1,
    value: { schemaVersion: 1, limit: 100, cursor: { createdAt: 0, principalId: "p" }, includeDeleted: true },
    optional: ["limit", "cursor", "includeDeleted"],
  },
  { name: "principalRef", schema: Schemas.PrincipalRefInputV1, value: { schemaVersion: 1, principalId: crypto.randomUUID() }, optional: [] },
  {
    name: "issueCredential", schema: Schemas.IssueCredentialInputV1,
    value: { schemaVersion: 1, principalId: crypto.randomUUID(), label: "prod", ttlDays: 30 }, optional: ["label", "ttlDays"],
  },
  {
    name: "rotateCredential", schema: Schemas.RotateCredentialInputV1,
    value: { schemaVersion: 1, keyId: "Ab3dEf6hIj9L", overlapSeconds: 0 }, optional: ["overlapSeconds"],
  },
  { name: "credentialRef", schema: Schemas.CredentialRefInputV1, value: { schemaVersion: 1, keyId: "0123456789az" }, optional: [] },
  {
    name: "listCredentials", schema: Schemas.ListCredentialsInputV1,
    value: { schemaVersion: 1, principalId: crypto.randomUUID(), limit: 1, cursor: { createdAt: 0, keyId: "0123456789az" } },
    optional: ["limit", "cursor"],
  },
  {
    name: "setGrant", schema: Schemas.SetGrantInputV1,
    value: { schemaVersion: 1, principalId: crypto.randomUUID(), inboxId: crypto.randomUUID(), scopes: ["read", "act"] }, optional: [],
  },
  {
    name: "grantRef", schema: Schemas.GrantRefInputV1,
    value: { schemaVersion: 1, principalId: crypto.randomUUID(), inboxId: crypto.randomUUID() }, optional: [],
  },
  {
    name: "listGrants by principal", schema: Schemas.ListGrantsInputV1,
    value: { schemaVersion: 1, principalId: crypto.randomUUID(), limit: 100, cursor: { createdAt: 0, principalId: "p", inboxId: "i" } },
    optional: ["limit", "cursor"],
  },
  {
    name: "listGrants by inbox", schema: Schemas.ListGrantsInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), limit: 1, cursor: { createdAt: 0, principalId: "p", inboxId: "i" } },
    optional: ["limit", "cursor"],
  },
  {
    name: "listInboxActivity", schema: Schemas.ListInboxActivityInputV1,
    value: {
      schemaVersion: 1, inboxId: crypto.randomUUID(), limit: 100, cursor: { at: 0, id: 0 }, principalId: crypto.randomUUID(), outcome: "applied",
    },
    optional: ["limit", "cursor", "principalId", "outcome"],
  },
  {
    name: "getInboxUsage", schema: Schemas.GetInboxUsageInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), from: "2026-12-01", to: "2026-12-31" }, optional: [],
  },
  {
    name: "listControlAudit", schema: Schemas.ListControlAuditInputV1,
    value: { schemaVersion: 1, limit: 1, cursor: { at: 0, id: 0 }, method: "createInbox", targetId: "p/i" },
    optional: ["limit", "cursor", "method", "targetId"],
  },
  {
    name: "findMessages", schema: Schemas.FindMessagesInputV1,
    value: {
      schemaVersion: 1, inboxId: crypto.randomUUID(), sender: "person@outside.test", limit: 100,
      cursor: { receivedAt: 0, messageId: crypto.randomUUID() },
    },
    optional: ["limit", "cursor"],
  },
  {
    name: "eraseMessages by ids", schema: Schemas.EraseMessagesInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), messageIds: [crypto.randomUUID()] }, optional: [],
  },
  {
    name: "eraseMessages by sender", schema: Schemas.EraseMessagesInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), sender: "person@outside.test" }, optional: [],
  },
  {
    name: "restoreMessages", schema: Schemas.RestoreMessagesInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), messageIds: [crypto.randomUUID()] }, optional: [],
  },
  {
    name: "addFeedSubscription", schema: Schemas.AddFeedSubscriptionInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), url: "https://blog.example.com/feed.xml" }, optional: [],
  },
  {
    name: "feedSubscriptionRef", schema: Schemas.FeedSubscriptionRefInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), subscriptionId: crypto.randomUUID() }, optional: [],
  },
  { name: "listAttendedInboxes", schema: Schemas.ListAttendedInboxesInputV1, value: { schemaVersion: 1 }, optional: [] },
  {
    name: "listAttendedMessages", schema: Schemas.ListAttendedMessagesInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), view: "waiting", limit: 1, cursor: { receivedAt: 0, messageId: "m" } }, optional: ["limit", "cursor"],
  },
  { name: "attendedMessageRef", schema: Schemas.AttendedMessageRefInputV1, value: { schemaVersion: 1, inboxId: crypto.randomUUID(), messageId: "m" }, optional: [] },
  { name: "openAttendedFile", schema: Schemas.OpenAttendedFileInputV1, value: { schemaVersion: 1, inboxId: crypto.randomUUID(), messageId: "m", file: "original" }, optional: [] },
  {
    name: "answerAttendedMessage", schema: Schemas.AnswerAttendedMessageInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), messageId: "m", text: "Bom dia", expectedAnswers: 0 }, optional: [],
  },
  {
    name: "recordPrivacyRequest", schema: Schemas.RecordPrivacyRequestInputV1,
    value: { schemaVersion: 1, inboxId: crypto.randomUUID(), messageId: "m", type: "erasure", result: "fulfilled" }, optional: [],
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

  it("bounds every caller string before the methods clean or audit it", () => {
    const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) => Schemas.decodeStrict(schema);
    const inboxId = crypto.randomUUID();
    const purpose = (length: number) => "x".repeat(length);
    expect(decode(Schemas.CreateInboxInputV1)({ schemaVersion: 1, localPart: "name", purpose: purpose(5_000) })).toBeDefined();
    expect(decode(Schemas.CreateInboxInputV1)({ schemaVersion: 1, localPart: "name", purpose: purpose(5_001) })).toBeUndefined();
    expect(decode(Schemas.UpdateInboxInputV1)({ schemaVersion: 1, inboxId, purpose: purpose(5_001) })).toBeUndefined();
    expect(decode(Schemas.AllowlistEntriesInputV1)({ schemaVersion: 1, inboxId, entries: ["x".repeat(320)] })).toBeDefined();
    expect(decode(Schemas.AllowlistEntriesInputV1)({ schemaVersion: 1, inboxId, entries: ["x".repeat(321)] })).toBeUndefined();
    const cursor = (id: string) => ({ schemaVersion: 1, inboxId, cursor: { receivedAt: 0, id } });
    expect(decode(Schemas.ListQuarantineInputV1)(cursor("m".repeat(128)))).toBeDefined();
    expect(decode(Schemas.ListQuarantineInputV1)(cursor("m".repeat(129)))).toBeUndefined();
    const erase = decode(Schemas.EraseMessagesInputV1);
    const ids = (count: number) => Array.from({ length: count }, () => crypto.randomUUID());
    expect(erase({ schemaVersion: 1, inboxId, messageIds: ids(500) })).toBeDefined();
    expect(erase({ schemaVersion: 1, inboxId, messageIds: ids(501) })).toBeUndefined();
    expect(erase({ schemaVersion: 1, inboxId, messageIds: [] })).toBeUndefined();
    expect(erase({ schemaVersion: 1, inboxId, messageIds: ids(1), sender: "person@outside.test" })).toBeUndefined();
    expect(erase({ schemaVersion: 1, inboxId, sender: `${"x".repeat(315)}@x.pt` })).toBeDefined();
    expect(erase({ schemaVersion: 1, inboxId, sender: `${"x".repeat(316)}@x.pt` })).toBeUndefined();
    expect(erase({ schemaVersion: 1, inboxId, sender: "" })).toBeUndefined();
    expect(erase({ schemaVersion: 1, inboxId, sender: "   " })).toBeUndefined();
    const feed = decode(Schemas.AddFeedSubscriptionInputV1);
    expect(feed({ schemaVersion: 1, inboxId, url: "x".repeat(8_192) })).toBeDefined();
    expect(feed({ schemaVersion: 1, inboxId, url: "x".repeat(8_193) })).toBeUndefined();
    const byDomain = (domain: string) => decode(Schemas.ListInboxesInputV1)({ schemaVersion: 1, domain });
    const longDomain = (length: number) => `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(length - 192)}`;
    expect(longDomain(253)).toHaveLength(253);
    expect(byDomain(longDomain(253))).toBeDefined();
    expect(byDomain(longDomain(254))).toBeUndefined();
    // Upper case is accepted here and lower-cased by the method; the stored primary domain `''` is internal.
    expect(byDomain("Example.COM")).toEqual({ schemaVersion: 1, domain: "Example.COM" });
    for (const invalid of ["", "localhost", "example..com", "-example.com", "example.com.", "user@example.com", " example.com"]) {
      expect(byDomain(invalid), JSON.stringify(invalid)).toBeUndefined();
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
