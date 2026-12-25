import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { PROVISIONING_METHODS } from "../src/contract/provisioning.ts";
import { ProvisioningEntrypoint } from "../src/provisioning.ts";
import { inboxIdOf } from "./mail-test-helpers.ts";
import { contextFor, orgA } from "./provisioning-test-helpers.ts";

/**
 * The provisioning entrypoint is a contract with Banquinha (ADR 0004). Every
 * prototype method is callable over RPC, TypeScript `private` included, so the
 * list is pinned here and helpers are `#private` (spike 0005).
 */
describe("provisioning RPC surface", () => {
  const methods = Object.getOwnPropertyNames(ProvisioningEntrypoint.prototype).filter((name) => name !== "constructor").sort();

  it("exposes only the contract methods", () => {
    expect(methods).toEqual([
      "addAllowlistEntries",
      "addFeedSubscription",
      "answerAttendedMessage",
      "closeAttendedMessage",
      "createInbox",
      "createPrincipal",
      "deleteInbox",
      "deletePrincipal",
      "eraseMessages",
      "findMessages",
      "getAttendedMessage",
      "getInbox",
      "getInboxStatus",
      "getInboxUsage",
      "getSenderPolicy",
      "isAddressAvailable",
      "issueCredential",
      "listAttendedInboxes",
      "listAttendedMessages",
      "listControlAudit",
      "listCredentials",
      "listFeedSubscriptions",
      "listGrants",
      "listInboxActivity",
      "listInboxes",
      "listMailDomains",
      "listPrincipals",
      "listQuarantine",
      "openAttendedFile",
      "pauseInbox",
      "recordPrivacyRequest",
      "removeAllowlistEntries",
      "removeFeedSubscription",
      "removeGrant",
      "restoreMessages",
      "resumeInbox",
      "revokeCredential",
      "rotateCredential",
      "setGrant",
      "setPolicyMode",
      "updateInbox",
    ]);
  });

  it("matches the contract's method table", () => {
    expect(methods).toEqual(Object.keys(PROVISIONING_METHODS).sort());
  });

  it("refuses helpers and removed methods over the binding, so no InboxDO stub leaves the Worker", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("surface-probe"));
    const client = env.PROVISIONING as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const ctx = contextFor("org-a");
    for (const name of ["ownedInbox", "caller", "call", "decideAndRun", "changeAllowlist", "addressVerdict", "control", "ownedPrincipal", "ownedCredential", "finishCreate", "inboxView", "grantRefusal", "attended", "ownHosts", "clientId", "whoAmI", "listMessages", "searchMessages"]) {
      // Settle the RPC promise here: handing it to `expect().rejects` leaves an unhandled rejection.
      const outcome = await client[name]!(ctx, { schemaVersion: 1, inboxId }).then(() => "resolved", (error: unknown) => error);
      expect(outcome, name).toBeInstanceOf(Error);
    }
    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
  });
});
