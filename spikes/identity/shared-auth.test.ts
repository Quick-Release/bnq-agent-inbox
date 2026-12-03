// Questions 2–4: token format, and one authenticate() behind HttpApi and MCP.
import { describe, expect, it } from "vitest";
import { authenticate, crc32, memoryStore, newToken, parseToken, sha256, TOKEN_LEN, TOKEN_REGEX, type CredentialRow } from "./auth.ts";
import { makeHttpHandler } from "./http-api.ts";
import { makeMcpFetch } from "./mcp.ts";

const DAY = 86_400_000;

const fixture = async () => {
  const a = newToken();
  const b = newToken();
  const expired = newToken();
  const revoked = newToken();
  const rows: CredentialRow[] = [
    { keyId: a.keyId, hash: await sha256(a.token), principalId: "principal-a", expiresAt: Date.now() + DAY },
    { keyId: b.keyId, hash: await sha256(b.token), principalId: "principal-b", expiresAt: Date.now() + DAY },
    { keyId: expired.keyId, hash: await sha256(expired.token), principalId: "principal-a", expiresAt: Date.now() - 1 },
    { keyId: revoked.keyId, hash: await sha256(revoked.token), principalId: "principal-a", expiresAt: Date.now() + DAY, revokedAt: Date.now() - 1 },
  ];
  const store = memoryStore(rows, {
    "principal-a": [{ inboxId: "inbox-a", scope: "read" }],
    "principal-b": [{ inboxId: "inbox-b", scope: "read" }],
  });
  return { a, b, expired, revoked, store };
};

describe("token format (question 4)", () => {
  it("generates 68-character tokens that parse and round-trip the checksum", () => {
    for (let i = 0; i < 2000; i++) {
      const { token, keyId } = newToken();
      expect(token.length).toBe(TOKEN_LEN);
      expect(TOKEN_LEN).toBe(68);
      expect(parseToken(token)).toEqual({ keyId });
    }
  });

  it("rejects one-character changes by checksum", () => {
    const { token } = newToken();
    let rejected = 0;
    for (let i = 6; i < token.length; i++) {
      if (token[i] === "_") continue;
      const swapped = token.slice(0, i) + (token[i] === "a" ? "b" : "a") + token.slice(i + 1);
      if (!parseToken(swapped)) rejected++;
    }
    expect(rejected).toBe(token.length - 7);
  });

  it("base62 rejection sampling is close to uniform", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) for (const c of newToken().token.slice(19, 62)) counts.set(c, (counts.get(c) ?? 0) + 1);
    expect(counts.size).toBe(62);
    const expected = (2000 * 43) / 62;
    for (const n of counts.values()) expect(Math.abs(n - expected) / expected).toBeLessThan(0.15);
  });

  it("the scanning regex finds tokens in JSON, URLs and logs, and nothing inside longer words", () => {
    const { token } = newToken();
    const texts = [
      JSON.stringify({ authorization: `Bearer ${token}` }),
      `https://example.test/x?token=${token}&y=1`,
      `2026-12-03T10:00:00Z auth header="${token}" ok`,
      `'${token}'`,
    ];
    for (const t of texts) expect([...t.matchAll(TOKEN_REGEX)].map((m) => m[0])).toEqual([token]);
    expect([...`x${token}`.matchAll(TOKEN_REGEX)]).toEqual([]);
    expect([...`${token}0`.matchAll(TOKEN_REGEX)]).toEqual([]);
    expect([...`${token}_`.matchAll(TOKEN_REGEX)]).toEqual([]);
  });

  it("CRC32 matches the standard check value", () => {
    expect(crc32("123456789")).toBe(0xcbf43926);
  });
});

describe("authenticate", () => {
  it("names each failure internally", async () => {
    const f = await fixture();
    const reason = async (t: string) => {
      const r = await authenticate(t, f.store);
      return r.ok ? r.principal.principalId : r.reason;
    };
    expect(await reason("")).toBe("missing");
    expect(await reason("bnqai_nope")).toBe("malformed");
    expect(await reason(newToken().token)).toBe("unknown");
    // Right key id, wrong secret (checksum recomputed): hash comparison fails.
    const forged = (() => {
      const body = f.a.token.slice(0, 19) + "A".repeat(43);
      const crc = crc32(body);
      let s = "";
      let n = crc;
      for (let i = 0; i < 6; i++) { s = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"[n % 62] + s; n = Math.floor(n / 62); }
      return body + s;
    })();
    expect(await reason(forged)).toBe("unknown");
    expect(await reason(f.expired.token)).toBe("expired");
    expect(await reason(f.revoked.token)).toBe("revoked");
    expect(await reason(f.a.token)).toBe("principal-a");
  });
});

describe("Effect HttpApi with bearer security (question 2)", () => {
  it("maps outcomes to 401, 404 and 200", async () => {
    const f = await fixture();
    const { handler, dispose } = makeHttpHandler(f.store);
    const get = async (path: string, auth?: string) => {
      const res = await handler(new Request(`https://api.example.test${path}`, { headers: auth ? { authorization: auth } : {} }));
      return { status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() };
    };
    const results = {
      noHeader: await get("/inboxes/inbox-a"),
      wrongScheme: await get("/inboxes/inbox-a", `Basic ${btoa("a:b")}`),
      expired: await get("/inboxes/inbox-a", `Bearer ${f.expired.token}`),
      ok: await get("/inboxes/inbox-a", `Bearer ${f.a.token}`),
      otherInbox: await get("/inboxes/inbox-b", `Bearer ${f.a.token}`),
      missingInbox: await get("/inboxes/nope", `Bearer ${f.a.token}`),
      lowercaseScheme: await get("/inboxes/inbox-a", `bearer ${f.a.token}`),
    };
    console.log("HTTPAPI", JSON.stringify(results, null, 1));
    expect(results.noHeader.status).toBe(401);
    expect(results.expired.status).toBe(401);
    expect(results.ok.status).toBe(200);
    expect(results.otherInbox.status).toBe(404);
    expect(results.otherInbox.body).toBe(results.missingInbox.body);
    await dispose();
  });
});

describe("createMcpHandler behind requireBearerAuth (question 3)", () => {
  const rpc = (body: unknown, auth?: string) =>
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        host: "localhost",
        ...(auth ? { authorization: auth } : {}),
      },
      body: JSON.stringify(body),
    });
  const call = (inboxId: string, auth?: string) =>
    rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_inbox", arguments: { inboxId } } }, auth);
  const show = async (res: Response) => ({ status: res.status, wwwAuthenticate: res.headers.get("www-authenticate"), body: (await res.text()).slice(0, 400) });

  it("uses the same principal, and refuses bad tokens with a challenge", async () => {
    const f = await fixture();
    const mcp = makeMcpFetch(f.store);
    const results = {
      noHeader: await show(await mcp(call("inbox-a"))),
      expired: await show(await mcp(call("inbox-a", `Bearer ${f.expired.token}`))),
      ok: await show(await mcp(call("inbox-a", `Bearer ${f.a.token}`))),
      otherInbox: await show(await mcp(call("inbox-b", `Bearer ${f.a.token}`))),
      principalB: await show(await mcp(call("inbox-b", `Bearer ${f.b.token}`))),
    };
    console.log("MCP", JSON.stringify(results, null, 1));
    expect(results.noHeader.status).toBe(401);
    expect(results.expired.status).toBe(401);
    expect(results.ok.body).toContain("principal-a");
    expect(results.otherInbox.body).toContain("inbox not found");
    expect(results.principalB.body).toContain("principal-b");
  });
});
