/**
 * The live deletion check's procedure (#70), run against an in-memory fake
 * of the stack: what it checks, what it records, and that it always cleans
 * up. The real ports are wired in `scripts/run-deletion-check.mjs`.
 */
import { describe, expect, it } from "vitest";
import {
  callerWranglerConfig, findingsMarkdown, logFieldPresence, runDeletionCheck, withCheckAccess,
  type CheckAccess, type CheckPorts, type CheckRequest,
} from "../scripts/deletion-check.ts";
import type { Evidence } from "../scripts/deletion-check-evidence.ts";

const MINUTE = 60_000;
const INBOX_ID = "0193a9b6-6f00-7000-8000-00000000aaaa";
const SENDER = "test@send.quickcloud.dev";

const request: CheckRequest = {
  sender: SENDER,
  allowlistEntry: "send.quickcloud.dev",
  messages: 2,
  timing: { pollMs: MINUTE, deliveryTimeoutMs: 10 * MINUTE, purgeTimeoutMs: 90 * MINUTE },
};

/** Workers Logs events as the telemetry query API returns them, for one accepted mail. */
const emailLines = (withWorkersEvent: boolean) => [
  {
    $metadata: { id: "1", type: "cf-worker", service: "bnq-agent-inbox-skeleton" },
    ...withWorkersEvent ? { $workers: { eventType: "email", outcome: "ok", event: { mailFrom: SENDER, rcptTo: `deletion-check@quickcloud.dev`, rawSize: 321 } } } : {},
    source: { event: "email.accepted", inboxId: INBOX_ID, rawSize: 321 },
  },
  {
    $metadata: { id: "2", type: "cf-worker-event", service: "bnq-agent-inbox-skeleton" },
    $workers: { eventType: "email", outcome: "ok", event: { mailFrom: SENDER, rcptTo: `deletion-check@quickcloud.dev`, rawSize: 321 } },
  },
  // Another inbox's line, and a line that is not ours to judge.
  { $metadata: { id: "3", type: "cf-worker" }, source: { event: "email.accepted", inboxId: "another" } },
  { $metadata: { id: "4", type: "cf-worker" }, source: { event: "consume.stored", inboxId: INBOX_ID } },
];

interface FakeOptions {
  /** How long after the delete the purge finishes; never when undefined. */
  readonly purgeAfterMs?: number;
  /** Objects the purge leaves under the prefix. */
  readonly leftoverObjects?: number;
  readonly failOn?: string;
  readonly logEvents?: ReadonlyArray<unknown>;
}

/** A stack that stores mail at once and purges a deleted inbox after `purgeAfterMs`. */
const fakeStack = (options: FakeOptions = {}) => {
  let now = Date.UTC(2026, 11, 9, 10, 0);
  const calls: string[] = [];
  const sentTo: string[] = [];
  const state = { delivered: 0, deadLetters: 0, reconciliation: 0, deletedAt: undefined as number | undefined, purged: false, revoked: false, principalDeleted: false };
  const purgeDue = () => {
    if (state.deletedAt === undefined || state.purged || options.purgeAfterMs === undefined) return;
    if (now < state.deletedAt + options.purgeAfterMs) return;
    state.purged = true;
    state.deadLetters = 0;
    state.reconciliation = 0;
  };
  const inboxView = () => ({
    inboxId: INBOX_ID,
    address: "deletion-check-x@quickcloud.dev",
    purpose: state.purged ? null : "Live deletion check (#70)",
    status: state.deletedAt === undefined ? "active" : "deleted",
    createdAt: 0,
    retentionDays: 90,
    ...state.deletedAt === undefined ? {} : { deletedAt: state.deletedAt },
    ...state.purged ? { purgedAt: state.deletedAt! + options.purgeAfterMs! } : {},
  });
  const answers: Record<string, () => unknown> = {
    createInbox: () => ({ ok: true, inbox: inboxView() }),
    addAllowlistEntries: () => ({ ok: true }),
    createPrincipal: () => ({ ok: true, principal: { principalId: "p-1" } }),
    setGrant: () => ({ ok: true }),
    issueCredential: () => ({ ok: true, token: "secret-token", credential: { keyId: "k-1" } }),
    deleteInbox: () => {
      state.deletedAt = now;
      return { ok: true, inboxId: INBOX_ID, deletedAt: now };
    },
    getInbox: () => (purgeDue(), { ok: true, inbox: inboxView() }),
    revokeCredential: () => ((state.revoked = true), { ok: true }),
    deletePrincipal: () => ((state.principalDeleted = true), { ok: true }),
  };
  const ports: CheckPorts = {
    caller: {
      rpc: async (method) => {
        calls.push(method);
        if (method === options.failOn) return { ok: false, error: { code: "internal", message: "boom" } };
        const answer = answers[method];
        if (!answer) throw new Error(`unexpected ${method}`);
        return answer();
      },
      evidence: async (): Promise<Evidence> => {
        purgeDue();
        return state.purged
          ? { r2Objects: options.leftoverObjects ?? 0, deadLetters: 0, reconciliationRows: 0, durableObject: { kind: "refused", code: "inbox_not_provisioned" } }
          : {
            r2Objects: state.delivered * 2,
            deadLetters: state.deadLetters,
            reconciliationRows: state.reconciliation,
            durableObject: state.deletedAt === undefined ? { kind: "serving", deliveredMessages: state.delivered } : { kind: "refused", code: "inbox_deleting" },
          };
      },
      seed: async () => {
        state.deadLetters++;
        state.reconciliation++;
      },
    },
    agent: {
      listMessages: async (token) => ({ status: token === "secret-token" && !state.revoked ? 200 : 401, messages: state.delivered }),
    },
    mail: {
      send: async ({ to }) => {
        sentTo.push(to);
        state.delivered++;
      },
    },
    logs: { events: async () => options.logEvents ?? emailLines(true) },
    now: () => now,
    sleep: async (ms) => void (now += ms),
    log: () => {},
  };
  return { ports, state, calls, sentTo };
};

describe("runDeletionCheck", () => {
  it("passes every check when the purge removes everything, and revokes its credential and principal", async () => {
    const { ports, state, sentTo } = fakeStack({ purgeAfterMs: 25 * MINUTE });
    const report = await runDeletionCheck(request, ports);

    expect(sentTo).toEqual(["deletion-check-x@quickcloud.dev", "deletion-check-x@quickcloud.dev"]);

    expect(report.checks.map(({ name, pass }) => [name, pass])).toEqual([
      ["mail delivered before the delete", true],
      ["dead letter and reconciliation row present before the delete", true],
      ["purgedAt set", true],
      ["purpose cleared", true],
      ["R2 prefix empty", true],
      ["dead letters gone", true],
      ["reconciliation rows gone", true],
      ["Durable Object refuses as not provisioned", true],
      ["Workers Logs hold our email lines and the email invocation logs", true],
    ]);
    expect(report.passed).toBe(true);
    expect(report.minutesToPurge).toBe(25);
    expect(report.cleanup).toEqual([]);
    expect(state).toMatchObject({ revoked: true, principalDeleted: true });
  });

  it("fails the purge check and still reports what is left when no purge comes before the timeout", async () => {
    const { ports, state } = fakeStack({});
    const report = await runDeletionCheck(request, ports);

    expect(report.passed).toBe(false);
    expect(report.minutesToPurge).toBeNull();
    const failed = report.checks.filter(({ pass }) => !pass).map(({ name }) => name);
    expect(failed).toEqual(["purgedAt set", "purpose cleared", "R2 prefix empty", "dead letters gone", "reconciliation rows gone", "Durable Object refuses as not provisioned"]);
    expect(report.checks.find(({ name }) => name === "Durable Object refuses as not provisioned")!.detail).toContain("inbox_deleting");
    expect(state).toMatchObject({ revoked: true, principalDeleted: true });
  });

  it("fails rather than answers the log question when Workers Logs hold none of our email lines", async () => {
    const report = await runDeletionCheck(request, fakeStack({ purgeAfterMs: 20 * MINUTE, logEvents: [] }).ports);
    expect(report.passed).toBe(false);
    expect(report.checks.filter(({ pass }) => !pass)).toEqual([{
      name: "Workers Logs hold our email lines and the email invocation logs",
      pass: false,
      detail: "0 events read; 0 of our email lines for the test inbox; 0 email invocation logs",
    }]);
    expect(report.logs.invocationLogs).toEqual({ lines: 0, envelopeSender: "no lines" });
  });

  it("names the store that kept data after the purge", async () => {
    const { ports } = fakeStack({ purgeAfterMs: 20 * MINUTE, leftoverObjects: 3 });
    const report = await runDeletionCheck(request, ports);
    expect(report.checks.filter(({ pass }) => !pass)).toEqual([{ name: "R2 prefix empty", pass: false, detail: "3 objects under the prefix" }]);
  });

  it("deletes the test inbox and revokes the credential when a step fails, and says what failed", async () => {
    const { ports, state, calls } = fakeStack({ purgeAfterMs: 20 * MINUTE, failOn: "setGrant" });
    await expect(runDeletionCheck(request, ports)).rejects.toThrow("setGrant failed: internal");
    // No credential was issued yet: only the principal and the inbox to undo.
    expect(calls.slice(-2)).toEqual(["deletePrincipal", "deleteInbox"]);
    expect(state).toMatchObject({ principalDeleted: true });
    expect(state.deletedAt).toBeDefined();
  });

  it("records whether the platform's email event and its envelope sender ride on our console lines", async () => {
    const withEvent = await runDeletionCheck(request, fakeStack({ purgeAfterMs: 20 * MINUTE }).ports);
    expect(withEvent.logs.ourLines).toEqual([{
      event: "consume.stored",
      lines: 1,
      workersEvent: "absent",
      envelopeSender: "absent",
      envelopeRecipient: "absent",
      fieldNames: ["$metadata.id", "$metadata.type", "source.event", "source.inboxId"],
    }, {
      event: "email.accepted",
      lines: 1,
      workersEvent: "present",
      envelopeSender: "present",
      envelopeRecipient: "present",
      fieldNames: ["$metadata.id", "$metadata.service", "$metadata.type", "$workers.event.mailFrom", "$workers.event.rawSize", "$workers.event.rcptTo",
        "$workers.eventType", "$workers.outcome", "source.event", "source.inboxId", "source.rawSize"],
    }]);
    expect(withEvent.logs.invocationLogs).toEqual({ lines: 1, envelopeSender: "present" });
    expect(withEvent.logs.addressesInOurFields).toEqual([]);

    const without = await runDeletionCheck(request, fakeStack({ purgeAfterMs: 20 * MINUTE, logEvents: emailLines(false) }).ports);
    expect(without.logs.ourLines.find((l) => l.event === "email.accepted")).toMatchObject({ workersEvent: "absent", envelopeSender: "absent" });
  });
});

describe("logFieldPresence", () => {
  it("flags our own fields that hold an address, by name", () => {
    const report = logFieldPresence([{ $metadata: { type: "cf-worker" }, source: { event: "email.rejected", inboxId: INBOX_ID, to: "someone@example.com" } }], INBOX_ID);
    expect(report.addressesInOurFields).toEqual(["source.to"]);
  });

  it("calls a field mixed when only some lines of an event carry it", () => {
    const [carrying] = emailLines(true);
    const [bare] = emailLines(false);
    expect(logFieldPresence([carrying, bare], INBOX_ID).ourLines[0]).toMatchObject({ lines: 2, workersEvent: "mixed", envelopeSender: "mixed" });
  });
});

describe("findingsMarkdown", () => {
  it("records names, presence and counts, never the inbox, the token or an address", async () => {
    const report = await runDeletionCheck(request, fakeStack({ purgeAfterMs: 25 * MINUTE }).ports);
    const markdown = findingsMarkdown(report, new Date(Date.UTC(2026, 11, 9, 11, 0)));
    expect(markdown).toContain("| purgedAt set | pass |");
    expect(markdown).toContain("`$workers.event.mailFrom`");
    expect(markdown).toContain("2026-12-09");
    for (const value of [INBOX_ID, SENDER, "quickcloud.dev", "secret-token", "k-1", "p-1"]) expect(markdown).not.toContain(value);
  });
});

describe("callerWranglerConfig", () => {
  it("binds the stage's provisioning entrypoint as the dashboard, and its EU mail bucket, control database and InboxDO", () => {
    const config = callerWranglerConfig({ prefix: "bnq-agent-inbox-skeleton", controlDatabaseId: "db-1", probeKeySha256: "ab", main: "/x/caller.ts" });
    expect(config).toMatchObject({
      name: "bnq-agent-inbox-deletion-check",
      services: [{ binding: "PROVISIONING", service: "bnq-agent-inbox-skeleton", entrypoint: "ProvisioningEntrypoint", props: { caller: "banquinha-dashboard" } }],
      r2_buckets: [{ binding: "MAIL", bucket_name: "bnq-agent-inbox-skeleton-mail", jurisdiction: "eu" }],
      d1_databases: [{ binding: "CONTROL", database_id: "db-1" }],
      durable_objects: { bindings: [{ name: "INBOX", class_name: "InboxDO", script_name: "bnq-agent-inbox-skeleton" }] },
      vars: { PROBE_KEY_SHA256: "ab" },
    });
  });
});

describe("withCheckAccess", () => {
  const access = (failDeploy = false) => {
    const done: string[] = [];
    const port: CheckAccess = {
      mintToken: async () => (done.push("mint"), { id: "t-1", value: "v" }),
      deployCaller: async () => {
        done.push("deploy");
        if (failDeploy) throw new Error("deploy failed");
        return { url: "https://caller.example", probeKey: "k" };
      },
      deleteCaller: async () => void done.push("delete caller"),
      revokeToken: async (id) => void done.push(`revoke ${id}`),
    };
    return { port, done };
  };

  it("deletes the caller and revokes the token after the check, even when it throws", async () => {
    const { port, done } = access();
    await expect(withCheckAccess(port, () => {}, async () => {
      done.push("check");
      throw new Error("check failed");
    })).rejects.toThrow("check failed");
    expect(done).toEqual(["mint", "deploy", "check", "delete caller", "revoke t-1"]);
  });

  it("revokes the token when the caller never deployed", async () => {
    const { port, done } = access(true);
    await expect(withCheckAccess(port, () => {}, async () => "never")).rejects.toThrow("deploy failed");
    expect(done).toEqual(["mint", "deploy", "delete caller", "revoke t-1"]);
  });
});
