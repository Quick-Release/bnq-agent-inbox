/**
 * The credential token format (ADR 0006): generation, checksum parsing and the
 * scanning regex secret scanners and our own checks use.
 */
import { describe, expect, it } from "vitest";
import { findTokens, newToken, parseToken, TOKEN_LENGTH, TOKEN_SCAN_REGEX, tokenHash, tokenMatchesHash } from "../src/token.ts";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

describe("credential tokens", () => {
  it("have the documented shape and parse back to their key id", () => {
    for (let i = 0; i < 50; i++) {
      const { token, keyId } = newToken();
      expect(token).toHaveLength(68);
      expect(TOKEN_LENGTH).toBe(68);
      expect(token).toMatch(/^bnqai_[0-9A-Za-z]{12}_[0-9A-Za-z]{49}$/);
      expect(token.slice(6, 18)).toBe(keyId);
      expect(parseToken(token)).toEqual({ keyId });
    }
  });

  it("are distinct", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newToken().token));
    expect(tokens.size).toBe(200);
  });

  it("reject every one-character change", () => {
    const { token } = newToken();
    for (let i = 0; i < token.length; i++) {
      for (const replacement of [ALPHABET[(ALPHABET.indexOf(token[i]!) + 1) % 62]!, "_", "-", "é"]) {
        if (replacement === token[i]) continue;
        const changed = token.slice(0, i) + replacement + token.slice(i + 1);
        expect(parseToken(changed), `position ${i} -> ${replacement}`).toBeUndefined();
      }
    }
  });

  it("reject the wrong length, prefix or separator", () => {
    const { token } = newToken();
    for (const bad of ["", token.slice(1), `${token}a`, `x${token.slice(1)}`, token.replace("bnqai_", "BNQAI_"), `${token.slice(0, 18)}-${token.slice(19)}`]) {
      expect(parseToken(bad), bad).toBeUndefined();
    }
  });

  it("are stored as a SHA-256 hash and matched against it", async () => {
    const { token } = newToken();
    const hash = await tokenHash(token);
    expect(hash.byteLength).toBe(32);
    expect(await tokenMatchesHash(token, hash)).toBe(true);
    expect(await tokenMatchesHash(newToken().token, hash)).toBe(false);
    expect(await tokenMatchesHash(token, new ArrayBuffer(16))).toBe(false);
  });
});

describe("token scanning regex", () => {
  const { token } = newToken();
  const other = newToken().token;

  it("finds tokens in JSON, URLs, log lines, headers and quotes", () => {
    const texts = [
      JSON.stringify({ token }),
      `{"a":"${token}","b":"${other}"}`,
      `https://example.test/hook?token=${token}&x=1`,
      `https://example.test/${token}/path`,
      `2026-12-03T10:00:00Z INFO auth token=${token} ok`,
      `Authorization: Bearer ${token}`,
      `'${token}'`,
      `\`${token}\``,
      token,
      `${token}\n${other}`,
      `${token} ${other}`,
    ];
    for (const text of texts) {
      const expected = [token, other].filter((t) => text.includes(t));
      expect(findTokens(text), text).toEqual(expected);
    }
  });

  it("does not match inside longer words", () => {
    for (const text of [`x${token}`, `${token}x`, `_${token}`, `${token}_`, `9${token}`, `${token}0`]) {
      expect([...text.matchAll(TOKEN_SCAN_REGEX)], text).toEqual([]);
    }
  });

  it("is built without lookbehind", () => {
    expect(TOKEN_SCAN_REGEX.source).not.toMatch(/\(\?<[=!]/);
  });

  it("finds a token-shaped string but drops it when the checksum is wrong", () => {
    const broken = token.slice(0, -1) + (token.endsWith("a") ? "b" : "a");
    expect([...broken.matchAll(TOKEN_SCAN_REGEX)]).toHaveLength(1);
    expect(findTokens(`token=${broken}`)).toEqual([]);
  });
});
