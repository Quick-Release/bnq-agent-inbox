import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ProvisioningContextV1 } from "../src/contract/provisioning.ts";
import { inboxIdOf } from "./mail-test-helpers.ts";
import { contextFor, forbidden, invalidInput, notFound, orgA, orgB, type organization, TEST_PURPOSE } from "./provisioning-test-helpers.ts";

/**
 * Identity of Banquinha's calls (ADR 0004, grilling 2026-12-03): props name
 * the calling Worker, the context names the organization and acting user.
 */

const invalidContext = { ok: false, error: { code: "invalid_input", message: "invalid provisioning context" } };

interface AuditRecord {
  readonly at: number;
  readonly organization_id: string | null;
  readonly actor_user_id: string | null;
  readonly actor_role: string | null;
  readonly impersonating: 0 | 1 | null;
  readonly caller: string;
  readonly request_id: string | null;
  readonly trace_id: string | null;
  readonly correlation_id: string | null;
  readonly method: string;
  readonly target_type: string | null;
  readonly target_id: string | null;
  readonly outcome: string;
  readonly details: string | null;
}

const auditRows = async (requestId: string) =>
  (await env.CONTROL.prepare("SELECT * FROM control_audit WHERE request_id = ? ORDER BY id").bind(requestId).all<AuditRecord>()).results;

/**
 * Settles an RPC promise expected to throw. Handing it to `expect().rejects`
 * leaves an unhandled rejection in the Workers pool.
 */
const thrownBy = (call: Promise<unknown>) => call.then(() => undefined, (error: unknown) => error);

const auditCount = async () =>
  (await env.CONTROL.prepare("SELECT count(*) AS n FROM control_audit").first<{ n: number }>())!.n;

describe("provisioning caller", () => {
  it("throws for a binding whose caller is not on the list, and changes nothing", async () => {
    const before = await auditCount();
    for (const binding of [env.PROVISIONING_UNKNOWN_CALLER, env.PROVISIONING_NO_PROPS]) {
      for (const call of [
        binding.createInbox(contextFor("org-a"), { schemaVersion: 1, purpose: TEST_PURPOSE, localPart: "unknown-caller" }),
        binding.getSenderPolicy(contextFor("org-a"), { schemaVersion: 1, inboxId: crypto.randomUUID() }),
      ]) {
        expect(await thrownBy(call)).toMatchObject({ message: expect.stringContaining("provisioning caller not allowed") });
      }
    }
    const taken = await env.CONTROL.prepare("SELECT count(*) AS n FROM addresses WHERE local_part = 'unknown-caller'").first<{ n: number }>();
    expect(taken!.n).toBe(0);
    expect(await auditCount()).toBe(before);
  });
});

describe("organization context", () => {
  it("serves two organizations through one binding, each seeing only its own inboxes", async () => {
    const aInbox = inboxIdOf(await orgA.createInbox("two-orgs-a"));
    const bInbox = inboxIdOf(await orgB.createInbox("two-orgs-b"));
    expect(await env.CONTROL.prepare("SELECT id, organization_id FROM inboxes WHERE id IN (?, ?) ORDER BY organization_id")
      .bind(aInbox, bInbox).all()).toMatchObject({ results: [{ id: aInbox, organization_id: "org-a" }, { id: bInbox, organization_id: "org-b" }] });

    for (const [own, other, foreignInbox] of [[orgA, orgB, aInbox], [orgB, orgA, bInbox]] as const) {
      const ownInbox = foreignInbox === aInbox ? aInbox : bInbox;
      expect(await own.getSenderPolicy(ownInbox)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
      expect(await other.getSenderPolicy(foreignInbox)).toEqual(notFound);
      expect(await other.listQuarantine(foreignInbox)).toEqual(notFound);
      expect(await other.setPolicyMode(foreignInbox, "any_authenticated")).toEqual(notFound);
      expect(await other.addAllowlistEntries(foreignInbox, ["outside.test"])).toEqual(notFound);
      expect(await other.removeAllowlistEntries(foreignInbox, ["outside.test"])).toEqual(notFound);
    }
    expect(await orgA.getSenderPolicy(aInbox)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
    expect(await orgB.getSenderPolicy(bInbox)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
  });

  it("answers invalid_input for a malformed context, on reads and writes alike", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("malformed-context"));
    const valid = contextFor("org-a");
    const malformed: ReadonlyArray<[string, unknown]> = [
      ["extra key", { ...valid, userId: "user-a" }],
      ["wrong schemaVersion", { ...valid, schemaVersion: 2 }],
      ["missing schemaVersion", (({ schemaVersion: _, ...rest }) => rest)(valid)],
      ["bad organization id", { ...valid, organizationId: "org a" }],
      ["empty organization id", { ...valid, organizationId: "" }],
      ["path-like organization id", { ...valid, organizationId: "../org-b" }],
      ["overlong actor id", { ...valid, actorUserId: "u".repeat(129) }],
      ["bad request id", { ...valid, requestId: "req\n1" }],
      ["bad trace id", { ...valid, traceId: "trace id" }],
      ["undefined optional", { ...valid, correlationId: undefined }],
      ["unknown role", { ...valid, actorRole: "superuser" }],
      ["impersonating as text", { ...valid, impersonating: "false" }],
      ["missing request id", (({ requestId: _, ...rest }) => rest)(valid)],
      ["not an object", null],
      ["an array", [valid]],
    ];
    for (const [label, ctx] of malformed) {
      const asContext = ctx as ProvisioningContextV1;
      expect(await env.PROVISIONING.getSenderPolicy(asContext, { schemaVersion: 1, inboxId }), label).toEqual(invalidContext);
      expect(await env.PROVISIONING.addAllowlistEntries(asContext, { schemaVersion: 1, inboxId, entries: ["outside.test"] }), label)
        .toEqual(invalidContext);
    }
    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
    expect(await env.PROVISIONING.getSenderPolicy({ ...valid, traceId: "trace-1", correlationId: "corr:1" }, { schemaVersion: 1, inboxId }))
      .toMatchObject({ ok: true });
  });

  it("answers invalid_input for a malformed input object", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("malformed-input"));
    const ctx = contextFor("org-a");
    const p = env.PROVISIONING;
    expect(await p.getSenderPolicy(ctx, { schemaVersion: 1, inboxId, extra: true } as never)).toEqual(invalidInput);
    expect(await p.getSenderPolicy(ctx, { inboxId } as never)).toEqual(invalidInput);
    expect(await p.getSenderPolicy(ctx, { schemaVersion: 2, inboxId } as never)).toEqual(invalidInput);
    expect(await p.getSenderPolicy(ctx, inboxId as never)).toEqual(invalidInput);
    expect(await p.listQuarantine(ctx, { schemaVersion: 1, inboxId, cursor: { receivedAt: 0, id: "x", more: 1 } } as never)).toEqual(invalidInput);
    expect(await p.addAllowlistEntries(ctx, { schemaVersion: 1, inboxId, entries: [] })).toEqual(invalidInput);
    expect(await p.createInbox(ctx, { schemaVersion: 1, purpose: TEST_PURPOSE, localPart: 42 } as never)).toEqual(invalidInput);
    expect(await p.createInbox(ctx, { schemaVersion: 1, purpose: TEST_PURPOSE, localPart: "bad..name" })).toEqual({
      ok: false, error: { code: "address_unavailable", message: "address is not valid", reason: "invalid" },
    });
  });
});

describe("roles", () => {
  const writes = (org: ReturnType<typeof organization>, inboxId: string, localPart: string) => [
    org.createInbox(localPart),
    org.setPolicyMode(inboxId, "any_authenticated"),
    org.addAllowlistEntries(inboxId, ["outside.test"]),
    org.removeAllowlistEntries(inboxId, ["outside.test"]),
  ];

  it("refuses writes to members and viewers, and lets them read", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("roles-readers"));
    for (const actorRole of ["member", "viewer"] as const) {
      const reader = orgA.as({ actorRole });
      for (const result of await Promise.all(writes(reader, inboxId, `roles-${actorRole}`))) {
        expect(result).toEqual(forbidden());
      }
      expect(await reader.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
      expect(await reader.listQuarantine(inboxId)).toMatchObject({ ok: true, messages: [] });
    }
    const unclaimed = await env.CONTROL.prepare("SELECT count(*) AS n FROM addresses WHERE local_part IN ('roles-member', 'roles-viewer')")
      .first<{ n: number }>();
    expect(unclaimed!.n).toBe(0);
  });

  it("refuses every write while impersonating, even for owners, and allows reads", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("roles-impersonated"));
    for (const actorRole of ["owner", "admin", "member", "viewer"] as const) {
      const staff = orgA.as({ actorRole, impersonating: true });
      for (const result of await Promise.all(writes(staff, inboxId, `roles-imp-${actorRole}`))) {
        expect(result).toEqual(forbidden("impersonated sessions cannot make changes"));
      }
      expect(await staff.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
      expect(await staff.listQuarantine(inboxId)).toMatchObject({ ok: true });
    }
  });

  it("lets owners and admins write", async () => {
    for (const actorRole of ["owner", "admin"] as const) {
      const writer = orgA.as({ actorRole });
      const inboxId = inboxIdOf(await writer.createInbox(`roles-writer-${actorRole}`));
      expect(await writer.addAllowlistEntries(inboxId, ["outside.test"])).toEqual({ ok: true });
      expect(await writer.setPolicyMode(inboxId, "any_authenticated")).toEqual({ ok: true });
      expect(await writer.removeAllowlistEntries(inboxId, ["outside.test"])).toEqual({ ok: true });
      expect(await writer.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "any_authenticated", allowlist: [] });
    }
  });
});

describe("control audit", () => {
  it("writes one row per call with the context, caller, target and outcome", async () => {
    const ctx = contextFor("org-a", { actorUserId: "audit-user", actorRole: "owner", traceId: "trace-1", correlationId: "corr-1" });
    const created = await env.PROVISIONING.createInbox(ctx, { schemaVersion: 1, purpose: TEST_PURPOSE, localPart: "audit-created" });
    const inboxId = inboxIdOf(created);
    const [row, ...more] = await auditRows(ctx.requestId);
    expect(more).toEqual([]);
    // Written when the inbox became usable, just after it was created.
    expect(row!.at).toBeGreaterThanOrEqual((created as unknown as { inbox: { createdAt: number } }).inbox.createdAt);
    expect(row).toEqual({
      id: expect.any(Number),
      at: row!.at,
      organization_id: "org-a",
      actor_user_id: "audit-user",
      actor_role: "owner",
      impersonating: 0,
      caller: "banquinha-dashboard",
      request_id: ctx.requestId,
      trace_id: "trace-1",
      correlation_id: "corr-1",
      method: "createInbox",
      target_type: "inbox",
      target_id: inboxId,
      outcome: "ok",
      details: JSON.stringify({ localPart: "audit-created", policyMode: "allowlist", retentionDays: 90, purposeLength: TEST_PURPOSE.length }),
    });

    const policyCtx = contextFor("org-a");
    expect(await env.PROVISIONING.addAllowlistEntries(policyCtx, { schemaVersion: 1, inboxId, entries: ["private@outside.test"] }))
      .toEqual({ ok: true });
    const [policyRow, ...extra] = await auditRows(policyCtx.requestId);
    expect(extra).toEqual([]);
    expect(policyRow).toMatchObject({
      method: "addAllowlistEntries", target_type: "inbox", target_id: inboxId, outcome: "ok",
      trace_id: null, correlation_id: null, details: JSON.stringify({ entries: 1 }),
    });
    expect(JSON.stringify(policyRow)).not.toContain("private@outside.test");
  });

  it("records refusals and validation failures too", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("audit-refusals"));
    const cases: ReadonlyArray<{
      readonly ctx: ProvisioningContextV1;
      readonly call: (ctx: ProvisioningContextV1) => Promise<unknown>;
      readonly row: Partial<AuditRecord>;
    }> = [
      {
        ctx: contextFor("org-a", { actorRole: "viewer" }),
        call: (ctx) => env.PROVISIONING.setPolicyMode(ctx, { schemaVersion: 1, inboxId, mode: "any_authenticated" }),
        row: { method: "setPolicyMode", outcome: "forbidden", actor_role: "viewer", organization_id: "org-a", target_id: null },
      },
      {
        ctx: contextFor("org-a", { impersonating: true }),
        call: (ctx) => env.PROVISIONING.createInbox(ctx, { schemaVersion: 1, purpose: TEST_PURPOSE, localPart: "audit-impersonated" }),
        row: { method: "createInbox", outcome: "forbidden", impersonating: 1 },
      },
      {
        ctx: contextFor("org-b"),
        call: (ctx) => env.PROVISIONING.getSenderPolicy(ctx, { schemaVersion: 1, inboxId }),
        row: { method: "getSenderPolicy", outcome: "not_found", organization_id: "org-b", target_type: "inbox", target_id: inboxId },
      },
      {
        ctx: contextFor("org-a"),
        call: (ctx) => env.PROVISIONING.listQuarantine(ctx, { schemaVersion: 1, inboxId, limit: 0 }),
        row: { method: "listQuarantine", outcome: "invalid_input", details: JSON.stringify({ invalid: "input" }) },
      },
      {
        ctx: contextFor("org-a"),
        call: (ctx) => env.PROVISIONING.createInbox(ctx, { schemaVersion: 1, purpose: TEST_PURPOSE, localPart: "audit-refusals" }),
        row: { method: "createInbox", outcome: "address_unavailable", target_id: null },
      },
      {
        ctx: { ...contextFor("org a"), actorUserId: "audit-user" },
        call: (ctx) => env.PROVISIONING.getSenderPolicy(ctx, { schemaVersion: 1, inboxId }),
        row: {
          method: "getSenderPolicy", outcome: "invalid_input", organization_id: null, actor_user_id: "audit-user",
          actor_role: "admin", impersonating: 0, caller: "banquinha-dashboard", details: JSON.stringify({ invalid: "context" }),
        },
      },
    ];
    for (const { ctx, call, row } of cases) {
      const before = await auditCount();
      await call(ctx);
      expect(await auditCount()).toBe(before + 1);
      const rows = await auditRows(ctx.requestId);
      expect(rows, row.method).toHaveLength(1);
      expect(rows[0], `${row.method} ${row.outcome}`).toMatchObject({ ...row, request_id: ctx.requestId, caller: "banquinha-dashboard" });
    }
  });
});
