/**
 * Grants (ADR 0006, ADR 0004) through the provisioning RPC over the real
 * service binding: scopes, same-organization joins, inbox status, removal
 * with the principal, and the audit of old and new scopes.
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ProvisioningResult } from "../src/contract/provisioning.ts";
import { inboxIdOf } from "./mail-test-helpers.ts";
import { contextFor, forbidden, invalidInput, notFound, organization, type TestOrganization } from "./provisioning-test-helpers.ts";

const failure = (code: string, message: string) => ({ ok: false, error: { code, message } });
const principalNotFound = failure("not_found", "principal not found");

const ok = <R extends ProvisioningResult<object>>(result: R): Extract<R, { readonly ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result as Extract<R, { readonly ok: true }>;
};

const freshOrganization = () => organization(`org-${crypto.randomUUID()}`);

/** A unique local part per call, since addresses are global. */
const newInbox = async (org: TestOrganization) => inboxIdOf(await org.createInbox(`grant-${crypto.randomUUID().slice(0, 8)}`));

const newPrincipal = async (org: TestOrganization, name = "agent") => ok(await org.createPrincipal(name)).principal.principalId;

const auditRows = async (organizationId: string, method: string) =>
  (await env.CONTROL.prepare(
    "SELECT target_type, target_id, outcome, details FROM control_audit WHERE organization_id = ? AND method = ? ORDER BY id",
  ).bind(organizationId, method).all<{ target_type: string | null; target_id: string | null; outcome: string; details: string | null }>()).results;

const grantRows = async (column: "principal_id" | "inbox_id", id: string) =>
  (await env.CONTROL.prepare(`SELECT principal_id, inbox_id, scopes FROM grants WHERE ${column} = ?`).bind(id).all()).results;

/** Fixture until deleteInbox (#29) exists: marks the inbox deleted in D1 only, leaving any grants in place. */
const markDeleted = (inboxId: string) =>
  env.CONTROL.prepare("UPDATE inboxes SET status = 'deleted', deleted_at = ? WHERE id = ?").bind(Date.now(), inboxId).run();

describe("grants", () => {
  it("sets, replaces and lists a grant, auditing the old and new scopes", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const inboxId = await newInbox(org);
    const before = Date.now();

    const first = ok(await org.setGrant(principalId, inboxId, ["read"])).grant;
    expect(first).toEqual({ principalId, inboxId, scopes: ["read"], createdAt: expect.any(Number), updatedAt: first.createdAt });
    expect(first.createdAt).toBeGreaterThanOrEqual(before);

    // Order in the input does not matter; the answer lists `read` first.
    const second = ok(await org.setGrant(principalId, inboxId, ["act", "read"])).grant;
    expect(second).toEqual({ ...first, scopes: ["read", "act"], updatedAt: expect.any(Number) });
    expect(second.updatedAt).toBeGreaterThanOrEqual(first.createdAt);

    expect(await org.listGrants({ principalId })).toEqual({ ok: true, grants: [second] });
    expect(await org.listGrants({ inboxId })).toEqual({ ok: true, grants: [second] });

    const target = { target_type: "grant", target_id: `${principalId}/${inboxId}`, outcome: "ok" };
    expect(await auditRows(org.organizationId, "setGrant")).toEqual([
      { ...target, details: JSON.stringify({ principalId, inboxId, previousScopes: null, scopes: ["read"] }) },
      { ...target, details: JSON.stringify({ principalId, inboxId, previousScopes: ["read"], scopes: ["read", "act"] }) },
    ]);
  });

  it("refuses act without read, duplicates and empty scopes as invalid_input, writing nothing", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const inboxId = await newInbox(org);
    expect(await org.setGrant(principalId, inboxId, ["act"])).toEqual(failure("invalid_input", "act requires read"));
    expect(await org.setGrant(principalId, inboxId, ["read", "read"])).toEqual(failure("invalid_input", "each scope may appear once"));
    expect(await org.setGrant(principalId, inboxId, [])).toEqual(invalidInput);
    for (const scopes of [["write"], ["read", "act", "read"]]) {
      expect(await env.PROVISIONING.setGrant(contextFor(org.organizationId), { schemaVersion: 1, principalId, inboxId, scopes } as never))
        .toEqual(invalidInput);
    }
    expect(await grantRows("principal_id", principalId)).toEqual([]);
    expect((await auditRows(org.organizationId, "setGrant")).map((row) => row.outcome)).toEqual(Array(5).fill("invalid_input"));
  });

  it("answers not_found when the principal and the inbox are of different organizations", async () => {
    const a = freshOrganization();
    const b = freshOrganization();
    const principalA = await newPrincipal(a);
    const inboxB = await newInbox(b);
    // As organization A, B's inbox does not exist; as B, A's principal does not.
    expect(await a.setGrant(principalA, inboxB, ["read"])).toEqual(notFound);
    expect(await b.setGrant(principalA, inboxB, ["read"])).toEqual(principalNotFound);
    expect(await grantRows("inbox_id", inboxB)).toEqual([]);

    // Another organization cannot list or remove a grant either.
    const inboxA = await newInbox(a);
    ok(await a.setGrant(principalA, inboxA, ["read"]));
    expect(await b.listGrants({ principalId: principalA })).toEqual(principalNotFound);
    expect(await b.listGrants({ inboxId: inboxA })).toEqual(notFound);
    expect(await b.removeGrant(principalA, inboxA)).toEqual(principalNotFound);
    expect(await grantRows("inbox_id", inboxA)).toHaveLength(1);
  });

  it("is invalid_state on a deleted inbox or principal, and not_found on a half-created inbox", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);

    const deleted = await newInbox(org);
    await markDeleted(deleted);
    expect(await org.setGrant(principalId, deleted, ["read"])).toEqual(failure("invalid_state", "inbox is deleted"));

    // A paused inbox can be granted: agents keep reading and acting on it.
    const paused = await newInbox(org);
    ok(await org.pauseInbox(paused));
    expect((await org.setGrant(principalId, paused, ["read", "act"])).ok).toBe(true);

    const half = await newInbox(org);
    await env.CONTROL.prepare("UPDATE inboxes SET provisioned_at = NULL WHERE id = ?").bind(half).run();
    expect(await org.setGrant(principalId, half, ["read"])).toEqual(notFound);
    expect(await org.listGrants({ inboxId: half })).toEqual(notFound);

    const gone = await newPrincipal(org, "gone");
    ok(await org.deletePrincipal(gone));
    expect(await org.setGrant(gone, paused, ["read"])).toEqual(failure("invalid_state", "principal is deleted"));
    expect(await grantRows("principal_id", gone)).toEqual([]);
  });

  it("leaves grants on deleted inboxes out of every list", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const kept = await newInbox(org);
    const deleted = await newInbox(org);
    const keptGrant = ok(await org.setGrant(principalId, kept, ["read"])).grant;
    ok(await org.setGrant(principalId, deleted, ["read"]));
    await markDeleted(deleted);
    expect(await org.listGrants({ principalId })).toEqual({ ok: true, grants: [keptGrant] });
    expect(await org.listGrants({ inboxId: deleted })).toEqual({ ok: true, grants: [] });
  });

  it("removes a grant; removing it again changes nothing and is ok", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const inboxId = await newInbox(org);
    ok(await org.setGrant(principalId, inboxId, ["read", "act"]));

    expect(await org.removeGrant(principalId, inboxId)).toEqual({ ok: true });
    expect(await org.listGrants({ inboxId })).toEqual({ ok: true, grants: [] });
    expect(await org.removeGrant(principalId, inboxId)).toEqual({ ok: true });
    expect(await org.removeGrant(principalId, crypto.randomUUID())).toEqual(notFound);

    const target = { target_type: "grant", target_id: `${principalId}/${inboxId}`, outcome: "ok" };
    expect((await auditRows(org.organizationId, "removeGrant")).slice(0, 2)).toEqual([
      { ...target, details: JSON.stringify({ principalId, inboxId, previousScopes: ["read", "act"], scopes: null }) },
      { ...target, details: JSON.stringify({ principalId, inboxId, previousScopes: null, scopes: null }) },
    ]);
  });

  it("deletePrincipal removes the principal's grants in the same batch", async () => {
    const org = freshOrganization();
    const leaving = await newPrincipal(org, "leaving");
    const staying = await newPrincipal(org, "staying");
    const inboxId = await newInbox(org);
    ok(await org.setGrant(leaving, inboxId, ["read", "act"]));
    const stayingGrant = ok(await org.setGrant(staying, inboxId, ["read"])).grant;

    expect(await org.deletePrincipal(leaving)).toEqual({ ok: true });
    expect(await org.listGrants({ inboxId })).toEqual({ ok: true, grants: [stayingGrant] });
    expect(await org.listGrants({ principalId: leaving })).toEqual({ ok: true, grants: [] });
    expect(await grantRows("principal_id", leaving)).toEqual([]);
    expect((await auditRows(org.organizationId, "deletePrincipal"))[0]!.details)
      .toBe(JSON.stringify({ name: "leaving", credentialsRevoked: 0, grantsRemoved: 1 }));
  });

  it("lets every role list grants, and only owners and admins change them", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const inboxId = await newInbox(org);
    const viewer = org.as({ actorRole: "viewer" });
    const impersonating = org.as({ actorRole: "owner", impersonating: true });
    expect(await viewer.setGrant(principalId, inboxId, ["read"])).toEqual(forbidden());
    expect(await impersonating.setGrant(principalId, inboxId, ["read"])).toEqual(forbidden("impersonated sessions cannot make changes"));
    expect(await org.as({ actorRole: "owner" }).setGrant(principalId, inboxId, ["read"])).toMatchObject({ ok: true });
    expect(await viewer.removeGrant(principalId, inboxId)).toEqual(forbidden());
    expect(await viewer.listGrants({ inboxId })).toMatchObject({ ok: true, grants: [{ principalId, inboxId }] });
    expect(await impersonating.listGrants({ principalId })).toMatchObject({ ok: true, grants: [{ principalId, inboxId }] });
  });

  it("lists by exactly one of principalId or inboxId", async () => {
    const org = freshOrganization();
    const principalId = await newPrincipal(org);
    const inboxId = await newInbox(org);
    const ctx = contextFor(org.organizationId);
    expect(await env.PROVISIONING.listGrants(ctx, { schemaVersion: 1, principalId, inboxId } as never)).toEqual(invalidInput);
    expect(await env.PROVISIONING.listGrants(ctx, { schemaVersion: 1 } as never)).toEqual(invalidInput);
  });
});
