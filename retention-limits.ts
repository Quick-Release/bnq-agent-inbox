import type { R2 } from "@alchemy.run/cloudflare";
import type { RetentionLimits } from "./src/env.ts";

/**
 * Retention (ADR 0010): every period is config. Working positions until a
 * lawyer or DPO confirms them before go-live.
 */
export const retentionLimits = {
  mailRetentionDays: { default: 90, min: 7, max: 730 },
  messagesPerRun: 200,
  // The R2 backstop: the longest mail retention plus a margin.
  storageBackstopDays: 760,
  servicePeriodsDays: {
    actAudit: 365,
    readCounters: 90,
    policyChangeActingUser: 365,
    controlAudit: 365,
    deadLetters: 14,
    endedPrincipalsAndCredentials: 365,
    orphanedRawMail: 14,
    removedFeedSubscriptions: 1,
  },
  rowsPerRun: 1000,
  orphansPerRun: 20,
  erasureLedgerDays: 60,
  // ADR 0018: an agent's deletion can be restored this long, then is erased.
  pendingDeletionHours: 24,
  // ADR 0005: purged within 2 days; an alert long before that.
  purgeOverdueHours: 6,
} satisfies RetentionLimits;

const DAY_SECONDS = 24 * 60 * 60;

/** The mail bucket's one lifecycle rule (ADR 0010): any object, the backstop's age after upload. */
export const mailBackstopRule = {
  id: "retention-backstop",
  prefix: "",
  deleteObjectsTransition: { condition: { type: "Age", maxAge: retentionLimits.storageBackstopDays * DAY_SECONDS } },
} as const satisfies R2.BucketLifecycleRule;

/**
 * The proof bucket's rules (ADR 0019): no document can be changed or deleted,
 * by anyone, for `days`; then the lifecycle rule deletes it.
 */
export const privacyProofRules = (days: number) => ({
  locks: [{ id: "privacy-proof-lock", enabled: true, prefix: "", condition: { type: "Age", maxAgeSeconds: days * DAY_SECONDS } }],
  lifecycleRules: [{
    id: "privacy-proof-expiry",
    prefix: "",
    deleteObjectsTransition: { condition: { type: "Age", maxAge: days * DAY_SECONDS } },
  }],
}) satisfies { readonly locks: R2.BucketLockRule[]; readonly lifecycleRules: R2.BucketLifecycleRule[] };
