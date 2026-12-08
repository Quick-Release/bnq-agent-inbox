/**
 * JSON with object keys sorted at every depth; arrays keep their order
 * (normalise sets before). Equal values give equal text: request
 * fingerprints (`agent-acts.ts`) and cursor filters (`agent-cursor.ts`).
 */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v);
