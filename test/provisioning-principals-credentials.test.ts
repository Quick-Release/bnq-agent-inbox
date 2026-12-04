/**
 * Agent principals and credentials (ADR 0006, ADR 0004), through the
 * provisioning RPC over the real service binding: limits, lifetimes,
 * rotation, revocation, ownership, and that no token hash ever leaves D1.
 */
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CredentialV1, ProvisioningResult } from "../src/contract/provisioning.ts";
import { findTokens, parseToken } from "../src/token.ts";
import { forbidden, invalidInput, organization, orgA, orgB, type TestOrganization } from "./provisioning-test-helpers.ts";

const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;

const failure = (code: string, message: string) => ({ ok: false, error: { code, message } });
const principalNotFound = failure("not_found", "principal not found");
const credentialNotFound = failure("not_found", "credential not found");

const ok = <R extends ProvisioningResult<object>>(result: R): Extract<R, { readonly ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result as Extract<R, { readonly ok: true }>;
};

/** A fresh organization per test where counts matter. */
const freshOrganization = () => organization(`org-${crypto.randomUUID()}`);

const newPrincipal = async (org: TestOrganization, name = "agent") => ok(await org.createPrincipal(name)).principal.principalId;

const issued = async (org: TestOrganization, principalId: string, more: Parameters<TestOrganization["issueCredential"]>[1] = {}) =>
  ok(await org.issueCredential(principalId, more));

const auditRows = async (organizationId: string) =>
  (await env.CONTROL.prepare(
    "SELECT method, target_type, target_id, outcome, details FROM control_audit WHERE organization_id = ? ORDER BY id",
  ).bind(organizationId).all<{ method: string; target_type: string | null; target_id: string | null; outcome: string; details: string | null }>()).results;

afterEach(() => {
  vi.useRealTimers();
});

describe("agent principals", () => {
  it("creates, lists and is idempotent per requestId", async () => {
    const org = freshOrganization();
    const before = Date.now();
    const requestId = crypto.randomUUID();
    const first = ok(await org.createPrincipal("Invoice agent", { description: "Reads supplier invoices" }, requestId));
    expect(first.principal).toEqual({
      principalId: expect.any(String),
      name: "Invoice agent",
      description: "Reads supplier invoices",
      createdAt: expect.any(Number),
      deletedAt: null,
    });
    expect(first.principal.createdAt).toBeGreaterThanOrEqual(before);

    // A retry with the same requestId (a lost reply) gets the same principal.
    expect(await org.createPrincipal("Invoice agent", { description: "Reads supplier invoices" }, requestId)).toEqual(first);
    const second = ok(await org.createPrincipal("Second agent"));
    expect(second.principal.description).toBeNull();

    expect(await org.listPrincipals()).toEqual({ ok: true, principals: [first.principal, second.principal], nextCursor: null });
    // The same requestId in another organization is another call.
    const other = freshOrganization();
    expect(ok(await other.createPrincipal("Invoice agent", {}, requestId)).principal.principalId).not.toBe(first.principal.principalId);

    const rows = await auditRows(org.organizationId);
    expect(rows.filter((row) => row.method === "createPrincipal")).toEqual([
      { method: "createPrincipal", target_type: "principal", target_id: first.principal.principalId, outcome: "ok", details: JSON.stringify({ name: "Invoice agent", descriptionLength: 23 }) },
      { method: "createPrincipal", target_type: "principal", target_id: first.principal.principalId, outcome: "ok", details: JSON.stringify({ name: "Invoice agent", descriptionLength: 23, retry: true }) },
      { method: "createPrincipal", target_type: "principal", target_id: second.principal.principalId, outcome: "ok", details: JSON.stringify({ name: "Second agent", descriptionLength: 0 }) },
    ]);
  });

  it("refuses bad names and descriptions", async () => {
    for (const input of [
      { schemaVersion: 1, name: "" },
      { schemaVersion: 1, name: "x".repeat(101) },
      { schemaVersion: 1, name: "line\nbreak" },
      { schemaVersion: 1, name: "ok", description: "x".repeat(501) },
      { schemaVersion: 1, name: "ok", extra: true },
    ]) {
      expect(await env.PROVISIONING.createPrincipal(contextOf(orgA), input as never), JSON.stringify(input)).toEqual(invalidInput);
    }
  });

  it("allows 50 live principals per organization; deleting one frees a place", async () => {
    const org = freshOrganization();
    // Fifty principals made over earlier days, so only the live-principal limit applies.
    const ids = await seedPrincipals(org, 50, Date.now() - 30 * DAY_MS);
    expect(await org.createPrincipal("one too many")).toEqual(failure("limit_reached", "organization has the maximum number of principals"));
    expect(await org.deletePrincipal(ids[0]!)).toEqual({ ok: true });
    expect((await org.createPrincipal("replacement")).ok).toBe(true);
    expect(await org.createPrincipal("one too many again")).toMatchObject({ ok: false, error: { code: "limit_reached" } });
  });

  it("delete marks the principal deleted and revokes its credentials in one go", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const a = await issued(org, principalId);
    const b = await issued(org, principalId);
    const before = Date.now();
    expect(await org.deletePrincipal(principalId)).toEqual({ ok: true });

    expect(await org.listPrincipals()).toEqual({ ok: true, principals: [], nextCursor: null });
    const [deleted] = ok(await org.listPrincipals({ includeDeleted: true })).principals;
    expect(deleted!.principalId).toBe(principalId);
    expect(deleted!.deletedAt).toBeGreaterThanOrEqual(before);

    const { credentials } = ok(await org.listCredentials(principalId));
    expect(credentials.map((c) => c.keyId).sort()).toEqual([a.credential.keyId, b.credential.keyId].sort());
    for (const credential of credentials) expect(credential.revokedAt).toBe(deleted!.deletedAt);

    expect(await org.deletePrincipal(principalId)).toEqual(failure("invalid_state", "principal is deleted"));
    expect(await org.issueCredential(principalId)).toEqual(failure("invalid_state", "principal is deleted"));
    expect(await org.rotateCredential(a.credential.keyId)).toEqual(failure("invalid_state", "credential is not live"));

    const rows = (await auditRows(org.organizationId)).filter((row) => row.method === "deletePrincipal");
    expect(rows).toEqual([
      { method: "deletePrincipal", target_type: "principal", target_id: principalId, outcome: "ok", details: JSON.stringify({ name: "agent", credentialsRevoked: 2, grantsRemoved: 0 }) },
      { method: "deletePrincipal", target_type: "principal", target_id: principalId, outcome: "invalid_state", details: null },
    ]);
  });
});

describe("credentials", () => {
  it("issues a token once, with a 90-day default lifetime, and lists credentials without it", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const before = Date.now();
    const { token, credential } = await issued(org, principalId, { label: "production" });
    expect(parseToken(token)).toEqual({ keyId: credential.keyId });
    expect(credential).toEqual({
      keyId: credential.keyId,
      principalId,
      label: "production",
      createdAt: expect.any(Number),
      expiresAt: credential.createdAt + 90 * DAY_MS,
      revokedAt: null,
      lastUsedAt: null,
    });
    expect(credential.createdAt).toBeGreaterThanOrEqual(before);
    expect(await org.listCredentials(principalId)).toEqual({ ok: true, credentials: [credential], nextCursor: null });

    // Only the hash is stored.
    const row = await env.CONTROL.prepare("SELECT token_hash FROM credentials WHERE key_id = ?").bind(credential.keyId).first<{ token_hash: ArrayBuffer }>();
    const expected = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    expect(new Uint8Array(row!.token_hash)).toEqual(new Uint8Array(expected));
  });

  it("accepts a lifetime up to 365 days and refuses more", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const { credential } = await issued(org, principalId, { ttlDays: 365 });
    expect(credential.expiresAt - credential.createdAt).toBe(365 * DAY_MS);
    expect(await org.issueCredential(principalId, { ttlDays: 366 })).toEqual(failure("invalid_input", "ttlDays is over the maximum of 365"));
    for (const ttlDays of [0, -1, 1.5]) expect(await org.issueCredential(principalId, { ttlDays }), String(ttlDays)).toEqual(invalidInput);
    const rows = (await auditRows(org.organizationId)).filter((row) => row.method === "issueCredential");
    expect(rows.map((row) => row.outcome)).toEqual(["ok", "invalid_input", "invalid_input", "invalid_input", "invalid_input"]);
  });

  it("allows two live credentials; a third is limit_reached until one expires or is revoked", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const short = await issued(org, principalId, { ttlDays: 1 });
    const long = await issued(org, principalId);
    const limit = failure("limit_reached", "principal has the maximum number of live credentials");
    expect(await org.issueCredential(principalId)).toEqual(limit);

    vi.setSystemTime(short.credential.expiresAt);
    const third = await issued(org, principalId);
    expect(await org.issueCredential(principalId)).toEqual(limit);

    expect(await org.revokeCredential(long.credential.keyId)).toEqual({ ok: true });
    expect((await org.issueCredential(principalId)).ok).toBe(true);
    expect(ok(await org.listCredentials(principalId)).credentials).toHaveLength(4);
    expect(third.credential.keyId).not.toBe(short.credential.keyId);
  });

  it("rotation keeps the old credential for the overlap, 24 hours by default", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const old = await issued(org, principalId, { label: "worker" });
    const before = Date.now();
    const rotated = ok(await org.rotateCredential(old.credential.keyId));
    const after = Date.now();

    expect(parseToken(rotated.token)).toEqual({ keyId: rotated.credential.keyId });
    expect(rotated.token).not.toBe(old.token);
    expect(rotated.credential).toMatchObject({ principalId, label: "worker", revokedAt: null });
    expect(rotated.credential.expiresAt).toBe(rotated.credential.createdAt + 90 * DAY_MS);
    expect(rotated.previous.keyId).toBe(old.credential.keyId);
    expect(rotated.previous.expiresAt).toBeGreaterThanOrEqual(before + DAY_MS);
    expect(rotated.previous.expiresAt).toBeLessThanOrEqual(after + DAY_MS);
    expect(ok(await org.listCredentials(principalId)).credentials).toEqual([rotated.previous, rotated.credential]);

    const [audit] = (await auditRows(org.organizationId)).filter((row) => row.method === "rotateCredential");
    expect(audit).toEqual({
      method: "rotateCredential", target_type: "credential", target_id: old.credential.keyId, outcome: "ok",
      details: JSON.stringify({
        principalId, keyId: rotated.credential.keyId, expiresAt: rotated.credential.expiresAt,
        previousExpiresAt: rotated.previous.expiresAt, overlapSeconds: 86_400,
      }),
    });
  });

  it("rotation never extends the old credential's expiry, and refuses an overlap over 7 days", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const old = await issued(org, principalId, { ttlDays: 1 });
    expect(await org.rotateCredential(old.credential.keyId, { overlapSeconds: 7 * 86_400 + 1 }))
      .toEqual(failure("invalid_input", "overlapSeconds is over the maximum of 604800"));
    const rotated = ok(await org.rotateCredential(old.credential.keyId, { overlapSeconds: 7 * 86_400 }));
    expect(rotated.previous.expiresAt).toBe(old.credential.expiresAt);
  });

  it("rotation counts against the two-live cap unless the old credential ends at once", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const a = await issued(org, principalId);
    await issued(org, principalId);
    expect(await org.rotateCredential(a.credential.keyId)).toEqual(failure("limit_reached", "principal has the maximum number of live credentials"));
    expect(ok(await org.listCredentials(principalId)).credentials.find((c) => c.keyId === a.credential.keyId)!.expiresAt).toBe(a.credential.expiresAt);

    const before = Date.now();
    const rotated = ok(await org.rotateCredential(a.credential.keyId, { overlapSeconds: 0 }));
    expect(rotated.previous.expiresAt).toBeGreaterThanOrEqual(before);
    expect(rotated.previous.expiresAt).toBeLessThanOrEqual(Date.now());
    expect(await org.rotateCredential(a.credential.keyId)).toEqual(failure("invalid_state", "credential is not live"));
  });

  it("revoke is immediate and repeatable; a revoked credential cannot be rotated", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const { credential } = await issued(org, principalId);
    const before = Date.now();
    expect(await org.revokeCredential(credential.keyId)).toEqual({ ok: true });
    const [revoked] = ok(await org.listCredentials(principalId)).credentials;
    expect(revoked!.revokedAt).toBeGreaterThanOrEqual(before);
    expect(await org.revokeCredential(credential.keyId)).toEqual({ ok: true });
    expect(ok(await org.listCredentials(principalId)).credentials[0]!.revokedAt).toBe(revoked!.revokedAt);
    expect(await org.rotateCredential(credential.keyId)).toEqual(failure("invalid_state", "credential is not live"));

    const rows = (await auditRows(org.organizationId)).filter((row) => row.method === "revokeCredential");
    expect(rows).toEqual([
      { method: "revokeCredential", target_type: "credential", target_id: credential.keyId, outcome: "ok", details: JSON.stringify({ principalId }) },
      { method: "revokeCredential", target_type: "credential", target_id: credential.keyId, outcome: "ok", details: JSON.stringify({ principalId, alreadyRevoked: true }) },
    ]);
  });

  it("refuses malformed key ids", async () => {
    for (const keyId of ["", "short", "x".repeat(13), "abc_defghijk"]) {
      expect(await orgA.revokeCredential(keyId), keyId).toEqual(invalidInput);
    }
  });
});

describe("ownership, roles and secrecy", () => {
  it("answers not_found for another organization's principal or key id", async () => {
    const principalId = await newPrincipal(orgA, "org-a agent");
    const { credential } = await issued(orgA, principalId);
    expect(await orgB.issueCredential(principalId)).toEqual(principalNotFound);
    expect(await orgB.listCredentials(principalId)).toEqual(principalNotFound);
    expect(await orgB.deletePrincipal(principalId)).toEqual(principalNotFound);
    expect(await orgB.rotateCredential(credential.keyId)).toEqual(credentialNotFound);
    expect(await orgB.revokeCredential(credential.keyId)).toEqual(credentialNotFound);
    expect(ok(await orgB.listPrincipals({ includeDeleted: true })).principals.map((p) => p.principalId)).not.toContain(principalId);
    // Missing ids answer the same.
    expect(await orgA.issueCredential("no-such-principal")).toEqual(principalNotFound);
    expect(await orgA.revokeCredential("AAAAAAAAAAAA")).toEqual(credentialNotFound);
    // Nothing changed for org A.
    expect(ok(await orgA.listCredentials(principalId)).credentials).toEqual([credential]);
  });

  it("lets every role read but only owners and admins, not impersonating, write", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const { credential } = await issued(org, principalId);
    for (const role of ["member", "viewer"] as const) {
      const reader = org.as({ actorRole: role });
      expect((await reader.listPrincipals()).ok).toBe(true);
      expect((await reader.listCredentials(principalId)).ok).toBe(true);
      expect(await reader.createPrincipal("nope")).toEqual(forbidden());
      expect(await reader.issueCredential(principalId)).toEqual(forbidden());
      expect(await reader.rotateCredential(credential.keyId)).toEqual(forbidden());
      expect(await reader.revokeCredential(credential.keyId)).toEqual(forbidden());
      expect(await reader.deletePrincipal(principalId)).toEqual(forbidden());
    }
    const impersonating = org.as({ actorRole: "owner", impersonating: true });
    expect((await impersonating.listCredentials(principalId)).ok).toBe(true);
    expect(await impersonating.issueCredential(principalId)).toEqual(forbidden("impersonated sessions cannot make changes"));
    expect((await org.as({ actorRole: "owner" }).issueCredential(principalId)).ok).toBe(true);
  });

  it("no result or audit row holds a token hash, and only issue and rotate return a token", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const results: Record<string, unknown[]> = { issue: [], rotate: [], other: [] };
    const first = await issued(org, principalId);
    results.issue!.push(first);
    const rotated = ok(await org.rotateCredential(first.credential.keyId, { overlapSeconds: 60 }));
    results.rotate!.push(rotated);
    results.other!.push(
      await org.listCredentials(principalId),
      await org.listPrincipals({ includeDeleted: true }),
      await org.revokeCredential(rotated.credential.keyId),
      await org.issueCredential(principalId, { ttlDays: 9999 }),
      await org.deletePrincipal(principalId),
      await org.listCredentials(principalId),
    );
    const tokens = [first.token, rotated.token];
    const hashes = await Promise.all(tokens.map(async (token) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
    const encodings = hashes.flatMap((hash) => {
      const bytes = new Uint8Array(hash);
      const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
      const base64 = btoa(String.fromCharCode(...bytes));
      return [hex, hex.toUpperCase(), base64, base64.replace(/=+$/, ""), base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")];
    });

    const audit = JSON.stringify(await auditRows(org.organizationId));
    for (const text of [JSON.stringify(results), audit]) {
      for (const encoding of encodings) expect(text).not.toContain(encoding);
      expect(text).not.toMatch(/hash/i);
    }
    expect(findTokens(JSON.stringify(results.issue))).toEqual([first.token]);
    expect(findTokens(JSON.stringify(results.rotate))).toEqual([rotated.token]);
    expect(findTokens(JSON.stringify(results.other))).toEqual([]);
    expect(findTokens(audit)).toEqual([]);
    for (const view of [first.credential, rotated.credential, rotated.previous] satisfies CredentialV1[]) {
      expect(Object.keys(view).sort()).toEqual(["createdAt", "expiresAt", "keyId", "label", "lastUsedAt", "principalId", "revokedAt"]);
    }
  });
});

/** Principals stored directly, `createdAt` one millisecond apart from `from`; their ids, oldest first. */
const seedPrincipals = async (org: TestOrganization, count: number, from: number) => {
  const ids = Array.from({ length: count }, () => crypto.randomUUID());
  await env.CONTROL.batch(ids.map((id, i) => env.CONTROL.prepare(
    "INSERT INTO principals (id, organization_id, name, created_at, created_request_id) VALUES (?1, ?2, 'fixture', ?3, ?1)",
  ).bind(id, org.organizationId, from + i)));
  return ids;
};

const principalCount = async (organizationId: string) =>
  (await env.CONTROL.prepare("SELECT count(*) AS n FROM principals WHERE organization_id = ?").bind(organizationId).first<{ n: number }>())!.n;

/** Follows `nextCursor` to the end; every page but the last is full. */
const allPages = async <T, C>(
  first: () => Promise<ProvisioningResult<{ readonly nextCursor: C | null }>>,
  next: (cursor: C) => Promise<ProvisioningResult<{ readonly nextCursor: C | null }>>,
  items: (page: object) => ReadonlyArray<T>,
  limit: number,
) => {
  const seen: T[] = [];
  const sizes: number[] = [];
  let page = ok(await first());
  for (;;) {
    seen.push(...items(page));
    sizes.push(items(page).length);
    if (page.nextCursor === null) break;
    page = ok(await next(page.nextCursor));
  }
  for (const size of sizes.slice(0, -1)) expect(size).toBe(limit);
  return { seen, sizes };
};

describe("principal creates per day (#33)", () => {
  const capReached = failure("limit_reached", "organization has made the maximum of 20 principal creates in 24 hours");

  it("refuses the 21st create in 24 hours, deleted principals included; a retry by requestId still gets its principal", async () => {
    const org = freshOrganization();
    const { principalCreatesPerDay } = env.IDENTITY_LIMITS;
    expect(principalCreatesPerDay).toBe(20);
    const firstRequest = crypto.randomUUID();
    const first = ok(await org.createPrincipal("agent-0", {}, firstRequest)).principal;
    const ids = [first.principalId];
    for (let i = 1; i < principalCreatesPerDay; i++) ids.push(await newPrincipal(org, `agent-${i}`));
    // Deleting principals frees live places but not creates.
    for (const id of ids.slice(0, 10)) expect(await org.deletePrincipal(id)).toEqual({ ok: true });

    const requestId = crypto.randomUUID();
    expect(await org.createPrincipal("one too many", {}, requestId)).toEqual(capReached);
    expect(await principalCount(org.organizationId)).toBe(principalCreatesPerDay);
    expect((await auditRows(org.organizationId)).at(-1)).toMatchObject({ method: "createPrincipal", outcome: "limit_reached", target_type: null });

    // A retry of an earlier create is not a new create, even a deleted one's.
    expect(await org.createPrincipal("agent-0", {}, firstRequest)).toEqual({ ok: true, principal: { ...first, deletedAt: expect.any(Number) } });

    // A day later the window has moved on.
    await env.CONTROL.prepare("UPDATE principals SET created_at = created_at - ? WHERE organization_id = ?")
      .bind(DAY_MS + 1, org.organizationId).run();
    expect((await org.createPrincipal("next day", {}, requestId)).ok).toBe(true);
  });

  it("does not let simultaneous creates pass the cap", async () => {
    const org = freshOrganization();
    const { principalCreatesPerDay } = env.IDENTITY_LIMITS;
    for (let i = 0; i < principalCreatesPerDay - 2; i++) await newPrincipal(org, `agent-${i}`);
    const results = await Promise.all([0, 1, 2, 3, 4].map((i) => org.createPrincipal(`racer-${i}`)));
    expect(results.filter((result) => result.ok)).toHaveLength(2);
    expect(results.filter((result) => !result.ok)).toEqual([capReached, capReached, capReached]);
    expect(await principalCount(org.organizationId)).toBe(principalCreatesPerDay);
  });

  it("answers simultaneous retries of one create with the same principal, without using the cap twice", async () => {
    const org = freshOrganization();
    const { principalCreatesPerDay } = env.IDENTITY_LIMITS;
    for (let i = 0; i < principalCreatesPerDay - 1; i++) await newPrincipal(org, `agent-${i}`);
    const requestId = crypto.randomUUID();
    const results = await Promise.all([0, 1, 2].map(() => org.createPrincipal("last", {}, requestId)));
    const principals = results.map((result) => ok(result).principal);
    expect(new Set(principals.map((p) => p.principalId)).size).toBe(1);
    expect(await principalCount(org.organizationId)).toBe(principalCreatesPerDay);
    expect(await org.createPrincipal("after")).toEqual(capReached);
  });
});

describe("paged identity listings (#33)", () => {
  it("pages principals oldest first and shows deleted ones only with includeDeleted", async () => {
    const org = freshOrganization();
    const ids = await seedPrincipals(org, 7, Date.now() - DAY_MS - 60_000);
    // Two principals created in the same millisecond are ordered by id.
    const tied = await seedPrincipals(org, 2, Date.now() - DAY_MS);
    await env.CONTROL.prepare("UPDATE principals SET created_at = ? WHERE id IN (?, ?)").bind(Date.now() - DAY_MS, tied[0], tied[1]).run();
    const all = [...ids, ...tied.sort()];
    expect(await org.deletePrincipal(all[3]!)).toEqual({ ok: true });
    const viewer = org.as({ actorRole: "viewer" });
    const pages = (more: { readonly includeDeleted?: boolean }, limit: number) => allPages(
      () => viewer.listPrincipals({ ...more, limit }),
      (cursor) => viewer.listPrincipals({ ...more, limit, cursor }),
      (page) => (page as { principals: ReadonlyArray<{ principalId: string }> }).principals.map((p) => p.principalId),
      limit,
    );
    expect(await pages({}, 3)).toEqual({ seen: all.filter((_, i) => i !== 3), sizes: [3, 3, 2] });
    expect(await pages({ includeDeleted: true }, 3)).toEqual({ seen: all, sizes: [3, 3, 3] });
    expect(await pages({ includeDeleted: true }, 100)).toEqual({ seen: all, sizes: [9] });
    expect(await pages({}, 1)).toMatchObject({ seen: all.filter((_, i) => i !== 3) });

    const first = ok(await org.listPrincipals({ limit: 2 }));
    expect(first.nextCursor).toEqual({ createdAt: first.principals[1]!.createdAt, principalId: first.principals[1]!.principalId });
    // The default page holds 50.
    expect(ok(await org.listPrincipals()).nextCursor).toBeNull();
    // A cursor from another organization's listing shows nothing of theirs.
    expect(ok(await freshOrganization().listPrincipals({ cursor: first.nextCursor! })).principals).toEqual([]);
  });

  it("pages a principal's credentials oldest first, revoked ones included", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const keyIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const { credential } = await issued(org, principalId);
      keyIds.push(credential.keyId);
      expect(await org.revokeCredential(credential.keyId)).toEqual({ ok: true });
    }
    // Credentials made in the same millisecond are ordered by key id.
    await env.CONTROL.prepare("UPDATE credentials SET created_at = 1000 WHERE key_id IN (?, ?)").bind(keyIds[0], keyIds[1]).run();
    const expected = [...keyIds.slice(0, 2).sort(), ...keyIds.slice(2)];
    const pages = (limit: number) => allPages(
      () => org.listCredentials(principalId, { limit }),
      (cursor) => org.listCredentials(principalId, { limit, cursor }),
      (page) => (page as { credentials: ReadonlyArray<CredentialV1> }).credentials.map((c) => c.keyId),
      limit,
    );
    expect(await pages(2)).toEqual({ seen: expected, sizes: [2, 2, 1] });
    expect(await pages(5)).toEqual({ seen: expected, sizes: [5] });
    const first = ok(await org.listCredentials(principalId, { limit: 1 }));
    expect(first.nextCursor).toEqual({ createdAt: 1000, keyId: expected[0] });
  });

  it("refuses a limit outside 1 to 100 and a malformed cursor on all three listings", async () => {
    const principalId = await newPrincipal(orgA);
    const ctx = () => contextOf(orgA);
    for (const limit of [0, 101, 1.5, -1]) {
      expect(await orgA.listPrincipals({ limit }), String(limit)).toEqual(invalidInput);
      expect(await orgA.listCredentials(principalId, { limit }), String(limit)).toEqual(invalidInput);
      expect(await orgA.listGrants({ principalId }, { limit }), String(limit)).toEqual(invalidInput);
    }
    for (const cursor of [{}, { createdAt: -1, principalId: "p" }, { createdAt: 0 }, { createdAt: 0, principalId: "p", extra: 1 }, "opaque"]) {
      expect(await env.PROVISIONING.listPrincipals(ctx(), { schemaVersion: 1, cursor } as never), JSON.stringify(cursor)).toEqual(invalidInput);
    }
    for (const cursor of [{ createdAt: 0, keyId: "short" }, { createdAt: 0.5, keyId: "0123456789az" }, { keyId: "0123456789az" }]) {
      expect(await env.PROVISIONING.listCredentials(ctx(), { schemaVersion: 1, principalId, cursor } as never), JSON.stringify(cursor))
        .toEqual(invalidInput);
    }
    for (const cursor of [{ createdAt: 0, principalId: "p" }, { createdAt: 0, inboxId: "i" }, { createdAt: 0, principalId: "a b", inboxId: "i" }]) {
      expect(await env.PROVISIONING.listGrants(ctx(), { schemaVersion: 1, principalId, cursor } as never), JSON.stringify(cursor))
        .toEqual(invalidInput);
    }
  });
});

const contextOf = (org: TestOrganization) => ({
  schemaVersion: 1 as const, organizationId: org.organizationId, actorUserId: "user-a", actorRole: "admin" as const,
  impersonating: false, requestId: crypto.randomUUID(),
});

describe("credential cap under concurrency (review fix)", () => {
  it("does not let simultaneous issues pass the two-live-credentials cap", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    await issued(org, principalId);
    const results = await Promise.all([0, 1, 2].map(() => org.issueCredential(principalId)));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(ok(await org.listCredentials(principalId)).credentials).toHaveLength(2);
  });
});
