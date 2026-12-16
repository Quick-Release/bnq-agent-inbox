import { env } from "cloudflare:test";
import type { CredentialCursorV1, GrantCursorV1, GrantScopeV1, InboxCursorV1, PrincipalCursorV1, PolicyModeV1, ProvisioningContextV1, QuarantineCursorV1 } from "../src/contract/provisioning.ts";
import { inboxStub } from "../src/inbox-do.ts";
import { buildMatch, searchQueryProblem, searchTerms } from "../src/search-query.ts";

/** A valid context for one organization, as Banquinha's dashboard builds it; a fresh `requestId` per call. */
export const contextFor = (organizationId: string, overrides: Partial<ProvisioningContextV1> = {}): ProvisioningContextV1 => ({
  schemaVersion: 1,
  organizationId,
  actorUserId: "user-a",
  actorRole: "admin",
  impersonating: false,
  requestId: crypto.randomUUID(),
  ...overrides,
});

type Binding = typeof env.PROVISIONING;

/** The purpose tests give an inbox when the purpose is not what they test. */
export const TEST_PURPOSE = "Receives test mail";

/**
 * Calls the provisioning entrypoint over the real service binding as one
 * organization and acting user. Only shortens the tests' calls.
 */
export const organization = (organizationId: string, overrides: Partial<ProvisioningContextV1> = {}, binding: Binding = env.PROVISIONING) => {
  const ctx = () => contextFor(organizationId, overrides);
  return {
    organizationId,
    as: (more: Partial<ProvisioningContextV1>) => organization(organizationId, { ...overrides, ...more }, binding),
    createInbox: (
      localPart: string,
      more: { readonly purpose?: string; readonly policyMode?: PolicyModeV1; readonly retentionDays?: number } = {},
      requestId?: string,
    ) => binding.createInbox(requestId === undefined ? ctx() : { ...ctx(), requestId }, { schemaVersion: 1, localPart, purpose: TEST_PURPOSE, ...more }),
    getInbox: (inboxId: string) => binding.getInbox(ctx(), { schemaVersion: 1, inboxId }),
    listInboxes: (more: { readonly limit?: number; readonly cursor?: InboxCursorV1; readonly includeDeleted?: boolean; readonly domain?: string } = {}) =>
      binding.listInboxes(ctx(), { schemaVersion: 1, ...more }),
    listMailDomains: () => binding.listMailDomains(ctx(), { schemaVersion: 1 }),
    updateInbox: (inboxId: string, purpose: string, more: { readonly retentionDays?: number } = {}) =>
      binding.updateInbox(ctx(), { schemaVersion: 1, inboxId, purpose, ...more }),
    isAddressAvailable: (localPart: string) => binding.isAddressAvailable(ctx(), { schemaVersion: 1, localPart }),
    getSenderPolicy: (inboxId: string) => binding.getSenderPolicy(ctx(), { schemaVersion: 1, inboxId }),
    setPolicyMode: (inboxId: string, mode: PolicyModeV1) => binding.setPolicyMode(ctx(), { schemaVersion: 1, inboxId, mode }),
    addAllowlistEntries: (inboxId: string, entries: ReadonlyArray<string>) =>
      binding.addAllowlistEntries(ctx(), { schemaVersion: 1, inboxId, entries }),
    removeAllowlistEntries: (inboxId: string, entries: ReadonlyArray<string>) =>
      binding.removeAllowlistEntries(ctx(), { schemaVersion: 1, inboxId, entries }),
    listQuarantine: (inboxId: string, page: { readonly limit?: number; readonly cursor?: QuarantineCursorV1 } = {}) =>
      binding.listQuarantine(ctx(), { schemaVersion: 1, inboxId, ...page }),
    pauseInbox: (inboxId: string) => binding.pauseInbox(ctx(), { schemaVersion: 1, inboxId }),
    resumeInbox: (inboxId: string) => binding.resumeInbox(ctx(), { schemaVersion: 1, inboxId }),
    deleteInbox: (inboxId: string) => binding.deleteInbox(ctx(), { schemaVersion: 1, inboxId }),
    getInboxStatus: (inboxId: string) => binding.getInboxStatus(ctx(), { schemaVersion: 1, inboxId }),
    createPrincipal: (name: string, more: { readonly description?: string } = {}, requestId?: string) =>
      binding.createPrincipal(requestId === undefined ? ctx() : { ...ctx(), requestId }, { schemaVersion: 1, name, ...more }),
    listPrincipals: (more: { readonly limit?: number; readonly cursor?: PrincipalCursorV1; readonly includeDeleted?: boolean } = {}) =>
      binding.listPrincipals(ctx(), { schemaVersion: 1, ...more }),
    deletePrincipal: (principalId: string) => binding.deletePrincipal(ctx(), { schemaVersion: 1, principalId }),
    issueCredential: (principalId: string, more: { readonly label?: string; readonly ttlDays?: number } = {}) =>
      binding.issueCredential(ctx(), { schemaVersion: 1, principalId, ...more }),
    rotateCredential: (keyId: string, more: { readonly overlapSeconds?: number } = {}) =>
      binding.rotateCredential(ctx(), { schemaVersion: 1, keyId, ...more }),
    revokeCredential: (keyId: string) => binding.revokeCredential(ctx(), { schemaVersion: 1, keyId }),
    listCredentials: (principalId: string, page: { readonly limit?: number; readonly cursor?: CredentialCursorV1 } = {}) =>
      binding.listCredentials(ctx(), { schemaVersion: 1, principalId, ...page }),
    setGrant: (principalId: string, inboxId: string, scopes: ReadonlyArray<GrantScopeV1>) =>
      binding.setGrant(ctx(), { schemaVersion: 1, principalId, inboxId, scopes }),
    removeGrant: (principalId: string, inboxId: string) => binding.removeGrant(ctx(), { schemaVersion: 1, principalId, inboxId }),
    listGrants: (
      by: { readonly principalId: string } | { readonly inboxId: string },
      page: { readonly limit?: number; readonly cursor?: GrantCursorV1 } = {},
    ) => binding.listGrants(ctx(), { schemaVersion: 1, ...by, ...page }),
    addFeedSubscription: (inboxId: string, url: string, requestId?: string) =>
      binding.addFeedSubscription(requestId === undefined ? ctx() : { ...ctx(), requestId }, { schemaVersion: 1, inboxId, url }),
    listFeedSubscriptions: (inboxId: string) => binding.listFeedSubscriptions(ctx(), { schemaVersion: 1, inboxId }),
    removeFeedSubscription: (inboxId: string, subscriptionId: string) =>
      binding.removeFeedSubscription(ctx(), { schemaVersion: 1, inboxId, subscriptionId }),
  };
};

export type TestOrganization = ReturnType<typeof organization>;

export const orgA = organization("org-a");
export const orgB = organization("org-b");

export const notFound = { ok: false, error: { code: "not_found", message: "inbox not found" } };
export const invalidInput = { ok: false, error: { code: "invalid_input", message: "invalid input" } };
export const forbidden = (message = "role cannot make changes") => ({ ok: false, error: { code: "forbidden", message } });

/**
 * Delivered mail as the inbox DO holds it. Banquinha no longer sees delivered
 * mail (ADR 0007), so ingestion tests read the Durable Object directly.
 */
export const listDelivered = async (inboxId: string) => ({ ok: true as const, messages: await inboxStub(env, inboxId).list() });

/** Delivered mail matching all of `query`'s words, best match first, through the agent search's query builder. */
export const searchDelivered = async (inboxId: string, query: string) => {
  if (searchQueryProblem(query) !== undefined) return { ok: false as const, error: "invalid query" };
  const page = await inboxStub(env, inboxId).searchMessages(
    { match: buildMatch(searchTerms(query), []), sort: "relevance", limit: 50 },
    { principalId: "ingestion-test", operation: "search_messages" },
  );
  // A first page names no stored ranking, so it is never null.
  return { ok: true as const, hits: page!.messages.map(({ id, subject }) => ({ id, subject })) };
};
