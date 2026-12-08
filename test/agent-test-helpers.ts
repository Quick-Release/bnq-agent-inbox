/** Shared setup for the agent front-door suites (HTTP and MCP). */
import type { ProvisioningResult } from "../src/contract/provisioning.ts";
import { inboxIdOf } from "./mail-test-helpers.ts";
import { organization, type TestOrganization } from "./provisioning-test-helpers.ts";

/** The agent hostname in `wrangler.test.jsonc` (`AGENT_HOSTNAME`). */
export const HOST = "agents.example.test";

export const CHALLENGE = 'Bearer realm="bnq-agent-inbox", error="invalid_token"';

export const ok = <R extends ProvisioningResult<object>>(result: R): Extract<R, { readonly ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result as Extract<R, { readonly ok: true }>;
};

/** A client IP per call, so the failed-authentication limit of one test never touches another. */
export const freshIp = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}-${crypto.randomUUID()}`;

export const freshOrganization = () => organization(`org-${crypto.randomUUID()}`);

export const newInbox = async (org: TestOrganization) => {
  const localPart = `agent-${crypto.randomUUID().slice(0, 8)}`;
  return { id: inboxIdOf(await org.createInbox(localPart)), address: `${localPart}@example.test` };
};

/** A principal with one credential. */
export const agent = async (org: TestOrganization) => {
  const principalId = ok(await org.createPrincipal("agent")).principal.principalId;
  const issued = ok(await org.issueCredential(principalId));
  return { principalId, token: issued.token, keyId: issued.credential.keyId };
};
