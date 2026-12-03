import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ProvisioningEntrypoint } from "../src/provisioning.ts";
import { inboxIdOf } from "./mail-test-helpers.ts";

/**
 * The provisioning entrypoint is a contract with Banquinha (ADR 0004). Every
 * prototype method is callable over RPC, TypeScript `private` included, so the
 * list is pinned here and helpers are `#private` (spike 0005).
 */
describe("provisioning RPC surface", () => {
  it("exposes only the contract methods", () => {
    const methods = Object.getOwnPropertyNames(ProvisioningEntrypoint.prototype).filter((name) => name !== "constructor").sort();
    expect(methods).toEqual([
      "addAllowlistEntries",
      "createInbox",
      "getSenderPolicy",
      "listMessages",
      "listQuarantine",
      "removeAllowlistEntries",
      "searchMessages",
      "setPolicyMode",
    ]);
  });

  it("refuses helpers over the binding, so no InboxDO stub leaves the Worker", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "surface-probe" }));
    const client = env.CLIENT_A as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const name of ["ownedInbox", "clientId", "changeAllowlist", "whoAmI"]) {
      await expect(client[name]!(inboxId)).rejects.toThrow();
    }
    expect(await env.CLIENT_A.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
  });
});
