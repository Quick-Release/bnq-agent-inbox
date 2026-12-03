/**
 * Agent credential tokens (ADR 0006): `bnqai_<keyId>_<secret><crc>`, all
 * base62. A 12-character public key id (the lookup key, safe for logs and the
 * audit), a 43-character secret (256 bits) and a 6-character CRC32 of
 * everything before it: 68 characters. The prefix and checksum let secret
 * scanners find leaked tokens and let us drop garbage before any lookup.
 * Only `SHA-256(token)` is stored. Moved from spike 0005 (`spikes/identity/auth.ts`).
 */

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE62 = "[0-9A-Za-z]";
export const TOKEN_PREFIX = "bnqai_";
export const KEY_ID_LENGTH = 12;
/** 43 * log2(62) = 256.03 bits. */
const SECRET_LENGTH = 43;
/** 62^6 > 2^32, so any CRC32 fits. */
const CRC_LENGTH = 6;
export const TOKEN_LENGTH = TOKEN_PREFIX.length + KEY_ID_LENGTH + 1 + SECRET_LENGTH + CRC_LENGTH;

const TOKEN_SOURCE = `${TOKEN_PREFIX}${BASE62}{${KEY_ID_LENGTH}}_${BASE62}{${SECRET_LENGTH + CRC_LENGTH}}`;
const TOKEN_SHAPE = new RegExp(`^${TOKEN_SOURCE}$`);
export const KEY_ID_PATTERN = `^${BASE62}{${KEY_ID_LENGTH}}$`;

/**
 * For secret scanning: a token not inside a longer word. No lookbehind (not
 * every scanner supports it): the character before is matched instead, so
 * the token is capture group 1.
 */
export const TOKEN_SCAN_REGEX = new RegExp(`(?:^|[^A-Za-z0-9_])(${TOKEN_SOURCE})(?![A-Za-z0-9_])`, "g");

/** Every well-formed token in a text, checksum checked. */
export const findTokens = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(TOKEN_SCAN_REGEX)].map((match) => match[1]!).filter((token) => parseToken(token) !== undefined);

/** Uniform base62 by rejection sampling: bytes >= 248 (4 * 62) are dropped. */
const randomBase62 = (length: number): string => {
  let out = "";
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < 248 && out.length < length) out += ALPHABET[byte % 62];
    }
  }
  return out;
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (text: string): number => {
  let c = 0xffffffff;
  for (const byte of new TextEncoder().encode(text)) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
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

const checksum = (body: string) => base62Fixed(crc32(body), CRC_LENGTH);

/** A new token and its key id. The token must be shown once and never logged or stored. */
export const newToken = (): { readonly token: string; readonly keyId: string } => {
  const keyId = randomBase62(KEY_ID_LENGTH);
  const body = `${TOKEN_PREFIX}${keyId}_${randomBase62(SECRET_LENGTH)}`;
  return { token: body + checksum(body), keyId };
};

/** Shape and checksum only; cheap, so it runs before any lookup. */
export const parseToken = (token: string): { readonly keyId: string } | undefined => {
  if (token.length !== TOKEN_LENGTH || !TOKEN_SHAPE.test(token)) return undefined;
  if (checksum(token.slice(0, -CRC_LENGTH)) !== token.slice(-CRC_LENGTH)) return undefined;
  return { keyId: token.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + KEY_ID_LENGTH) };
};

/** What the credential table stores: `SHA-256(token)`, no pepper (ADR 0006). */
export const tokenHash = async (token: string): Promise<ArrayBuffer> =>
  crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));

/** Constant-time comparison of a presented token with a stored hash. */
export const tokenMatchesHash = async (token: string, stored: ArrayBuffer): Promise<boolean> => {
  const hash = await tokenHash(token);
  return hash.byteLength === stored.byteLength && crypto.subtle.timingSafeEqual(hash, stored);
};
