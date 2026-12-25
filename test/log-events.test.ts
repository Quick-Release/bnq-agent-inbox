/**
 * Our log lines (ADR 0011): each is one object at a level, written through
 * `console.error`, `console.warn` or `console.info`, and never carries an
 * e-mail address or a client IP. Captured around the handlers' real paths.
 */
import { createExecutionContext, createMessageBatch, createScheduledController, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import worker from "../src/index.ts";
import { newToken } from "../src/token.ts";
import { actableInbox, sendWith, stateRequest } from "./agent-act-helpers.ts";
import { agent, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";
import { accept, authenticatedMime, captureEnqueuedMail, consume, createAllowlistedInbox, fakeEmail, setHoldMail } from "./mail-test-helpers.ts";
import { callTool } from "./mcp-test-helpers.ts";
import { orgA } from "./provisioning-test-helpers.ts";

type Level = "error" | "warn" | "info";
interface Line {
  readonly level: Level;
  readonly entry: Record<string, unknown> & { readonly event: string };
}

const HOUR_MS = 60 * 60 * 1000;
const EMAIL = /[^\s@"<>]+@[^\s@"<>]+/;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const IPV6 = /\b[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,}\b/i;

let lines: Line[] = [];
let plain: unknown[][] = [];

beforeEach(() => {
  lines = [];
  plain = [];
  for (const level of ["error", "warn", "info"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      expect(args).toHaveLength(1);
      expect(typeof args[0]).toBe("object");
      lines.push({ level, entry: args[0] as Line["entry"] });
    });
  }
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void plain.push(args));
});

afterEach(() => {
  vi.restoreAllMocks();
  expect(plain).toEqual([]);
  for (const { entry } of lines) expectNoPersonalData(entry);
});

/** Every string anywhere in the entry, keys included. */
const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : value !== null && typeof value === "object"
    ? Object.entries(value).flatMap(([key, inner]) => [key, ...strings(inner)])
    : [];

const expectNoPersonalData = (entry: object) => {
  for (const text of strings(entry)) {
    expect(text).not.toMatch(EMAIL);
    expect(text).not.toMatch(IPV4);
    expect(text).not.toMatch(IPV6);
  }
};

const events = (event: string) => lines.filter((line) => line.entry.event === event);

describe("mail log events", () => {
  it("logs accepted mail at info with the inbox, not the recipient", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "log-accepted");
    const to = "log-accepted@example.test";
    const { sent } = await accept(to, authenticatedMime(to, "Hello", "hi"));
    await consume(sent[0]!);

    expect(events("email.accepted")).toEqual([
      { level: "info", entry: { event: "email.accepted", inboxId, r2Key: sent[0]!.r2Key, rawSize: expect.any(Number), ms: expect.any(Number) } },
    ]);
    expect(events("consume.stored")).toMatchObject([{ level: "info", entry: { inboxId, stored: true } }]);
  });

  it("logs a refused unknown address at info with only the reason", async () => {
    const { message, rejected } = fakeEmail("nobody-here@example.test", authenticatedMime("nobody-here@example.test", "Hi", "hi"));
    await worker.email(message, env);
    expect(rejected).toHaveLength(1);
    expect(events("email.rejected")).toEqual([{ level: "info", entry: { event: "email.rejected", reason: "unknown_address" } }]);
  });

  it("logs a rate-limit deferral at warn and a failed R2 write at error, both by inbox", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "log-deferred");
    const to = "log-deferred@example.test";
    const limited: Env = { ...env, INBOX_RATE_LIMIT: { limit: async () => ({ success: false }) } };
    await expect(worker.email(fakeEmail(to, authenticatedMime(to, "Hi", "hi")).message, limited)).rejects.toThrow();
    const failing: Env = {
      ...env,
      MAIL: { put: async () => { throw new Error("R2 unavailable"); } } as unknown as R2Bucket,
    };
    await expect(worker.email(fakeEmail(to, authenticatedMime(to, "Hi", "hi")).message, failing)).rejects.toThrow();

    expect(events("email.deferred")).toEqual([
      { level: "warn", entry: { event: "email.deferred", inboxId, reason: "rate_limit" } },
      {
        level: "error",
        entry: { event: "email.deferred", inboxId, reason: "r2_write", rawSize: expect.any(Number), error: { name: "Error", message: "R2 unavailable" } },
      },
    ]);
  });

  it("logs a held mail at warn with its inbox, or nothing when the recipient is not ours", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "log-held");
    await setHoldMail(true);
    try {
      for (const to of ["log-held@example.test", "nobody-here@example.test"]) {
        await expect(worker.email(fakeEmail(to, authenticatedMime(to, "Hi", "hi")).message, env)).rejects.toThrow("Mail is held");
      }
    } finally {
      await setHoldMail(false);
    }
    expect(events("email.held")).toEqual([
      { level: "warn", entry: { event: "email.held", inboxId } },
      { level: "warn", entry: { event: "email.held" } },
    ]);
  });

  it("logs a dead letter at error with ids and attempts, not the queued message", async () => {
    const inboxId = await createAllowlistedInbox(orgA, "log-dead-letter");
    const to = "log-dead-letter@example.test";
    const pointer = (await accept(to, authenticatedMime(to, "Dead", "hello"))).sent[0]!;
    const batch = createMessageBatch(env.DEAD_LETTER_QUEUE, [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 4, body: pointer }]);
    await worker.queue(batch, env);
    expect(events("dlq.recorded")).toEqual([
      { level: "error", entry: { event: "dlq.recorded", inboxId, r2Key: pointer.r2Key, attempts: 4 } },
    ]);
  });
});

const agentRequest = (path: string, token: string, ip = freshIp()) =>
  new Request(`https://${HOST}${path}`, { headers: { "cf-connecting-ip": ip, authorization: `Bearer ${token}` } }) as Request<
    unknown,
    IncomingRequestCfProperties
  >;
const agentFetch = (path: string, token: string, testEnv: Env = env, ip?: string) =>
  worker.fetch(agentRequest(path, token, ip), testEnv, createExecutionContext());

describe("agent log events", () => {
  it("logs failed authentications at warn, with the key id once the credential is known", async () => {
    const org = freshOrganization();
    const { token, keyId } = await agent(org);
    ok(await org.revokeCredential(keyId));
    expect((await agentFetch("/v1/inboxes", newToken().token)).status).toBe(401);
    expect((await agentFetch("/v1/inboxes", token)).status).toBe(401);
    expect(events("agent_auth_failed")).toEqual([
      { level: "warn", entry: { event: "agent_auth_failed", reason: "unknown" } },
      { level: "warn", entry: { event: "agent_auth_failed", reason: "revoked", keyId } },
    ]);
  });

  it("logs a blocked client at warn, without its IP", async () => {
    const ip = freshIp();
    const blocking: Env = { ...env, AUTH_FAIL_LIMIT: { limit: async () => ({ success: false }) } };
    expect((await agentFetch("/v1/inboxes", newToken().token, blocking, ip)).status).toBe(429);
    expect(events("agent_auth_blocked")).toEqual([{ level: "warn", entry: { event: "agent_auth_blocked", retryAfterSeconds: 60 } }]);
  });

  it("logs a principal over its read budget at warn", async () => {
    const { token, principalId } = await agent(freshOrganization());
    const limited: Env = { ...env, AGENT_READ_LIMIT: { limit: async () => ({ success: false }) } };
    expect((await agentFetch("/v1/inboxes", token, limited)).status).toBe(429);
    expect(events("agent_refused")).toEqual([{ level: "warn", entry: { event: "agent_refused", principalId, kind: "read_rate" } }]);
  });

  it("logs a principal over its daily act budget at warn", async () => {
    const { inbox, actor, messageId } = await actableInbox();
    const none: typeof env = { ...env, AGENT_ACTION_LIMITS: { ...env.AGENT_ACTION_LIMITS, dailyActsPerPrincipal: 0 } };
    const refused = await sendWith(stateRequest({ token: actor.token, inboxId: inbox.id, messageId, state: "processed" }), none);
    expect(refused.status).toBe(429);
    expect(events("agent_refused")).toEqual([
      { level: "warn", entry: { event: "agent_refused", principalId: actor.principalId, kind: "daily_budget" } },
    ]);
  });

  /** An inbox namespace whose every call throws: a defect, not a refusal. */
  const brokenInboxes = (): Env => ({
    ...env,
    INBOX: {
      idFromName: () => ({}),
      get: () => new Proxy({}, { get: () => async () => { throw new TypeError("storage exploded"); } }),
    } as unknown as Env["INBOX"],
  });

  it("logs a defect the HTTP API answers with a 500 at error", async () => {
    const org = freshOrganization();
    const inbox = await newInbox(org);
    const { token, principalId } = await agent(org);
    ok(await org.setGrant(principalId, inbox.id, ["read"]));
    expect((await agentFetch(`/v1/inboxes/${inbox.id}`, token, brokenInboxes())).status).toBe(500);
    expect(events("api.defect")).toEqual([
      { level: "error", entry: { event: "api.defect", surface: "http", error: { name: "TypeError", message: "storage exploded" } } },
    ]);
  });

  it("logs no defect for a path no route matches: the router's 404 is not a server error", async () => {
    const { token } = await agent(freshOrganization());
    for (const path of ["/sitemap.xml", "/v1/nope"]) {
      expect((await worker.fetch(agentRequest(path, token), env, createExecutionContext())).status, path).toBe(404);
    }
    expect(events("api.defect")).toEqual([]);
  });

  it("logs a defect behind an MCP tool call at error", async () => {
    const org = freshOrganization();
    const inbox = await newInbox(org);
    const { token, principalId } = await agent(org);
    ok(await org.setGrant(principalId, inbox.id, ["read"]));
    await worker.fetch(
      callTool("get_inbox", { inboxId: inbox.id }, { token }) as Request<unknown, IncomingRequestCfProperties>,
      brokenInboxes(),
      createExecutionContext(),
    );
    expect(events("api.defect")).toEqual([
      { level: "error", entry: { event: "api.defect", surface: "mcp", error: { name: "TypeError", message: "storage exploded" } } },
    ]);
  });
});

describe("scheduled log events", () => {
  it("logs one scheduled.completed per run, with a count per job and the duration", async () => {
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now() }), env);
    expect(events("scheduled.completed")).toEqual([
      {
        level: "info",
        entry: {
          event: "scheduled.completed",
          jobs: {
            quotaRefresh: 0, reconcile: 0, quarantineExpiry: 0, retention: { delivered: 0, stubs: 0 },
            inboxPruning: { actAudit: 0, readCounters: 0, idempotencyKeys: 0, actBudget: 0, policyChangeActingUsers: 0 },
            controlPlaneRetention: { controlAudit: 0, deadLetters: 0, principals: 0, credentials: 0, orphanedRawMail: 0, removedFeedSubscriptions: 0 },
            abandonCreates: 0, deletionResume: 0, erasureLedger: 0, agentDeletions: 0, feedFetches: 0, attendedAssisted: 0, attendedAlerts: 0,
          },
          durationMs: expect.any(Number),
        },
      },
    ]);
  });

  it("counts each job's work: the sweep's count is the mail it re-enqueued", async () => {
    const to = "log-scheduled-sweep@example.test";
    await createAllowlistedInbox(orgA, "log-scheduled-sweep");
    await accept(to, authenticatedMime(to, "Never consumed", "hi"));
    const { sent, testEnv } = captureEnqueuedMail();
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now() + HOUR_MS + 60_000 }), testEnv);

    const [completed] = events("scheduled.completed");
    expect(sent.length).toBeGreaterThan(0);
    expect(completed?.entry["jobs"]).toMatchObject({ reconcile: sent.length });
  });

  it("logs a failing job at error, counts it as null and still completes the run", async () => {
    const failing: Env = { ...env, CONTROL: { prepare: () => { throw new Error("D1 unavailable"); } } as unknown as D1Database };
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now() }), failing);

    expect(events("feed.enqueue-failed")).toEqual([
      { level: "error", entry: { event: "feed.enqueue-failed", error: { name: "effect/sql/SqlError", message: "Failed to prepare statement" } } },
    ]);
    expect(events("quota.refresh-failed")).toEqual([
      // Effect wraps the D1 failure; only its name and message are logged.
      { level: "error", entry: { event: "quota.refresh-failed", error: { name: "effect/sql/SqlError", message: "Failed to prepare statement" } } },
    ]);
    expect(events("scheduled.completed")).toEqual([
      {
        level: "info",
        entry: {
          event: "scheduled.completed",
          jobs: {
            quotaRefresh: null, reconcile: null, quarantineExpiry: null, retention: null, inboxPruning: null,
            controlPlaneRetention: null, abandonCreates: null, deletionResume: null, erasureLedger: null, agentDeletions: null, feedFetches: null, attendedAssisted: null, attendedAlerts: null,
          },
          durationMs: expect.any(Number),
        },
      },
    ]);
  });
});
