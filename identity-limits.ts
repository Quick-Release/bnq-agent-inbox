import type { IdentityLimits } from "./src/env.ts";

const DAY_SECONDS = 24 * 60 * 60;

/** Inboxes, agent principals and credentials (ADR 0004, ADR 0006): every number is config. */
export const identityLimits = {
  inboxesPerOrganization: 50,
  inboxCreatesPerDay: 20,
  principalsPerOrganization: 50,
  liveCredentialsPerPrincipal: 2,
  credentialLifetimeDays: { default: 90, max: 365 },
  rotationOverlapSeconds: { default: DAY_SECONDS, max: 7 * DAY_SECONDS },
} satisfies IdentityLimits;
