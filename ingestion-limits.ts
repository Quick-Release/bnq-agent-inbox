import type { IngestionLimits } from "./src/env.ts";

/**
 * Namespace of the per-inbox Rate Limiting binding. Namespace ids are shared by
 * every Worker in the Cloudflare account, so this one must not be reused for
 * another limiter.
 */
export const INBOX_RATE_LIMIT_NAMESPACE_ID = "4006";

export const ingestionLimits = {
  sizeCapBytes: 15 * 1024 * 1024,
  rateLimit: { requests: 60, periodSeconds: 60 },
  storageQuota: { bytes: 1024 ** 3, messages: 50_000 },
  // 500 until a full-budget release is measured on the platform (#92, #133).
  quarantineBudget: { bytes: 100 * 1024 * 1024, messages: 500 },
  quarantineExpirySeconds: 30 * 24 * 60 * 60,
} satisfies IngestionLimits;
