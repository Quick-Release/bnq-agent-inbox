/**
 * The agent front door (ADR 0006) through the Worker's `fetch`: bearer
 * authentication with one answer for every failure, `GET /v1/inboxes`, the
 * per-principal and per-IP limits, and `last_used_at`. Principals,
 * credentials and grants are set up through the provisioning RPC.
 */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { ProvisioningResult } from "../src/contract/provisioning.ts";
import worker from "../src/index.ts";
import { newToken } from "../src/token.ts";
import { inboxIdOf } from "./mail-test-helpers.ts";
import { organization, TEST_PURPOSE, type TestOrganization } from "./provisioning-test-helpers.ts";

const CHALLENGE = 'Bearer realm="bnq-agent-inbox", error="invalid_token"';

const ok = <R extends ProvisioningResult<object>>(result: R): Extract<R, { readonly ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result as Extract<R, { readonly ok: true }>;
};

/** A client IP per test, so the failed-authentication limit of one test never touches another. */
const freshIp = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}-${crypto.randomUUID()}`;

const request = (path: string, init: { readonly token?: string; readonly authorization?: string; readonly ip?: string } = {}) =>
  new Request(`https://agents.example.test${path}`, {
    headers: {
      "cf-connecting-ip": init.ip ?? freshIp(),
      ...(init.authorization !== undefined
        ? { authorization: init.authorization }
        : init.token !== undefined
        ? { authorization: `Bearer ${init.token}` }
        : {}),
    },
  });

const agentFetch = (path: string, init: Parameters<typeof request>[1] = {}) => exports.default.fetch(request(path, init));

const listInboxes = async (token: string, ip?: string) => {
  const response = await agentFetch("/v1/inboxes", ip === undefined ? { token } : { token, ip });
  return { status: response.status, body: response.status === 200 ? await response.json() : await response.text() };
};

const expectChallenge = async (response: Response) => {
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toBe(CHALLENGE);
  return response.text();
};

const freshOrganization = () => organization(`org-${crypto.randomUUID()}`);

const newInbox = async (org: TestOrganization) => {
  const localPart = `agent-${crypto.randomUUID().slice(0, 8)}`;
  return { id: inboxIdOf(await org.createInbox(localPart)), address: `${localPart}@example.test` };
};

const agent = async (org: TestOrganization) => {
  const principalId = ok(await org.createPrincipal("agent")).principal.principalId;
  const issued = ok(await org.issueCredential(principalId));
  return { principalId, token: issued.token, keyId: issued.credential.keyId };
};

describe("agent front door", () => {
  it("issue, list the granted inbox, rotate with both tokens working, revoke", async () => {
    const org = freshOrganization();
    const inbox = await newInbox(org);
    const other = await newInbox(org);
    const { principalId, token, keyId } = await agent(org);
    ok(await org.setGrant(principalId, inbox.id, ["read", "act"]));

    const expected = {
      inboxes: [{ id: inbox.id, address: inbox.address, purpose: TEST_PURPOSE, status: "active", scopes: ["read", "act"] }],
    };
    expect(await listInboxes(token)).toEqual({ status: 200, body: expected });

    const rotated = ok(await org.rotateCredential(keyId));
    expect(await listInboxes(token)).toEqual({ status: 200, body: expected });
    expect(await listInboxes(rotated.token)).toEqual({ status: 200, body: expected });

    // A grant added later shows on the next request: nothing is cached.
    ok(await org.setGrant(principalId, other.id, ["read"]));
    ok(await org.pauseInbox(other.id));
    expect((await listInboxes(rotated.token)).body).toEqual({
      inboxes: [...expected.inboxes, { id: other.id, address: other.address, purpose: TEST_PURPOSE, status: "paused", scopes: ["read"] }],
    });

    ok(await org.revokeCredential(keyId));
    await expectChallenge(await agentFetch("/v1/inboxes", { token }));
    expect((await listInboxes(rotated.token)).status).toBe(200);
    ok(await org.revokeCredential(rotated.credential.keyId));
    await expectChallenge(await agentFetch("/v1/inboxes", { token: rotated.token }));
  });

  it("gives every failed authentication the same 401 with the challenge", async () => {
    const org = freshOrganization();
    const inbox = await newInbox(org);

    const expired = await agent(org);
    ok(await org.setGrant(expired.principalId, inbox.id, ["read"]));
    await env.CONTROL.prepare("UPDATE credentials SET expires_at = ? WHERE key_id = ?").bind(Date.now() - 1, expired.keyId).run();

    const revoked = await agent(org);
    ok(await org.revokeCredential(revoked.keyId));

    const deleted = await agent(org);
    ok(await org.setGrant(deleted.principalId, inbox.id, ["read"]));
    ok(await org.deletePrincipal(deleted.principalId));

    // A principal marked deleted whose credential was somehow left unrevoked: the principal still counts.
    const orphaned = await agent(org);
    await env.CONTROL.prepare("UPDATE principals SET deleted_at = ? WHERE id = ?").bind(Date.now(), orphaned.principalId).run();

    const valid = await agent(org);
    const badChecksum = valid.token.slice(0, -1) + (valid.token.endsWith("a") ? "b" : "a");
    // A well-formed token whose key id exists but whose secret differs: only
    // the hash comparison refuses it. The stored row is moved to its key id.
    const forged = newToken();
    await env.CONTROL.prepare("UPDATE credentials SET key_id = ? WHERE key_id = ?").bind(forged.keyId, valid.keyId).run();

    const failures = [
      agentFetch("/v1/inboxes"),
      agentFetch("/v1/inboxes", { authorization: "Bearer" }),
      agentFetch("/v1/inboxes", { authorization: `Basic ${btoa("a:b")}` }),
      agentFetch("/v1/inboxes", { token: "bnqai_nope" }),
      agentFetch("/v1/inboxes", { token: badChecksum }),
      agentFetch("/v1/inboxes", { token: newToken().token }),
      agentFetch("/v1/inboxes", { token: forged.token }),
      agentFetch("/v1/inboxes", { token: expired.token }),
      agentFetch("/v1/inboxes", { token: revoked.token }),
      agentFetch("/v1/inboxes", { token: deleted.token }),
      agentFetch("/v1/inboxes", { token: orphaned.token }),
    ];
    const bodies = await Promise.all((await Promise.all(failures)).map(expectChallenge));
    expect(new Set(bodies).size).toBe(1);
  });

  it("gives a principal with no grants an empty list", async () => {
    const org = freshOrganization();
    await newInbox(org);
    const { token } = await agent(org);
    expect(await listInboxes(token)).toEqual({ status: 200, body: { inboxes: [] } });
  });

  it("drops a deleted inbox at once, and never lists other organizations' inboxes whatever the grants table holds", async () => {
    const org = freshOrganization();
    const otherOrg = freshOrganization();
    const kept = await newInbox(org);
    const deleted = await newInbox(org);
    const foreign = await newInbox(otherOrg);
    const { principalId, token } = await agent(org);
    ok(await org.setGrant(principalId, kept.id, ["read"]));
    ok(await org.setGrant(principalId, deleted.id, ["read"]));
    expect((await listInboxes(token)).body).toMatchObject({ inboxes: [{ id: kept.id }, { id: deleted.id }] });
    ok(await org.deleteInbox(deleted.id));
    const now = Date.now();
    await env.CONTROL.prepare("INSERT INTO grants (principal_id, inbox_id, scopes, created_at, updated_at) VALUES (?, ?, 'read', ?, ?)")
      .bind(principalId, foreign.id, now, now).run();
    expect((await listInboxes(token)).body).toEqual({
      inboxes: [{ id: kept.id, address: kept.address, purpose: TEST_PURPOSE, status: "active", scopes: ["read"] }],
    });
  });

  it("takes the principal from the credential only, never from the query or body", async () => {
    const org = freshOrganization();
    const inbox = await newInbox(org);
    const granted = await agent(org);
    const other = await agent(org);
    ok(await org.setGrant(granted.principalId, inbox.id, ["read"]));

    const query = `principalId=${granted.principalId}&principal=${granted.principalId}&keyId=${granted.keyId}`;
    const viaQuery = await exports.default.fetch(
      new Request(`https://agents.example.test/v1/inboxes?${query}`, {
        headers: { authorization: `Bearer ${other.token}`, "cf-connecting-ip": freshIp() },
      }),
    );
    expect(await viaQuery.json()).toEqual({ inboxes: [] });

    const unauthenticated = await exports.default.fetch(
      new Request(`https://agents.example.test/v1/inboxes?${query}`, { headers: { "cf-connecting-ip": freshIp() } }),
    );
    await expectChallenge(unauthenticated);
  });

  it("answers 404 for unknown paths", async () => {
    const { token } = await agent(freshOrganization());
    expect((await agentFetch("/")).status).toBe(404);
    expect((await agentFetch("/v1/nope", { token })).status).toBe(404);
    expect((await agentFetch("/inboxes", { token })).status).toBe(404);
  });
});

describe("agent limits", () => {
  it("answers 429 with Retry-After once the principal's read budget is spent", async () => {
    const org = freshOrganization();
    const limited = await agent(org);
    const fine = await agent(org);
    const keys: string[] = [];
    const limitedEnv = {
      ...env,
      AGENT_READ_LIMIT: {
        limit: async ({ key }) => {
          keys.push(key);
          return { success: key !== limited.principalId };
        },
      } satisfies RateLimit,
    };
    const call = (token: string) =>
      worker.fetch(request("/v1/inboxes", { token }) as Request<unknown, IncomingRequestCfProperties>, limitedEnv, createExecutionContext());

    const refused = await call(limited.token);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect((await call(fine.token)).status).toBe(200);
    // Keyed by principal, not credential: a rotated token shares the budget.
    const rotated = ok(await org.rotateCredential(limited.keyId));
    expect((await call(rotated.token)).status).toBe(429);
    expect(keys).toEqual([limited.principalId, fine.principalId, limited.principalId]);
  });

  it("never blocks requests without a client IP: they cannot share one bucket", async () => {
    const { token } = await agent(freshOrganization());
    const noIp = (bearer: string) =>
      worker.fetch(
        new Request("https://agents.example.test/v1/inboxes", { headers: { authorization: `Bearer ${bearer}` } }) as Request<unknown, IncomingRequestCfProperties>,
        env,
        createExecutionContext(),
      );
    for (let i = 0; i < 25; i++) await expectChallenge(await noIp(newToken().token));
    expect((await noIp(token)).status).toBe(200);
  });

  it("limits failed authentications per client IP, then refuses that IP before any D1 read", async () => {
    const ip = freshIp();
    const { token } = await agent(freshOrganization());
    for (let i = 0; i < 20; i++) await expectChallenge(await agentFetch("/v1/inboxes", { token: newToken().token, ip }));

    const over = await agentFetch("/v1/inboxes", { token: newToken().token, ip });
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBe("60");

    // Refused before D1: even a valid token from that IP never reaches the credential lookup.
    const prepare = vi.spyOn(env.CONTROL, "prepare");
    const blocked = await worker.fetch(request("/v1/inboxes", { token, ip }) as Request<unknown, IncomingRequestCfProperties>, env, createExecutionContext());
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
    expect(prepare).not.toHaveBeenCalled();
    prepare.mockRestore();

    // Another IP is unaffected.
    expect((await listInboxes(token)).status).toBe(200);
  });
});

describe("last_used_at", () => {
  const lastUsed = async (keyId: string) =>
    (await env.CONTROL.prepare("SELECT last_used_at FROM credentials WHERE key_id = ?").bind(keyId).first<{ last_used_at: number | null }>())
      ?.last_used_at;

  /** Calls the Worker's `fetch` and waits for its background work too. */
  const listAndSettle = async (token: string) => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(request("/v1/inboxes", { token }) as Request<unknown, IncomingRequestCfProperties>, env, ctx);
    await waitOnExecutionContext(ctx);
    return response.status;
  };

  it("is written in the background, at most once per interval", async () => {
    const { token, keyId } = await agent(freshOrganization());
    expect(await lastUsed(keyId)).toBeNull();

    const before = Date.now();
    expect(await listAndSettle(token)).toBe(200);
    const first = (await lastUsed(keyId))!;
    expect(first).toBeGreaterThanOrEqual(before);

    // Within the interval: no write.
    const recent = first - 1000;
    await env.CONTROL.prepare("UPDATE credentials SET last_used_at = ? WHERE key_id = ?").bind(recent, keyId).run();
    expect(await listAndSettle(token)).toBe(200);
    expect(await lastUsed(keyId)).toBe(recent);

    // Older than the interval: the next request writes it again.
    const stale = first - env.IDENTITY_LIMITS.lastUsedWriteIntervalSeconds * 1000 - 1;
    await env.CONTROL.prepare("UPDATE credentials SET last_used_at = ? WHERE key_id = ?").bind(stale, keyId).run();
    expect(await listAndSettle(token)).toBe(200);
    expect(await lastUsed(keyId)).toBeGreaterThanOrEqual(first);
  });

  it("is never written for a failed authentication", async () => {
    const org = freshOrganization();
    const { keyId, token } = await agent(org);
    ok(await org.revokeCredential(keyId));
    expect(await listAndSettle(token)).toBe(401);
    expect(await lastUsed(keyId)).toBeNull();
  });
});
