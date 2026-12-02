import type { IngestionLimits } from "./src/env.ts";

export const ingestionLimits = {
  sizeCapBytes: 15 * 1024 * 1024,
  rateLimit: { requests: 60, periodSeconds: 60 },
  storageQuota: { bytes: 1024 ** 3, messages: 50_000 },
  quarantineBudget: { bytes: 100 * 1024 * 1024, messages: 2_000 },
  quarantineExpirySeconds: 30 * 24 * 60 * 60,
} satisfies IngestionLimits;
