// Spike 0005: the token format and one `authenticate()` for both front doors.
// Format: bnqai_<keyId 12>_<secret 43><crc 6>, all base62 (research note §2).

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const PREFIX = "bnqai_";
const KEY_ID_LEN = 12;
const SECRET_LEN = 43; // 43 * log2(62) = 256.03 bits
const CRC_LEN = 6; // 62^6 > 2^32
export const TOKEN_LEN = PREFIX.length + KEY_ID_LEN + 1 + SECRET_LEN + CRC_LEN;
/** For secret scanning: bounded on both sides so it never matches inside a longer word. */
export const TOKEN_REGEX = /(?<![A-Za-z0-9_])bnqai_[0-9A-Za-z]{12}_[0-9A-Za-z]{49}(?![A-Za-z0-9_])/g;

/** Uniform base62 by rejection sampling: bytes >= 248 (4 * 62) are dropped. */
export const randomBase62 = (length: number): string => {
  let out = "";
  while (out.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
    for (const b of bytes) {
      if (b < 248 && out.length < length) out += ALPHABET[b % 62];
    }
  }
  return out;
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export const crc32 = (text: string): number => {
  let c = 0xffffffff;
  for (const b of new TextEncoder().encode(text)) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const base62Fixed = (n: number, width: number): string => {
  let out = "";
  for (let i = 0; i < width; i++) {
    out = ALPHABET[n % 62] + out;
    n = Math.floor(n / 62);
  }
  return out;
};

export const newToken = (): { readonly token: string; readonly keyId: string } => {
  const keyId = randomBase62(KEY_ID_LEN);
  const body = `${PREFIX}${keyId}_${randomBase62(SECRET_LEN)}`;
  return { token: body + base62Fixed(crc32(body), CRC_LEN), keyId };
};

/** Shape and checksum only; cheap, so it runs before any lookup. */
export const parseToken = (token: string): { readonly keyId: string } | undefined => {
  if (token.length !== TOKEN_LEN || !token.startsWith(PREFIX)) return undefined;
  if (!/^bnqai_[0-9A-Za-z]{12}_[0-9A-Za-z]{49}$/.test(token)) return undefined;
  const body = token.slice(0, -CRC_LEN);
  if (base62Fixed(crc32(body), CRC_LEN) !== token.slice(-CRC_LEN)) return undefined;
  return { keyId: token.slice(PREFIX.length, PREFIX.length + KEY_ID_LEN) };
};

export const sha256 = async (text: string): Promise<ArrayBuffer> =>
  crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

export interface CredentialRow {
  readonly keyId: string;
  readonly hash: ArrayBuffer;
  readonly principalId: string;
  readonly expiresAt: number;
  readonly revokedAt?: number;
}

export interface Grant {
  readonly inboxId: string;
  readonly scope: "read" | "act";
}

export interface Principal {
  readonly principalId: string;
  readonly keyId: string;
  readonly expiresAt: number;
  readonly grants: ReadonlyArray<Grant>;
}

export interface CredentialStore {
  credential(keyId: string): Promise<CredentialRow | undefined>;
  grants(principalId: string): Promise<ReadonlyArray<Grant>>;
}

export type AuthFailure = "missing" | "malformed" | "unknown" | "expired" | "revoked";

/** The one function both front doors call. Never reveals which check failed to the client. */
export const authenticate = async (
  token: string,
  store: CredentialStore,
  now = Date.now(),
): Promise<{ readonly ok: true; readonly principal: Principal } | { readonly ok: false; readonly reason: AuthFailure }> => {
  if (token.length === 0) return { ok: false, reason: "missing" };
  const parsed = parseToken(token);
  if (!parsed) return { ok: false, reason: "malformed" };
  const row = await store.credential(parsed.keyId);
  if (!row) return { ok: false, reason: "unknown" };
  const hash = await sha256(token);
  if (hash.byteLength !== row.hash.byteLength || !crypto.subtle.timingSafeEqual(hash, row.hash)) {
    return { ok: false, reason: "unknown" };
  }
  if (row.revokedAt !== undefined && row.revokedAt <= now) return { ok: false, reason: "revoked" };
  if (row.expiresAt <= now) return { ok: false, reason: "expired" };
  return {
    ok: true,
    principal: { principalId: row.principalId, keyId: row.keyId, expiresAt: row.expiresAt, grants: await store.grants(row.principalId) },
  };
};

export const hasGrant = (p: Principal, inboxId: string, scope: Grant["scope"]) =>
  p.grants.some((g) => g.inboxId === inboxId && g.scope === scope);

/** In-memory store for local tests. */
export const memoryStore = (rows: CredentialRow[], grants: Record<string, Grant[]>): CredentialStore => ({
  credential: async (keyId) => rows.find((r) => r.keyId === keyId),
  grants: async (principalId) => grants[principalId] ?? [],
});
