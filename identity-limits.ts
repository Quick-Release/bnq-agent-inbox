import type { AgentActionLimits, IdentityLimits } from "./src/env.ts";

const DAY_SECONDS = 24 * 60 * 60;

/** Inboxes, agent principals and credentials (ADR 0004, ADR 0006): every number is config. */
export const identityLimits = {
  inboxesPerOrganization: 50,
  inboxCreatesPerDay: 20,
  principalsPerOrganization: 50,
  principalCreatesPerDay: 20,
  liveCredentialsPerPrincipal: 2,
  credentialLifetimeDays: { default: 90, max: 365 },
  rotationOverlapSeconds: { default: DAY_SECONDS, max: 7 * DAY_SECONDS },
  lastUsedWriteIntervalSeconds: 5 * 60,
} satisfies IdentityLimits;

/**
 * Rate Limiting bindings of the agent API (ADR 0006), shared by the Alchemy
 * stack and the test configuration. Namespace ids are account-wide: 4006 is
 * ingestion's (`ingestion-limits.ts`), and none of these may be reused for
 * another limiter.
 */
export const agentRateLimits = {
  /** Reads per principal: list, read, search, attachments. */
  AGENT_READ_LIMIT: { namespaceId: "4007", limit: 600, period: 60 },
  /** State changes, labels, decisions per principal. */
  AGENT_ACT_LIMIT: { namespaceId: "4008", limit: 120, period: 60 },
  /** Failed authentications per client IP (`CF-Connecting-IP`). */
  AUTH_FAIL_LIMIT: { namespaceId: "4009", limit: 20, period: 60 },
} as const satisfies Record<string, { readonly namespaceId: string; readonly limit: number; readonly period: 10 | 60 }>;

/** Agent acts (spec #36): exact daily budget per principal per inbox, and the idempotency window. */
export const agentActionLimits = {
  dailyActsPerPrincipal: 2_000,
  idempotencyRetentionSeconds: DAY_SECONDS,
} satisfies AgentActionLimits;
