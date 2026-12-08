/**
 * The live deletion check on a deployed stage (#70, the proof for #58): it
 * creates a test inbox, delivers mail to it, seeds one dead letter and one
 * reconciliation row, deletes the inbox, waits for the purge, and checks that
 * `purgedAt` is set, the purpose is cleared, the R2 prefix is empty, the D1
 * rows are gone and the Durable Object refuses as not provisioned. It then
 * records which field names our console lines carry in Workers Logs, and
 * whether the platform's `$workers.event` (with the envelope sender) rides on
 * them, the question spike 0008 left.
 *
 * Every external system is a port, so `test/deletion-check.test.ts` runs the
 * procedure against a fake stack; `scripts/run-deletion-check.mjs` wires the
 * real ones (a throwaway caller Worker, the agent API, Email Sending, the
 * Workers Logs telemetry API). Plain TypeScript that Node runs by stripping
 * types. What it reports is names, presence, counts and refusal codes: never
 * an address, the inbox id, a token or a log value.
 */
import type { DurableObjectAnswer, Evidence } from "./deletion-check-evidence.ts";

/** The throwaway caller Worker (`scripts/deletion-check-caller.ts`). */
export interface CheckCaller {
  /** One provisioning RPC through the caller's service binding; the provisioning result as returned. */
  rpc(method: string, input: Record<string, unknown>): Promise<unknown>;
  evidence(inboxId: string): Promise<Evidence>;
  /** Writes one dead letter and one reconciliation row for the inbox. */
  seed(inboxId: string): Promise<void>;
}

export interface CheckPorts {
  readonly caller: CheckCaller;
  readonly agent: { listMessages(token: string, inboxId: string): Promise<{ readonly status: number; readonly messages: number }> };
  readonly mail: { send(message: { readonly from: string; readonly to: string; readonly subject: string; readonly body: string }): Promise<void> };
  /** Raw Workers Logs events of the stage's Worker between two times (ms). */
  readonly logs: { events(from: number, to: number): Promise<ReadonlyArray<unknown>> };
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
}

export interface CheckRequest {
  /** The test sender (Email Sending), and the allowlist entry that delivers its mail. */
  readonly sender: string;
  readonly allowlistEntry: string;
  readonly messages: number;
  readonly timing: { readonly pollMs: number; readonly deliveryTimeoutMs: number; readonly purgeTimeoutMs: number };
}

export interface CheckResult {
  readonly name: string;
  readonly pass: boolean;
  /** Counts and codes only. */
  readonly detail: string;
}

export interface CheckReport {
  readonly checks: ReadonlyArray<CheckResult>;
  readonly passed: boolean;
  /** Whole minutes from `deletedAt` to `purgedAt`; null when no purge was seen. */
  readonly minutesToPurge: number | null;
  readonly logs: LogFieldReport;
  /** Cleanup steps that failed, to do by hand. */
  readonly cleanup: ReadonlyArray<string>;
}

/**
 * The defaults: the purge waits 20 minutes for in-flight mail
 * (`IN_FLIGHT_GRACE` in `src/inbox-deletion.ts`), so 90 minutes leaves room
 * for a slow Workflow without waiting forever.
 */
export const DEFAULT_TIMING = { pollMs: 60_000, deliveryTimeoutMs: 10 * 60_000, purgeTimeoutMs: 90 * 60_000 } as const;

const MINUTE = 60_000;
const PURPOSE = "Live deletion check (#70); deleted by the check itself.";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type OkResult = { readonly ok: true } & Record<string, unknown>;

const isOk = (result: unknown): result is OkResult =>
  typeof result === "object" && result !== null && (result as { readonly ok?: unknown }).ok === true;

const errorCode = (result: unknown): string => {
  const error = typeof result === "object" && result !== null ? (result as { readonly error?: { readonly code?: unknown } }).error : undefined;
  return typeof error?.code === "string" ? error.code : "no result";
};

interface InboxView {
  readonly inboxId: string;
  readonly address: string;
  readonly purpose: string | null;
  readonly deletedAt?: number;
  readonly purgedAt?: number;
}

const describeAnswer = (answer: DurableObjectAnswer): string =>
  answer.kind === "serving" ? `served a read (${answer.deliveredMessages} delivered)`
    : answer.kind === "refused" ? `refused: ${answer.code}`
      : `failed: ${answer.error}`;

/** A local part no earlier run has tombstoned: the date and minute, and a random tail. */
const testLocalPart = (now: number) =>
  `deletion-check-${new Date(now).toISOString().slice(0, 16).replace(/\D/g, "")}-${crypto.randomUUID().slice(0, 4)}`;

export const runDeletionCheck = async (request: CheckRequest, ports: CheckPorts): Promise<CheckReport> => {
  const { caller, agent, mail, logs, now, sleep, log } = ports;
  const { pollMs, deliveryTimeoutMs, purgeTimeoutMs } = request.timing;
  const startedAt = now();
  /** Reads until `done` or until `timeoutMs` has passed since `since`, sleeping `pollMs` between reads; the last read. */
  const pollUntil = async <T>(read: () => Promise<T>, done: (value: T) => boolean, since: number, timeoutMs: number): Promise<T> => {
    let value = await read();
    while (!done(value) && now() - since < timeoutMs) {
      await sleep(pollMs);
      value = await read();
    }
    return value;
  };
  const rpc = async (method: string, input: Record<string, unknown>): Promise<OkResult> => {
    const result = await caller.rpc(method, input);
    if (!isOk(result)) throw new Error(`${method} failed: ${errorCode(result)}`);
    return result;
  };

  // Undone last first, whatever happens: revoke the credential, delete the principal, delete the inbox if still live.
  const undo: Array<[string, () => Promise<unknown>]> = [];
  const cleanup = async (): Promise<string[]> => {
    const left: string[] = [];
    for (const [what, run] of undo.reverse()) await run().catch((error: unknown) => void left.push(`${what} (${message(error)})`));
    return left;
  };

  let report: Omit<CheckReport, "cleanup">;
  try {
    const inbox = (await rpc("createInbox", { localPart: testLocalPart(startedAt), purpose: PURPOSE })).inbox as InboxView;
    const { inboxId, address } = inbox;
    let deleted = false;
    undo.push(["delete the test inbox", async () => {
      if (!deleted) await rpc("deleteInbox", { inboxId });
    }]);
    log("1/8 created the test inbox");
    await rpc("addAllowlistEntries", { inboxId, entries: [request.allowlistEntry] });

    const { principalId } = (await rpc("createPrincipal", { name: "deletion-check", description: "Live deletion check (#70)" })).principal as { principalId: string };
    undo.push(["delete the test principal", () => rpc("deletePrincipal", { principalId })]);
    await rpc("setGrant", { principalId, inboxId, scopes: ["read"] });
    const issued = await rpc("issueCredential", { principalId, label: "deletion check", ttlDays: 1 });
    const token = issued.token as string;
    const { keyId } = issued.credential as { keyId: string };
    undo.push(["revoke the test credential", () => rpc("revokeCredential", { keyId })]);
    log("2/8 created a read-only principal with a one-day credential");

    await caller.seed(inboxId);
    log("3/8 seeded one dead letter and one reconciliation row");

    for (let n = 1; n <= request.messages; n++) {
      await mail.send({ from: request.sender, to: address, subject: `Deletion check ${n}`, body: `Test message ${n} of the live deletion check.` });
    }
    const listed = await pollUntil(() => agent.listMessages(token, inboxId), (l) => l.messages >= request.messages, startedAt, deliveryTimeoutMs);
    log(`4/8 sent ${request.messages} messages; the agent API lists ${listed.messages}`);

    const before = await caller.evidence(inboxId);
    const delivered = before.durableObject.kind === "serving" ? before.durableObject.deliveredMessages : 0;
    const checks: CheckResult[] = [
      {
        name: "mail delivered before the delete",
        pass: listed.status === 200 && listed.messages >= request.messages && delivered >= request.messages && before.r2Objects >= request.messages,
        detail: `agent API ${listed.status} with ${listed.messages} messages; Durable Object ${describeAnswer(before.durableObject)}; ${before.r2Objects} R2 objects`,
      },
      {
        name: "dead letter and reconciliation row present before the delete",
        pass: before.deadLetters >= 1 && before.reconciliationRows >= 1,
        detail: `${before.deadLetters} dead letters, ${before.reconciliationRows} reconciliation rows`,
      },
    ];

    const deletedAt = ((await rpc("deleteInbox", { inboxId })).deletedAt as number | undefined) ?? now();
    deleted = true;
    log("5/8 deleted the inbox; waiting for the purge (the Workflow first waits 20 minutes for in-flight mail)");

    const view = await pollUntil(async () => (await rpc("getInbox", { inboxId })).inbox as InboxView, (v) => v.purgedAt !== undefined, deletedAt, purgeTimeoutMs);
    const minutesToPurge = view.purgedAt === undefined ? null : Math.round((view.purgedAt - deletedAt) / MINUTE);
    log(minutesToPurge === null ? `6/8 no purgedAt after ${Math.round(purgeTimeoutMs / MINUTE)} minutes` : `6/8 purgedAt set ${minutesToPurge} minutes after the delete`);

    const after = await caller.evidence(inboxId);
    checks.push(
      {
        name: "purgedAt set",
        pass: minutesToPurge !== null,
        detail: minutesToPurge === null ? `not set ${Math.round((now() - deletedAt) / MINUTE)} minutes after the delete` : `${minutesToPurge} minutes after the delete`,
      },
      { name: "purpose cleared", pass: view.purpose === null, detail: view.purpose === null ? "null" : "still set" },
      { name: "R2 prefix empty", pass: after.r2Objects === 0, detail: `${after.r2Objects} objects under the prefix` },
      { name: "dead letters gone", pass: after.deadLetters === 0, detail: `${after.deadLetters} rows` },
      { name: "reconciliation rows gone", pass: after.reconciliationRows === 0, detail: `${after.reconciliationRows} rows` },
      {
        name: "Durable Object refuses as not provisioned",
        pass: after.durableObject.kind === "refused" && after.durableObject.code === "inbox_not_provisioned",
        detail: describeAnswer(after.durableObject),
      },
    );
    log(`7/8 checked the stores: ${checks.filter((c) => c.pass).length} of ${checks.length} checks pass`);

    const fields = logFieldPresence(await logs.events(startedAt, now()), inboxId);
    const emailLines = fields.ourLines.filter((l) => l.event.startsWith("email."));
    // Without our email lines (or the invocation logs) there is no answer to record, only a classifier or query to fix.
    checks.push({
      name: "Workers Logs hold our email lines and the email invocation logs",
      pass: emailLines.length > 0 && fields.invocationLogs.lines > 0,
      detail: `${fields.eventsRead} events read; ${emailLines.reduce((n, l) => n + l.lines, 0)} of our email lines for the test inbox; ${fields.invocationLogs.lines} email invocation logs`,
    });
    log(`8/8 read Workers Logs: ${fields.eventsRead} events`);
    report = { checks, passed: checks.every((c) => c.pass), minutesToPurge, logs: fields };
  } catch (error) {
    const left = await cleanup();
    throw new Error(left.length ? `${message(error)}. Cleanup failed; still to do by hand: ${left.join("; ")}.` : message(error), { cause: error });
  }
  return { ...report, cleanup: await cleanup() };
};

// ---------------------------------------------------------------------------
// Workers Logs: field names and presence, never values.

/** Whether a field is on every line, on none, or on some; `no lines` when there was nothing to look at. */
export type Presence = "present" | "absent" | "mixed" | "no lines";

export interface OurLineFields {
  /** Our event name, such as `email.accepted`. */
  readonly event: string;
  readonly lines: number;
  /** The platform's `$workers.event` object. */
  readonly workersEvent: Presence;
  /** `$workers.event.mailFrom`. */
  readonly envelopeSender: Presence;
  /** `$workers.event.rcptTo`. */
  readonly envelopeRecipient: Presence;
  /** Every field path seen on the event's lines, sorted. */
  readonly fieldNames: ReadonlyArray<string>;
}

export interface LogFieldReport {
  /** Every event the query returned, ours or not. */
  readonly eventsRead: number;
  /** Our console lines that name the test inbox, by event. */
  readonly ourLines: ReadonlyArray<OurLineFields>;
  /** The platform's own `email` invocation logs in the window: lines without an event of ours that name a recipient. */
  readonly invocationLogs: { readonly lines: number; readonly envelopeSender: Presence };
  /** Paths of our own fields (not `$…`) whose value holds an `@`, on any of our lines. Should be none (ADR 0011). */
  readonly addressesInOurFields: ReadonlyArray<string>;
}

const flatten = (value: unknown, path: string, into: Map<string, unknown>): Map<string, unknown> => {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    for (const [key, inner] of Object.entries(value)) flatten(inner, path ? `${path}.${key}` : key, into);
  } else if (path) {
    into.set(path, value);
  }
  return into;
};

const isPlatformPath = (path: string) => path.startsWith("$");

/** Our event name: a string field named `event` outside the platform's `$…` objects. */
const ourEvent = (fields: Map<string, unknown>): string | undefined => {
  for (const [path, value] of fields) {
    if (!isPlatformPath(path) && (path === "event" || path.endsWith(".event")) && typeof value === "string") return value;
  }
  return undefined;
};

const presence = (count: number, of: number): Presence =>
  of === 0 ? "no lines" : count === 0 ? "absent" : count === of ? "present" : "mixed";

const hasField = (fields: Map<string, unknown>, prefix: string) => [...fields.keys()].some((path) => path === prefix || path.startsWith(`${prefix}.`));

export const logFieldPresence = (events: ReadonlyArray<unknown>, inboxId: string): LogFieldReport => {
  const groups = new Map<string, Array<Map<string, unknown>>>();
  const addressPaths = new Set<string>();
  let invocations = 0;
  let invocationsWithSender = 0;
  for (const event of events) {
    const fields = flatten(event, "", new Map());
    const name = ourEvent(fields);
    if (name === undefined) {
      // Not one of our lines: the platform's own. An email invocation log carries the recipient.
      if (hasField(fields, "$workers.event.rcptTo")) {
        invocations++;
        if (hasField(fields, "$workers.event.mailFrom")) invocationsWithSender++;
      }
      continue;
    }
    for (const [path, value] of fields) if (!isPlatformPath(path) && typeof value === "string" && value.includes("@")) addressPaths.add(path);
    const forInbox = [...fields].some(([path, value]) => !isPlatformPath(path) && value === inboxId);
    if (!forInbox) continue;
    groups.set(name, [...groups.get(name) ?? [], fields]);
  }
  const ourLines = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([event, lines]): OurLineFields => ({
    event,
    lines: lines.length,
    workersEvent: presence(lines.filter((f) => hasField(f, "$workers.event")).length, lines.length),
    envelopeSender: presence(lines.filter((f) => hasField(f, "$workers.event.mailFrom")).length, lines.length),
    envelopeRecipient: presence(lines.filter((f) => hasField(f, "$workers.event.rcptTo")).length, lines.length),
    fieldNames: [...new Set(lines.flatMap((f) => [...f.keys()]))].sort(),
  }));
  return {
    eventsRead: events.length,
    ourLines,
    invocationLogs: { lines: invocations, envelopeSender: presence(invocationsWithSender, invocations) },
    addressesInOurFields: [...addressPaths].sort(),
  };
};

// ---------------------------------------------------------------------------
// The findings section (docs/features/12-retention-and-quotas.md).

export const findingsMarkdown = (report: CheckReport, ranAt: Date): string => {
  const rows = report.checks.map((c) => `| ${c.name} | ${c.pass ? "pass" : "**FAIL**"} | ${c.detail} |`);
  const lines = report.logs.ourLines.map((l) =>
    `| \`${l.event}\` | ${l.lines} | ${l.workersEvent} | ${l.envelopeSender} | ${l.envelopeRecipient} | ${l.fieldNames.map((n) => `\`${n}\``).join(", ")} |`);
  const { invocationLogs, addressesInOurFields } = report.logs;
  return [
    `#### Run of ${ranAt.toISOString().slice(0, 16).replace("T", " ")} UTC: ${report.passed ? "every check passed" : "**checks failed**"}`,
    "",
    "| Check | Result | Detail |",
    "| --- | --- | --- |",
    ...rows,
    "",
    report.minutesToPurge === null ? "No `purgedAt` was seen." : `\`purgedAt\` was set ${report.minutesToPurge} minutes after the delete.`,
    "",
    "**`$workers.event` on our console lines** (Workers Logs telemetry API; field names and presence only):",
    "",
    "| Our event | Lines | `$workers.event` | Envelope sender (`$workers.event.mailFrom`) | Envelope recipient (`$workers.event.rcptTo`) | Field names |",
    "| --- | --- | --- | --- | --- | --- |",
    ...lines.length ? lines : ["| (none found) | 0 | | | | |"],
    "",
    `The platform's \`email\` invocation logs in the window: ${invocationLogs.lines}, envelope sender ${invocationLogs.envelopeSender}.`,
    `Our own fields holding an address: ${addressesInOurFields.length ? addressesInOurFields.map((p) => `\`${p}\``).join(", ") : "none"}.`,
    "",
    report.cleanup.length ? `**Cleanup left to do by hand:** ${report.cleanup.join("; ")}.` : "The test credential was revoked and the test principal deleted.",
    "",
  ].join("\n");
};

// ---------------------------------------------------------------------------
// Access: a minted, expiring token and the throwaway caller Worker.

/**
 * Account permission groups of the check's own token (no zone groups):
 * deploy and delete the caller Worker, look up the control database's id,
 * send the test mail, read Workers Logs. R2 Storage Read is for uploading a
 * Worker that binds the mail bucket; unproven either way, so drop it if the
 * first run shows the upload works without it.
 */
export const CHECK_TOKEN_PERMISSIONS = [
  "Workers Scripts Read", "Workers Scripts Write", "D1 Read", "Workers R2 Storage Read",
  "Email Sending Write", "Workers Observability Read",
] as const;

/** Hours before the check's token expires on its own; the check revokes it sooner. */
export const CHECK_TOKEN_HOURS = 3;

export const CALLER_WORKER_NAME = "bnq-agent-inbox-deletion-check";

export interface CheckAccess {
  mintToken(): Promise<{ readonly id: string; readonly value: string }>;
  revokeToken(id: string): Promise<void>;
  /** Deploys the caller Worker with a fresh probe key; its URL and the key. */
  deployCaller(token: string): Promise<{ readonly url: string; readonly probeKey: string }>;
  deleteCaller(token: string): Promise<void>;
}

/**
 * Mints the token, deploys the caller, runs `check`, then deletes the caller
 * and revokes the token, whatever happened. A teardown failure is logged with
 * what is left to do by hand; the token expires in `CHECK_TOKEN_HOURS` anyway.
 */
export const withCheckAccess = async <T>(
  access: CheckAccess,
  log: (line: string) => void,
  check: (token: string, caller: { readonly url: string; readonly probeKey: string }) => Promise<T>,
): Promise<T> => {
  const token = await access.mintToken();
  log(`minted the check's token ${token.id} (${CHECK_TOKEN_HOURS} h)`);
  try {
    try {
      const caller = await access.deployCaller(token.value);
      log(`deployed the caller Worker ${CALLER_WORKER_NAME}`);
      return await check(token.value, caller);
    } finally {
      await access.deleteCaller(token.value).then(
        () => log(`deleted the caller Worker ${CALLER_WORKER_NAME}`),
        (error: unknown) => log(`could not delete the caller Worker ${CALLER_WORKER_NAME} (${message(error)}); delete it through the API`),
      );
    }
  } finally {
    await access.revokeToken(token.id).then(
      () => log(`revoked the check's token ${token.id}`),
      (error: unknown) => log(`could not revoke the check's token ${token.id} (${message(error)}); revoke it by hand, it expires in ${CHECK_TOKEN_HOURS} h`),
    );
  }
};

/**
 * The caller Worker's Wrangler configuration: the stage's provisioning
 * entrypoint as Banquinha's dashboard binds it (ADR 0004), and read access to
 * its mail bucket, control database and `InboxDO` namespace (the check also
 * seeds two rows). Ids come in at run time; none is committed.
 */
export const callerWranglerConfig = (options: { readonly prefix: string; readonly controlDatabaseId: string; readonly probeKeySha256: string; readonly main: string }) => ({
  name: CALLER_WORKER_NAME,
  main: options.main,
  compatibility_date: "2026-11-25",
  compatibility_flags: ["nodejs_compat"],
  workers_dev: true,
  preview_urls: false,
  services: [{ binding: "PROVISIONING", service: options.prefix, entrypoint: "ProvisioningEntrypoint", props: { caller: "banquinha-dashboard" } }],
  r2_buckets: [{ binding: "MAIL", bucket_name: `${options.prefix}-mail`, jurisdiction: "eu" }],
  d1_databases: [{ binding: "CONTROL", database_name: `${options.prefix}-control`, database_id: options.controlDatabaseId }],
  durable_objects: { bindings: [{ name: "INBOX", class_name: "InboxDO", script_name: options.prefix }] },
  vars: { PROBE_KEY_SHA256: options.probeKeySha256 },
  observability: { enabled: true },
});
