import type { IdentityLimits } from "./src/env.ts";

const DAY_SECONDS = 24 * 60 * 60;

/** Agent principals and credentials (ADR 0004, ADR 0006): all four numbers are config. */
export const identityLimits = {
  principalsPerOrganization: 50,
  liveCredentialsPerPrincipal: 2,
  credentialLifetimeDays: { default: 90, max: 365 },
  rotationOverlapSeconds: { default: DAY_SECONDS, max: 7 * DAY_SECONDS },
} satisfies IdentityLimits;
