/**
 * Provisioning RPC for Banquinha, reached only through a service binding
 * (ADR 0004). Props name only the calling Worker; the organization and the
 * acting user come from the context argument of every call. The contract is
 * `contract/provisioning.ts`.
 *
 * Helpers are `#private`: TypeScript `private` methods stay callable over RPC
 * (spike 0005), and `#ownedInbox` returns an `InboxDO` stub.
 * Expected failures are returned as values: an error thrown across RPC is
 * logged by the callee runtime as a hung call (spikes 0002 and 0005).
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect } from "effect";
import { isValidLocalPart } from "./address.ts";
import {
  PROVISIONING_CALLERS,
  PROVISIONING_METHODS,
  type AllowlistEntriesInputV1,
  type CreatedInboxV1,
  type CreateInboxInputV1,
  type ErrorCode,
  type InboxRefInputV1,
  type ListQuarantineInputV1,
  type ProvisioningCaller,
  type ProvisioningCallerProps,
  type ProvisioningContextV1,
  type ProvisioningError,
  type ProvisioningMethodName,
  type ProvisioningMethodsV1,
  type ProvisioningResult,
  type QuarantinePageV1,
  type SenderPolicyV1,
  type SetPolicyModeInputV1,
} from "./contract/provisioning.ts";
import { ControlLayer, createInbox, inboxOwner, publishInboxQuota, recordAudit, type AuditRow } from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub, type PolicyActor } from "./inbox-do.ts";
import {
  AllowlistEntriesInputV1 as AllowlistEntriesInput,
  contextFieldsForAudit,
  CreateInboxInputV1 as CreateInboxInput,
  decodeStrict,
  InboxRefInputV1 as InboxRefInput,
  ListQuarantineInputV1 as ListQuarantineInput,
  ProvisioningContextV1 as ProvisioningContext,
  SetPolicyModeInputV1 as SetPolicyModeInput,
} from "./provisioning-schema.ts";
import { normaliseAllowlistEntry } from "./sender-policy.ts";

const DEFAULT_QUARANTINE_PAGE = 50;
const WRITE_ROLES: ReadonlySet<string> = new Set(["owner", "admin"]);

const decodeContext = decodeStrict(ProvisioningContext);

type Failure = { readonly ok: false; readonly error: ProvisioningError };

const fail = (code: ErrorCode, message: string, reason?: ProvisioningError["reason"]): Failure =>
  ({ ok: false, error: reason === undefined ? { code, message } : { code, message, reason } });

/** Same answer for "missing" and "not yours", so callers cannot probe ids. */
const NOT_FOUND = fail("not_found", "inbox not found");

/** What a method tells the audit about its call; set as the call learns it. */
interface AuditNote {
  target?: { readonly type: string; readonly id: string };
  details?: Record<string, unknown>;
  /** Set when the method wrote its own audit row in the batch of its change. */
  recorded?: boolean;
}

interface Call<I> {
  readonly ctx: ProvisioningContextV1;
  readonly input: I;
  readonly note: AuditNote;
  /** The audit row for this call with the given outcome, for a method that writes it in its own batch. */
  readonly auditRow: (outcome: string, at: number) => AuditRow;
}

export class ProvisioningEntrypoint extends WorkerEntrypoint<Env, ProvisioningCallerProps> implements ProvisioningMethodsV1 {
  /** A caller missing from our list is a configuration bug, so it throws (ADR 0004). */
  #caller(): ProvisioningCaller {
    const caller = (this.ctx.props as Partial<ProvisioningCallerProps> | undefined)?.caller;
    if (!PROVISIONING_CALLERS.includes(caller as ProvisioningCaller)) {
      throw new Error(`provisioning caller not allowed: ${JSON.stringify(caller ?? null)}`);
    }
    return caller as ProvisioningCaller;
  }

  /**
   * Every method runs through here: caller, context, role, input, then the
   * method; one `control_audit` row per call whatever the outcome.
   */
  async #call<I, T extends object>(
    method: ProvisioningMethodName,
    rawContext: unknown,
    rawInput: unknown,
    decodeInput: (value: unknown) => I | undefined,
    run: (call: Call<I>) => Promise<ProvisioningResult<T>>,
  ): Promise<ProvisioningResult<T>> {
    const caller = this.#caller();
    const ctx = decodeContext(rawContext);
    const note: AuditNote = {};
    const auditRow = (outcome: string, at: number): AuditRow => {
      const fields = ctx ?? contextFieldsForAudit(rawContext);
      return {
        at,
        organizationId: fields.organizationId,
        actorUserId: fields.actorUserId,
        actorRole: fields.actorRole,
        impersonating: fields.impersonating,
        caller,
        requestId: fields.requestId,
        traceId: fields.traceId ?? null,
        correlationId: fields.correlationId ?? null,
        method,
        targetType: note.target?.type ?? null,
        targetId: note.target?.id ?? null,
        outcome,
        details: note.details ?? null,
      };
    };
    const result = await this.#decideAndRun(method, ctx, rawInput, decodeInput, note, auditRow, run);
    if (!note.recorded) {
      const row = auditRow(result.ok ? "ok" : result.error.code, Date.now());
      try {
        await Effect.runPromise(recordAudit(row).pipe(Effect.provide(ControlLayer(this.env.CONTROL))));
      } catch (error) {
        console.error(JSON.stringify({ event: "control_audit_failed", method, outcome: row.outcome, error: String(error) }));
      }
    }
    return result;
  }

  async #decideAndRun<I, T extends object>(
    method: ProvisioningMethodName,
    ctx: ProvisioningContextV1 | undefined,
    rawInput: unknown,
    decodeInput: (value: unknown) => I | undefined,
    note: AuditNote,
    auditRow: Call<I>["auditRow"],
    run: (call: Call<I>) => Promise<ProvisioningResult<T>>,
  ): Promise<ProvisioningResult<T>> {
    if (!ctx) {
      note.details = { invalid: "context" };
      return fail("invalid_input", "invalid provisioning context");
    }
    if (PROVISIONING_METHODS[method] === "write" && (!WRITE_ROLES.has(ctx.actorRole) || ctx.impersonating)) {
      return fail("forbidden", ctx.impersonating ? "impersonated sessions cannot make changes" : "role cannot make changes");
    }
    const input = decodeInput(rawInput);
    if (input === undefined) {
      note.details = { invalid: "input" };
      return fail("invalid_input", "invalid input");
    }
    try {
      return await run({ ctx, input, note, auditRow });
    } catch (error) {
      console.error(JSON.stringify({ event: "provisioning_failed", method, error: String(error) }));
      return fail("unavailable", "temporarily unavailable; retry");
    }
  }

  async #ownedInbox(ctx: ProvisioningContextV1, inboxId: string, note: AuditNote) {
    note.target = { type: "inbox", id: inboxId };
    const owner = await Effect.runPromise(inboxOwner(inboxId).pipe(Effect.provide(ControlLayer(this.env.CONTROL))));
    return owner?.organization_id === ctx.organizationId
      ? { stub: inboxStub(this.env, inboxId), quotaRevision: owner.quota_revision }
      : undefined;
  }

  createInbox(ctx: ProvisioningContextV1, input: CreateInboxInputV1): Promise<ProvisioningResult<CreatedInboxV1>> {
    return this.#call("createInbox", ctx, input, decodeStrict(CreateInboxInput), async ({ ctx, input, note, auditRow }) => {
      const localPart = input.localPart.toLowerCase();
      note.details = { localPart };
      if (!isValidLocalPart(localPart)) return fail("address_unavailable", "address is not valid", "invalid");
      const id = crypto.randomUUID();
      note.target = { type: "inbox", id };
      const created = await Effect.runPromise(
        createInbox({ id, organizationId: ctx.organizationId, localPart }, (at) => auditRow("ok", at)).pipe(
          Effect.map((r) => ({ ok: true as const, ...r, address: `${localPart}@${this.env.MAIL_DOMAIN}` })),
          Effect.catchTag("AddressTaken", () => Effect.succeed(fail("address_unavailable", "address is taken", "taken"))),
          Effect.provide(ControlLayer(this.env.CONTROL)),
        ),
      );
      if (!created.ok) {
        delete note.target;
        return created;
      }
      // The Durable Object refuses every call until it is initialised (ADR
      // 0005). A failure here throws, so the call returns `unavailable` and is
      // audited again with that outcome after the batch's `ok` row.
      await inboxStub(this.env, id).initialise();
      note.recorded = true;
      return created;
    });
  }

  getSenderPolicy(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<SenderPolicyV1>> {
    return this.#call("getSenderPolicy", ctx, input, decodeStrict(InboxRefInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      return inbox ? { ok: true, ...await inbox.stub.getSenderPolicy() } : NOT_FOUND;
    });
  }

  listQuarantine(ctx: ProvisioningContextV1, input: ListQuarantineInputV1): Promise<ProvisioningResult<QuarantinePageV1>> {
    return this.#call("listQuarantine", ctx, input, decodeStrict(ListQuarantineInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      const limit = input.limit ?? DEFAULT_QUARANTINE_PAGE;
      note.details = { limit };
      return { ok: true, ...await inbox.stub.listQuarantine(limit, input.cursor) };
    });
  }

  setPolicyMode(ctx: ProvisioningContextV1, input: SetPolicyModeInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("setPolicyMode", ctx, input, decodeStrict(SetPolicyModeInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      note.details = { mode: input.mode };
      const quota = await inbox.stub.setPolicyMode(input.mode, policyActor(ctx), this.env.INGESTION_LIMITS.storageQuota);
      await publishInboxQuota(this.env.CONTROL, input.inboxId, inbox.quotaRevision, quota);
      return { ok: true };
    });
  }

  #changeAllowlist(method: "addAllowlistEntries" | "removeAllowlistEntries", rawContext: unknown, rawInput: unknown) {
    return this.#call(method, rawContext, rawInput, decodeStrict(AllowlistEntriesInput), async ({ ctx, input, note }): Promise<ProvisioningResult<{}>> => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      // Entries are sender addresses: the audit keeps how many, not which.
      note.details = { entries: input.entries.length };
      const normalised: string[] = [];
      for (const raw of input.entries) {
        const entry = normaliseAllowlistEntry(raw);
        if (entry === undefined) return fail("invalid_input", "invalid allowlist entry");
        normalised.push(entry);
      }
      const change = method === "addAllowlistEntries" ? "add" : "remove";
      const quota = await inbox.stub.changeAllowlist(change, normalised, policyActor(ctx), this.env.INGESTION_LIMITS.storageQuota);
      await publishInboxQuota(this.env.CONTROL, input.inboxId, inbox.quotaRevision, quota);
      return { ok: true };
    });
  }

  addAllowlistEntries(ctx: ProvisioningContextV1, input: AllowlistEntriesInputV1): Promise<ProvisioningResult<{}>> {
    return this.#changeAllowlist("addAllowlistEntries", ctx, input);
  }

  removeAllowlistEntries(ctx: ProvisioningContextV1, input: AllowlistEntriesInputV1): Promise<ProvisioningResult<{}>> {
    return this.#changeAllowlist("removeAllowlistEntries", ctx, input);
  }
}

const policyActor = (ctx: ProvisioningContextV1): PolicyActor => ({
  organizationId: ctx.organizationId,
  actorUserId: ctx.actorUserId,
  requestId: ctx.requestId,
});
