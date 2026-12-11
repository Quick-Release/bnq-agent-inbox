/**
 * The inbox registry (ADR 0004, ADR 0005): createInbox with a purpose and
 * requestId idempotency, the per-organization limits, getInbox, listInboxes
 * and updateInbox, through the provisioning RPC over the real service
 * binding. Inboxes are deleted with deleteInbox; its own tests are in
 * provisioning-delete-inbox.test.ts.
 */
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { InboxViewV1, ProvisioningContextV1, ProvisioningResult } from "../src/contract/provisioning.ts";
import type { Env } from "../src/env.ts";
import { ProvisioningEntrypoint } from "../src/provisioning.ts";
import { accept, authenticatedMime } from "./mail-test-helpers.ts";
import { contextFor, forbidden, notFound, organization, orgA, orgB, TEST_PURPOSE, type TestOrganization } from "./provisioning-test-helpers.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const failure = (code: string, message: string) => ({ ok: false, error: { code, message } });
const invalidPurpose = failure("invalid_input", "purpose must be 1 to 500 characters after clean-up");
const taken = { ok: false, error: { code: "address_unavailable", message: "address is taken", reason: "taken" } };
const unavailable = failure("unavailable", "temporarily unavailable; retry");

const ok = <R extends ProvisioningResult<object>>(result: R): Extract<R, { readonly ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result as Extract<R, { readonly ok: true }>;
};

/** A fresh organization per test where counts matter. */
const freshOrganization = () => organization(`org-${crypto.randomUUID()}`);

const created = async (org: TestOrganization, localPart: string, purpose = TEST_PURPOSE) =>
  ok(await org.createInbox(localPart, { purpose })).inbox;

const auditRows = async (where: { readonly requestId?: string; readonly organizationId?: string }) =>
  (await env.CONTROL.prepare(
    `SELECT method, target_type, target_id, outcome, details FROM control_audit
      WHERE (?1 IS NULL OR request_id = ?1) AND (?2 IS NULL OR organization_id = ?2) ORDER BY id`,
  ).bind(where.requestId ?? null, where.organizationId ?? null)
    .all<{ method: string; target_type: string | null; target_id: string | null; outcome: string; details: string | null }>()).results;

const inboxCount = async (organizationId: string) =>
  (await env.CONTROL.prepare("SELECT count(*) AS n FROM inboxes WHERE organization_id = ?").bind(organizationId).first<{ n: number }>())!.n;

/** Deletes an inbox through deleteInbox; returns its deletion time. */
const markDeleted = async (org: TestOrganization, inboxId: string) => ok(await org.deleteInbox(inboxId)).deletedAt;

/** An entrypoint whose inbox Durable Objects fail to initialise, as when storage is down. */
const entrypointWithFailingInboxes = () => {
  const failing: Env = {
    ...env,
    INBOX: {
      idFromName: (name: string) => env.INBOX.idFromName(name),
      get: () => ({ initialise: () => Promise.reject(new Error("storage down")) }),
    } as unknown as Env["INBOX"],
  };
  return new ProvisioningEntrypoint(Object.assign(createExecutionContext(), { props: { caller: "banquinha-dashboard" } }), failing);
};

describe("createInbox", () => {
  it("creates an inbox with a cleaned purpose and returns its view, which getInbox returns too", async () => {
    const before = Date.now();
    const inbox = await created(orgA, "Registry-Create", "  Café invoices\u0000‮  ");
    expect(inbox).toEqual({
      inboxId: expect.any(String),
      address: "registry-create@example.test",
      purpose: "Café invoices",
      status: "active",
      createdAt: expect.any(Number),
      retentionDays: 90,
    });
    expect(inbox.createdAt).toBeGreaterThanOrEqual(before);
    expect(await orgA.getInbox(inbox.inboxId)).toEqual({ ok: true, inbox });
  });

  it("sets the sender policy mode it is given, and allowlist otherwise", async () => {
    const open = ok(await orgA.createInbox("registry-open", { policyMode: "any_authenticated" })).inbox;
    expect(await orgA.getSenderPolicy(open.inboxId)).toEqual({ ok: true, mode: "any_authenticated", allowlist: [] });
    const closed = await created(orgA, "registry-closed");
    expect(await orgA.getSenderPolicy(closed.inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
  });

  it("refuses an empty, a 501-character and a control-character-only purpose, and creates nothing", async () => {
    const org = freshOrganization();
    for (const purpose of ["", "x".repeat(501), "\u0000\u0007\u001b\u009f", "  ​  "]) {
      const requestId = crypto.randomUUID();
      expect(await org.createInbox("registry-bad-purpose", { purpose }, requestId), JSON.stringify(purpose)).toEqual(invalidPurpose);
      expect(await auditRows({ requestId })).toEqual([{
        method: "createInbox", target_type: null, target_id: null, outcome: "invalid_input",
        details: JSON.stringify({ localPart: "registry-bad-purpose", policyMode: "allowlist", retentionDays: 90, purposeLength: [...purpose].length }),
      }]);
    }
    expect(await inboxCount(org.organizationId)).toBe(0);
    // 500 characters is the most, counted after clean-up.
    expect((await created(org, "registry-long-purpose", `${"é".repeat(500)}\u0000`)).purpose).toBe("é".repeat(500));
  });

  it("returns the first call's inbox to a retry with the same requestId; another requestId for the name is taken", async () => {
    const org = freshOrganization();
    const requestId = crypto.randomUUID();
    const first = ok(await org.createInbox("registry-retry", {}, requestId));
    // A retry gets the same inbox whatever its input.
    expect(await org.createInbox("registry-retry", {}, requestId)).toEqual(first);
    expect(await org.createInbox("registry-other-name", { purpose: "Other" }, requestId)).toEqual(first);
    expect(await org.createInbox("registry-retry")).toEqual(taken);
    expect(await inboxCount(org.organizationId)).toBe(1);

    // The same requestId from another organization is another request.
    const other = freshOrganization();
    expect(await other.createInbox("registry-retry", {}, requestId)).toEqual(taken);

    expect(await auditRows({ requestId, organizationId: org.organizationId })).toEqual([
      {
        method: "createInbox", target_type: "inbox", target_id: first.inbox.inboxId, outcome: "ok",
        details: JSON.stringify({ localPart: "registry-retry", policyMode: "allowlist", retentionDays: 90, purposeLength: TEST_PURPOSE.length }),
      },
      ...[TEST_PURPOSE.length, "Other".length].map((purposeLength) => ({
        method: "createInbox", target_type: "inbox", target_id: first.inbox.inboxId, outcome: "ok",
        details: JSON.stringify({ localPart: "registry-retry", policyMode: "allowlist", retentionDays: 90, purposeLength, retry: true }),
      })),
    ]);
  });

  it("keeps an inbox whose Durable Object failed to initialise hidden until a retry with the same requestId finishes it", async () => {
    const org = freshOrganization();
    const requestId = crypto.randomUUID();
    const ctx: ProvisioningContextV1 = contextFor(org.organizationId, { requestId });
    const input = { schemaVersion: 1, localPart: "registry-half", purpose: TEST_PURPOSE, policyMode: "any_authenticated" } as const;

    expect(await entrypointWithFailingInboxes().createInbox(ctx, input)).toEqual(unavailable);
    const [half] = (await env.CONTROL.prepare("SELECT id, provisioned_at FROM inboxes WHERE organization_id = ?")
      .bind(org.organizationId).all<{ id: string; provisioned_at: number | null }>()).results;
    expect(half).toEqual({ id: expect.any(String), provisioned_at: null });
    // Audited as unavailable only: no `ok` row for an inbox nobody can use.
    expect(await auditRows({ requestId })).toEqual([{
      method: "createInbox", target_type: "inbox", target_id: half!.id, outcome: "unavailable",
      details: JSON.stringify({ localPart: "registry-half", policyMode: "any_authenticated", retentionDays: 90, purposeLength: TEST_PURPOSE.length }),
    }]);

    // Hidden: not found, not listed, no status or policy, mail refused; yet its address is held.
    expect(await org.getInbox(half!.id)).toEqual(notFound);
    expect(await org.getSenderPolicy(half!.id)).toEqual(notFound);
    expect(await org.getInboxStatus(half!.id)).toEqual(notFound);
    expect(await org.updateInbox(half!.id, "New")).toEqual(notFound);
    expect(await org.listInboxes({ includeDeleted: true })).toEqual({ ok: true, mailDomain: "example.test", inboxes: [], nextCursor: null });
    const { sent, rejected } = await accept("registry-half@example.test", authenticatedMime("registry-half@example.test", "Hi", "hi"));
    expect(sent).toEqual([]);
    expect(rejected).toHaveLength(1);
    expect(await org.isAddressAvailable("registry-half")).toEqual({ ok: true, available: false, reason: "taken" });
    expect(await org.createInbox("registry-half")).toEqual(taken);

    // The retry finishes the job: the same inbox, initialised with the requested policy mode.
    const finished = ok(await env.PROVISIONING.createInbox(ctx, input)).inbox;
    expect(finished).toMatchObject({ inboxId: half!.id, address: "registry-half@example.test", status: "active" });
    expect(await org.getInbox(half!.id)).toEqual({ ok: true, inbox: finished });
    expect(await org.getSenderPolicy(half!.id)).toEqual({ ok: true, mode: "any_authenticated", allowlist: [] });
    expect(await org.listInboxes()).toEqual({ ok: true, mailDomain: "example.test", inboxes: [finished], nextCursor: null });
    expect((await auditRows({ requestId })).map(({ outcome }) => outcome)).toEqual(["unavailable", "ok"]);
    expect(await inboxCount(org.organizationId)).toBe(1);

    // A further retry is a plain retry.
    expect(ok(await env.PROVISIONING.createInbox(ctx, input)).inbox).toEqual(finished);
  });

  it("refuses the 21st create in 24 hours, deleted inboxes included, with limit_reached", async () => {
    const org = freshOrganization();
    const inboxes = [];
    for (let i = 0; i < 20; i++) inboxes.push(await created(org, `registry-daily-${i}`));
    for (const inbox of inboxes.slice(0, 5)) await markDeleted(org, inbox.inboxId);
    const requestId = crypto.randomUUID();
    expect(await org.createInbox("registry-daily-20", {}, requestId))
      .toEqual(failure("limit_reached", "organization has made the maximum of 20 inbox creates in 24 hours"));
    expect(await org.isAddressAvailable("registry-daily-20")).toEqual({ ok: true, available: true });
    expect((await auditRows({ requestId }))[0]).toMatchObject({ outcome: "limit_reached", target_type: null });

    // A day later the window has moved on.
    await env.CONTROL.prepare("UPDATE inboxes SET created_at = created_at - ? WHERE organization_id = ?")
      .bind(DAY_MS + 1, org.organizationId).run();
    expect(await org.createInbox("registry-daily-20")).toMatchObject({ ok: true });
  });

  it("refuses the 51st inbox not deleted with limit_reached; a deleted inbox frees a place", async () => {
    const org = freshOrganization();
    const longAgo = Date.now() - 30 * DAY_MS;
    const ids = Array.from({ length: 50 }, () => crypto.randomUUID());
    // Fifty inboxes made over earlier days, so only the inbox limit applies.
    await env.CONTROL.batch(ids.flatMap((id, i) => [
      env.CONTROL.prepare(`INSERT INTO inboxes (id, organization_id, purpose, created_at, created_request_id, provisioned_at)
        VALUES (?1, ?2, 'fixture', ?3, ?1, ?3)`).bind(id, org.organizationId, longAgo + i),
      env.CONTROL.prepare("INSERT INTO addresses (local_part, inbox_id) VALUES (?, ?)").bind(`registry-fifty-${id}`, id),
    ]));
    expect(await org.createInbox("registry-fifty-first"))
      .toEqual(failure("limit_reached", "organization has the maximum of 50 inboxes"));
    expect(await inboxCount(org.organizationId)).toBe(50);

    await markDeleted(org, ids[0]!);
    expect(await org.createInbox("registry-fifty-first")).toMatchObject({ ok: true });
    expect(await org.createInbox("registry-fifty-second"))
      .toEqual(failure("limit_reached", "organization has the maximum of 50 inboxes"));
  });

  it("needs owner or admin and no impersonation", async () => {
    expect(await orgA.as({ actorRole: "member" }).createInbox("registry-member")).toEqual(forbidden());
    expect(await orgA.as({ impersonating: true }).createInbox("registry-impersonated"))
      .toEqual(forbidden("impersonated sessions cannot make changes"));
  });
});

describe("getInbox and listInboxes", () => {
  it("answers not_found for another organization's inbox and a missing one", async () => {
    const inbox = await created(orgA, "registry-mine");
    expect(await orgB.getInbox(inbox.inboxId)).toEqual(notFound);
    expect(await orgA.getInbox(crypto.randomUUID())).toEqual(notFound);
    expect((ok(await orgB.listInboxes()).inboxes).map(({ inboxId }) => inboxId)).not.toContain(inbox.inboxId);
  });

  it("still returns a deleted inbox by id, with its status and deletion time", async () => {
    const inbox = await created(orgA, "registry-gone");
    const deletedAt = await markDeleted(orgA, inbox.inboxId);
    expect(await orgA.getInbox(inbox.inboxId)).toEqual({ ok: true, inbox: { ...inbox, status: "deleted", deletedAt } });
    // Readable by every role, impersonating or not.
    expect(await orgA.as({ actorRole: "viewer", impersonating: true }).getInbox(inbox.inboxId)).toMatchObject({ ok: true });
  });

  it("pages oldest first and shows deleted inboxes only with includeDeleted", async () => {
    const org = freshOrganization();
    const inboxes: InboxViewV1[] = [];
    for (let i = 0; i < 5; i++) inboxes.push(await created(org, `registry-page-${i}`));
    const paused = inboxes[1]!;
    expect(await org.pauseInbox(paused.inboxId)).toEqual({ ok: true });
    const deletedAt = await markDeleted(org, inboxes[2]!.inboxId);
    const expected = inboxes.map((inbox, i) =>
      i === 1 ? { ...inbox, status: "paused" } : i === 2 ? { ...inbox, status: "deleted", deletedAt } : inbox);

    const pages = async (more: { readonly includeDeleted?: boolean }) => {
      const seen: unknown[] = [];
      let page = ok(await org.as({ actorRole: "viewer" }).listInboxes({ ...more, limit: 2 }));
      seen.push(...page.inboxes);
      let count = 1;
      while (page.nextCursor !== null) {
        page = ok(await org.listInboxes({ ...more, limit: 2, cursor: page.nextCursor }));
        seen.push(...page.inboxes);
        count++;
      }
      return { seen, count };
    };
    expect(await pages({})).toEqual({ seen: expected.filter((_, i) => i !== 2), count: 2 });
    expect(await pages({ includeDeleted: true })).toEqual({ seen: expected, count: 3 });
    expect(ok(await org.listInboxes()).inboxes).toHaveLength(4);
  });

  it("refuses a limit outside 1 to 100", async () => {
    for (const limit of [0, 101, 1.5]) {
      expect(await orgA.listInboxes({ limit }), String(limit)).toEqual(failure("invalid_input", "invalid input"));
    }
  });
});

describe("the retention period", () => {
  it("keeps mail 90 days unless the create chooses a period from 7 to 730 days", async () => {
    const org = freshOrganization();
    for (const retentionDays of [7, 30, 730]) {
      const inbox = ok(await org.createInbox(`registry-retention-${retentionDays}`, { retentionDays })).inbox;
      expect(inbox.retentionDays).toBe(retentionDays);
      expect(ok(await org.getInbox(inbox.inboxId)).inbox.retentionDays).toBe(retentionDays);
    }
    expect((await created(org, "registry-retention-default")).retentionDays).toBe(90);
  });

  it("refuses a period outside 7 to 730 days, or not whole days, and creates nothing", async () => {
    const org = freshOrganization();
    for (const retentionDays of [6, 731]) {
      const requestId = crypto.randomUUID();
      expect(await org.createInbox("registry-retention-bad", { retentionDays }, requestId), String(retentionDays))
        .toEqual(failure("invalid_input", "retentionDays must be 7 to 730"));
      expect(await auditRows({ requestId })).toEqual([{
        method: "createInbox", target_type: null, target_id: null, outcome: "invalid_input",
        details: JSON.stringify({ localPart: "registry-retention-bad", policyMode: "allowlist", retentionDays, purposeLength: TEST_PURPOSE.length }),
      }]);
    }
    for (const retentionDays of [0, -1, 7.5]) {
      expect(await org.createInbox("registry-retention-bad", { retentionDays }), String(retentionDays))
        .toEqual(failure("invalid_input", "invalid input"));
    }
    expect(await inboxCount(org.organizationId)).toBe(0);
  });

  it("changes on updateInbox, keeps its value when left out, and is audited with the previous period", async () => {
    const inbox = await created(orgA, "registry-retention-update");
    const requestId = crypto.randomUUID();
    const updated = await env.PROVISIONING.updateInbox(
      contextFor("org-a", { requestId }),
      { schemaVersion: 1, inboxId: inbox.inboxId, purpose: TEST_PURPOSE, retentionDays: 14 },
    );
    expect(updated).toEqual({ ok: true, inbox: { ...inbox, retentionDays: 14 } });
    expect(await auditRows({ requestId })).toEqual([{
      method: "updateInbox", target_type: "inbox", target_id: inbox.inboxId, outcome: "ok",
      details: JSON.stringify({
        previousPurposeLength: TEST_PURPOSE.length, purposeLength: TEST_PURPOSE.length, previousRetentionDays: 90, retentionDays: 14,
      }),
    }]);
    expect(ok(await orgA.updateInbox(inbox.inboxId, "New purpose")).inbox).toEqual({ ...inbox, purpose: "New purpose", retentionDays: 14 });
    for (const retentionDays of [6, 731]) {
      expect(await orgA.updateInbox(inbox.inboxId, "Other", { retentionDays }))
        .toEqual(failure("invalid_input", "retentionDays must be 7 to 730"));
    }
    expect(ok(await orgA.getInbox(inbox.inboxId)).inbox).toEqual({ ...inbox, purpose: "New purpose", retentionDays: 14 });
  });

  it("is not put back by a purpose-only updateInbox that read it before a concurrent change", async () => {
    const inbox = await created(orgA, "registry-retention-race");
    // Another updateInbox changes the period between this call's read and its write.
    const control = new Proxy(env.CONTROL, {
      get(target, key) {
        if (key !== "batch") {
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return async (statements: D1PreparedStatement[]) => {
          await target.prepare("UPDATE inboxes SET retention_days = 30 WHERE id = ?").bind(inbox.inboxId).run();
          return target.batch(statements);
        };
      },
    });
    const racing = new ProvisioningEntrypoint(
      Object.assign(createExecutionContext(), { props: { caller: "banquinha-dashboard" } }),
      { ...env, CONTROL: control },
    );
    const updated = await racing.updateInbox(contextFor("org-a"), { schemaVersion: 1, inboxId: inbox.inboxId, purpose: "Raced" });
    expect(ok(updated).inbox).toEqual({ ...inbox, purpose: "Raced", retentionDays: 30 });
    expect(ok(await orgA.getInbox(inbox.inboxId)).inbox).toEqual({ ...inbox, purpose: "Raced", retentionDays: 30 });
  });
});

describe("updateInbox", () => {
  it("changes the purpose, and the audit holds the old and new lengths, never the text", async () => {
    const inbox = await created(orgA, "registry-update", "Old purpose text");
    const requestId = crypto.randomUUID();
    const updated = await env.PROVISIONING.updateInbox(
      contextFor("org-a", { requestId }),
      { schemaVersion: 1, inboxId: inbox.inboxId, purpose: " Receives supplier invoices\u0007 " },
    );
    const expected = { ...inbox, purpose: "Receives supplier invoices" };
    expect(updated).toEqual({ ok: true, inbox: expected });
    expect(await orgA.getInbox(inbox.inboxId)).toEqual({ ok: true, inbox: expected });
    expect(await auditRows({ requestId })).toEqual([{
      method: "updateInbox", target_type: "inbox", target_id: inbox.inboxId, outcome: "ok",
      details: JSON.stringify({ previousPurposeLength: "Old purpose text".length, purposeLength: "Receives supplier invoices".length }),
    }]);
    const texts = (await auditRows({ organizationId: "org-a" })).map(({ details }) => details ?? "").join("\n");
    expect(texts).not.toContain("purpose text");
    expect(texts).not.toContain("supplier invoices");
  });

  it("refuses a bad purpose, another organization's inbox, a deleted inbox and non-writers", async () => {
    const inbox = await created(orgA, "registry-update-refused");
    for (const purpose of ["", "x".repeat(501), "\u0000\u0001"]) {
      expect(await orgA.updateInbox(inbox.inboxId, purpose), JSON.stringify(purpose)).toEqual(invalidPurpose);
    }
    expect(await orgB.updateInbox(inbox.inboxId, "Mine now")).toEqual(notFound);
    expect(await orgA.as({ actorRole: "viewer" }).updateInbox(inbox.inboxId, "New")).toEqual(forbidden());
    expect(await orgA.as({ impersonating: true }).updateInbox(inbox.inboxId, "New"))
      .toEqual(forbidden("impersonated sessions cannot make changes"));
    await markDeleted(orgA, inbox.inboxId);
    expect(await orgA.updateInbox(inbox.inboxId, "New")).toEqual(failure("invalid_state", "inbox is deleted"));
    expect(ok(await orgA.getInbox(inbox.inboxId)).inbox.purpose).toBe(TEST_PURPOSE);
  });
});

describe("createInbox under retries and concurrency (review fixes)", () => {
  it("returns the first call's inbox to a retry whose purpose is no longer valid", async () => {
    const org = freshOrganization();
    const requestId = crypto.randomUUID();
    const first = ok(await org.createInbox(`registry-retry-purpose-${crypto.randomUUID().slice(0, 8)}`, {}, requestId));
    for (const purpose of ["", " ", "x".repeat(501)]) {
      expect(await org.createInbox("registry-whatever", { purpose }, requestId), JSON.stringify(purpose)).toEqual(first);
    }
  });

  it("refuses a raw purpose over 5,000 characters before cleaning it, on create and update", async () => {
    const org = freshOrganization();
    const long = "x".repeat(5_001);
    expect(await org.createInbox("registry-long-purpose", { purpose: long })).toEqual(failure("invalid_input", "invalid input"));
    const inbox = await created(org, "registry-long-update");
    expect(await org.updateInbox(inbox.inboxId, long)).toEqual(failure("invalid_input", "invalid input"));
  });

  it("gives an address to only one of two simultaneous creates", async () => {
    const localPart = `registry-race-${crypto.randomUUID().slice(0, 8)}`;
    const results = await Promise.all([freshOrganization().createInbox(localPart), freshOrganization().createInbox(localPart)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([taken]);
  });

  it("does not let simultaneous creates pass the creates-per-day limit", async () => {
    const org = freshOrganization();
    const { inboxCreatesPerDay } = env.IDENTITY_LIMITS;
    for (let i = 0; i < inboxCreatesPerDay - 1; i++) await created(org, `registry-cap-${crypto.randomUUID().slice(0, 8)}`);
    const results = await Promise.all([0, 1, 2].map(() => org.createInbox(`registry-cap-${crypto.randomUUID().slice(0, 8)}`)));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await inboxCount(org.organizationId)).toBe(inboxCreatesPerDay);
  });
});
