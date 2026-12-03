// Question 1: what ProvisioningEntrypoint exposes over a service binding.
import { env } from "cloudflare:test";
import { expect, it } from "vitest";

const call = async (fn: () => Promise<unknown>) => {
  try { return { ok: true, value: await fn() }; } catch (e) { return { ok: false, error: String(e) }; }
};

it("probes the entrypoint surface", async () => {
  const a = env.CLIENT_A as any;
  const created = await a.createInbox({ localPart: "rpc-probe" });
  const inboxId = created.inboxId;
  const results: Record<string, unknown> = {};
  results.clientId = await call(() => a.clientId());
  results.whoAmI = await call(() => a.whoAmI());
  const owned = await call(() => a.ownedInbox(inboxId));
  results.ownedInbox = owned.ok ? { keys: Object.keys((owned as any).value ?? {}) } : owned;
  if (owned.ok && (owned as any).value) {
    const stub = (owned as any).value.stub;
    results.stubWhereAmI = await call(() => stub.whereAmI());
    results.stubPolicyBypass = await call(() =>
      stub.changeAllowlist("add", ["evil.example"], { clientId: "client-a", userId: "" }, env.INGESTION_LIMITS.storageQuota));
    results.policyAfter = await call(() => stub.getSenderPolicy());
  }
  results.otherClientOwned = await call(() => (env.CLIENT_B as any).ownedInbox(inboxId));
  results.changeAllowlistDirect = await call(() => a.changeAllowlist(inboxId, "add", ["x.example"], "u1"));
  console.log("RPC-EXPOSURE", JSON.stringify(results, null, 1));
  expect(true).toBe(true);
});
