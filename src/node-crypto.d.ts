/**
 * The part of `node:crypto` (workerd, `nodejs_compat`) this Worker uses: a
 * synchronous SHA-256, for digests that must be computed inside synchronous
 * code (`agent-cursor.ts`). Declared here so the build does not take on all
 * of `@types/node` and its globals.
 */
declare module "node:crypto" {
  interface Hash {
    update(data: string): Hash;
    digest(encoding: "base64url" | "hex"): string;
  }
  export function createHash(algorithm: "sha256"): Hash;
}
