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
import type { D1Client } from "@effect/sql-d1/D1Client";
import type { SqlClient } from "effect/sql/SqlClient";
import { Effect } from "effect";
import { isReservedName, isValidLocalPart } from "./address.ts";
import {
  PROVISIONING_CALLERS,
  type AddressAvailabilityV1,
  type AddressUnavailableReason,
  PROVISIONING_METHODS,
  type AllowlistEntriesInputV1,
  type CreatedInboxV1,
  type CreatedPrincipalV1,
  type CreatePrincipalInputV1,
  type CredentialListV1,
  type CredentialRefInputV1,
  type CredentialV1,
  type IssueCredentialInputV1,
  type IssuedCredentialV1,
  type ListPrincipalsInputV1,
  type PrincipalListV1,
  type PrincipalRefInputV1,
  type PrincipalV1,
  type RotateCredentialInputV1,
  type RotatedCredentialV1,
  type CreateInboxInputV1,
  type ErrorCode,
  type InboxRefInputV1,
  type InboxStatusV1,
  type IsAddressAvailableInputV1,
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
import {
  addressEverUsed, ControlLayer, createInbox, inboxOwner, pauseInbox, publishInboxQuota, recordAudit, resumeInbox, type AuditRow,
} from "./control.ts";
import type { Env } from "./env.ts";
import { hostLookup, HostLookupFailed } from "./host-lookup.ts";
import { inboxStub, type PolicyActor } from "./inbox-do.ts";
import {
  AllowlistEntriesInputV1 as AllowlistEntriesInput,
  contextFieldsForAudit,
  CreateInboxInputV1 as CreateInboxInput,
  CreatePrincipalInputV1 as CreatePrincipalInput,
  CredentialRefInputV1 as CredentialRefInput,
  IssueCredentialInputV1 as IssueCredentialInput,
  ListPrincipalsInputV1 as ListPrincipalsInput,
  PrincipalRefInputV1 as PrincipalRefInput,
  RotateCredentialInputV1 as RotateCredentialInput,
  decodeStrict,
  InboxRefInputV1 as InboxRefInput,
  IsAddressAvailableInputV1 as IsAddressAvailableInput,
  ListQuarantineInputV1 as ListQuarantineInput,
  ProvisioningContextV1 as ProvisioningContext,
  SetPolicyModeInputV1 as SetPolicyModeInput,
} from "./provisioning-schema.ts";
import * as Principals from "./principals.ts";
import { SWEEP_LOOKBACK_MS } from "./reconcile.ts";
import { normaliseAllowlistEntry } from "./sender-policy.ts";
import { newToken, tokenHash } from "./token.ts";

const DEFAULT_QUARANTINE_PAGE = 50;
const WRITE_ROLES: ReadonlySet<string> = new Set(["owner", "admin"]);

const decodeContext = decodeStrict(ProvisioningContext);

type Failure = { readonly ok: false; readonly error: ProvisioningError };

const fail = (code: ErrorCode, message: string, reason?: ProvisioningError["reason"]): Failure =>
  ({ ok: false, error: reason === undefined ? { code, message } : { code, message, reason } });

/** Same answer for "missing" and "not yours", so callers cannot probe ids. */
const NOT_FOUND = fail("not_found", "inbox not found");

const INBOX_DELETED = fail("invalid_state", "inbox is deleted");

const ADDRESS_MESSAGES: Record<AddressUnavailableReason, string> = {
  invalid: "address is not valid",
  reserved: "address is reserved",
  taken: "address is taken",
};

const PRINCIPAL_NOT_FOUND = fail("not_found", "principal not found");
const PRINCIPAL_DELETED = fail("invalid_state", "principal is deleted");
const CREDENTIAL_NOT_FOUND = fail("not_found", "credential not found");
const CREDENTIAL_NOT_LIVE = fail("invalid_state", "credential is not live");
const CREDENTIALS_AT_LIMIT = fail("limit_reached", "principal has the maximum number of live credentials");

const DAY_MS = 24 * 60 * 60 * 1000;

const LOOKUP_FAILED = fail("unavailable", "address check unavailable; retry");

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
      ? {
        stub: inboxStub(this.env, inboxId),
        quotaRevision: owner.quota_revision,
        status: owner.status,
        deleted: owner.status === "deleted",
      }
      : undefined;
  }

  /**
   * The checks every new address passes (ADR 0001), cheapest first: syntax,
   * reserved names, ever used (taken or tombstoned), then the DNS host check.
   * A failed DNS lookup fails closed: `unavailable`, never "available".
   */
  async #addressVerdict(method: ProvisioningMethodName, localPart: string): Promise<{ readonly reason?: AddressUnavailableReason } | Failure> {
    if (!isValidLocalPart(localPart)) return { reason: "invalid" };
    if (isReservedName(localPart)) return { reason: "reserved" };
    const used = await Effect.runPromise(addressEverUsed(localPart).pipe(Effect.provide(ControlLayer(this.env.CONTROL))));
    if (used) return { reason: "taken" };
    try {
      return await hostLookup(this.env).hasRecords(`${localPart}.${this.env.MAIL_DOMAIN}`) ? { reason: "reserved" } : {};
    } catch (error) {
      if (!(error instanceof HostLookupFailed)) throw error;
      console.error(JSON.stringify({ event: "host_lookup_failed", method, error: error.message }));
      return LOOKUP_FAILED;
    }
  }

  createInbox(ctx: ProvisioningContextV1, input: CreateInboxInputV1): Promise<ProvisioningResult<CreatedInboxV1>> {
    return this.#call("createInbox", ctx, input, decodeStrict(CreateInboxInput), async ({ ctx, input, note, auditRow }) => {
      const localPart = input.localPart.toLowerCase();
      note.details = { localPart };
      const verdict = await this.#addressVerdict("createInbox", localPart);
      if ("ok" in verdict) return verdict;
      if (verdict.reason !== undefined) return fail("address_unavailable", ADDRESS_MESSAGES[verdict.reason], verdict.reason);
      const id = crypto.randomUUID();
      note.target = { type: "inbox", id };
      const created = await Effect.runPromise(
        createInbox({ id, organizationId: ctx.organizationId, localPart }, (at) => auditRow("ok", at)).pipe(
          Effect.map((r) => ({ ok: true as const, ...r, address: `${localPart}@${this.env.MAIL_DOMAIN}` })),
          // A create that raced ours between the check and the batch.
          Effect.catchTag("AddressTaken", () => Effect.succeed(fail("address_unavailable", ADDRESS_MESSAGES.taken, "taken"))),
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

  /** The same checks as `createInbox`, writing nothing but the audit row. */
  isAddressAvailable(ctx: ProvisioningContextV1, input: IsAddressAvailableInputV1): Promise<ProvisioningResult<AddressAvailabilityV1>> {
    return this.#call("isAddressAvailable", ctx, input, decodeStrict(IsAddressAvailableInput), async ({ input, note }) => {
      const localPart = input.localPart.toLowerCase();
      note.details = { localPart };
      const verdict = await this.#addressVerdict("isAddressAvailable", localPart);
      if ("ok" in verdict) return verdict;
      const answer = verdict.reason === undefined ? { available: true } : { available: false, reason: verdict.reason };
      note.details = { localPart, ...answer };
      return { ok: true, ...answer };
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

  /** Counts only, never mail (ADR 0007). A deleted inbox has no status to read. */
  getInboxStatus(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<InboxStatusV1>> {
    return this.#call("getInboxStatus", ctx, input, decodeStrict(InboxRefInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      if (inbox.deleted) return INBOX_DELETED;
      const { delivered, quarantine, overQuota, lastDeliveredAt } = await inbox.stub.status();
      const { messages, bytes } = this.env.INGESTION_LIMITS.quarantineBudget;
      return {
        ok: true,
        delivered: { messages: delivered.messages, bytes: delivered.bytes },
        quarantine: { messages: quarantine.messages, bytes: quarantine.bytes, budget: { messages, bytes } },
        overQuota,
        lastDeliveredAt,
      };
    });
  }

  /** Stops intake only (ADR 0005): `email()` refuses the inbox; agents keep reading and acting. */
  pauseInbox(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("pauseInbox", ctx, input, decodeStrict(InboxRefInput), async ({ ctx, input, note, auditRow }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      if (inbox.status !== "active") return inbox.deleted ? INBOX_DELETED : fail("invalid_state", "inbox is not active");
      const now = Date.now();
      const paused = await Effect.runPromise(
        pauseInbox(input.inboxId, now, auditRow("ok", now)).pipe(Effect.provide(ControlLayer(this.env.CONTROL))),
      );
      if (!paused) return fail("invalid_state", "inbox is not active");
      note.recorded = true;
      return { ok: true };
    });
  }

  /**
   * Lets mail in again and leaves a catch-up start (the pause time minus the
   * sweep window) for the next scheduled sweep, which stores any mail held
   * while paused (ADR 0005).
   */
  resumeInbox(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("resumeInbox", ctx, input, decodeStrict(InboxRefInput), async ({ ctx, input, note, auditRow }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      if (inbox.status !== "paused") return inbox.deleted ? INBOX_DELETED : fail("invalid_state", "inbox is not paused");
      const now = Date.now();
      const resumed = await Effect.runPromise(
        resumeInbox(input.inboxId, now, SWEEP_LOOKBACK_MS, auditRow("ok", now)).pipe(Effect.provide(ControlLayer(this.env.CONTROL))),
      );
      if (!resumed) return fail("invalid_state", "inbox is not paused");
      note.recorded = true;
      return { ok: true };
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

  /** Runs a control-plane query against D1. */
  #control<A, E>(effect: Effect.Effect<A, E, D1Client | SqlClient>): Promise<A> {
    return Effect.runPromise(effect.pipe(Effect.provide(ControlLayer(this.env.CONTROL))));
  }

  async #ownedPrincipal(ctx: ProvisioningContextV1, principalId: string, note: AuditNote) {
    note.target = { type: "principal", id: principalId };
    const principal = await this.#control(Principals.principalById(principalId));
    return principal?.organization_id === ctx.organizationId ? principal : undefined;
  }

  async #ownedCredential(ctx: ProvisioningContextV1, keyId: string, note: AuditNote) {
    note.target = { type: "credential", id: keyId };
    const credential = await this.#control(Principals.credentialByKeyId(keyId));
    return credential?.organization_id === ctx.organizationId ? credential : undefined;
  }

  /** Idempotent per (organization, `requestId`); the limit counts principals not deleted. */
  createPrincipal(ctx: ProvisioningContextV1, input: CreatePrincipalInputV1): Promise<ProvisioningResult<CreatedPrincipalV1>> {
    return this.#call("createPrincipal", ctx, input, decodeStrict(CreatePrincipalInput), async ({ ctx, input, note, auditRow }) => {
      const id = crypto.randomUUID();
      const now = Date.now();
      note.target = { type: "principal", id };
      note.details = { name: input.name, descriptionLength: input.description?.length ?? 0 };
      const { created, principal } = await this.#control(Principals.createPrincipal({
        id,
        organizationId: ctx.organizationId,
        name: input.name,
        description: input.description ?? null,
        requestId: ctx.requestId,
        now,
        limit: this.env.IDENTITY_LIMITS.principalsPerOrganization,
      }, auditRow("ok", now)));
      if (!principal) {
        delete note.target;
        return fail("limit_reached", "organization has the maximum number of principals");
      }
      if (created) note.recorded = true;
      else {
        note.target = { type: "principal", id: principal.id };
        note.details = { ...note.details, retry: true };
      }
      return { ok: true, principal: principalView(principal) };
    });
  }

  listPrincipals(ctx: ProvisioningContextV1, input: ListPrincipalsInputV1): Promise<ProvisioningResult<PrincipalListV1>> {
    return this.#call("listPrincipals", ctx, input, decodeStrict(ListPrincipalsInput), async ({ ctx, input }) => {
      const rows = await this.#control(Principals.listPrincipals(ctx.organizationId, input.includeDeleted ?? false));
      return { ok: true, principals: rows.map(principalView) };
    });
  }

  /** Marks the principal deleted (the row stays for the audit) and revokes its credentials in the same batch (ADR 0006). */
  deletePrincipal(ctx: ProvisioningContextV1, input: PrincipalRefInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("deletePrincipal", ctx, input, decodeStrict(PrincipalRefInput), async ({ ctx, input, note, auditRow }) => {
      const principal = await this.#ownedPrincipal(ctx, input.principalId, note);
      if (!principal) return PRINCIPAL_NOT_FOUND;
      if (principal.deleted_at !== null) return PRINCIPAL_DELETED;
      const credentials = await this.#control(Principals.credentialsOf(principal.id));
      const now = Date.now();
      note.details = { name: principal.name, credentialsRevoked: credentials.filter((c) => c.revoked_at === null).length };
      if (!await this.#control(Principals.deletePrincipal(principal.id, now, auditRow("ok", now)))) {
        delete note.details;
        return PRINCIPAL_DELETED;
      }
      note.recorded = true;
      return { ok: true };
    });
  }

  /** The token is in this reply only; we keep its SHA-256 (ADR 0006). Not idempotent. */
  issueCredential(ctx: ProvisioningContextV1, input: IssueCredentialInputV1): Promise<ProvisioningResult<IssuedCredentialV1>> {
    return this.#call("issueCredential", ctx, input, decodeStrict(IssueCredentialInput), async ({ ctx, input, note, auditRow }) => {
      const { credentialLifetimeDays, liveCredentialsPerPrincipal } = this.env.IDENTITY_LIMITS;
      const ttlDays = input.ttlDays ?? credentialLifetimeDays.default;
      note.target = { type: "principal", id: input.principalId };
      note.details = { ttlDays };
      if (ttlDays > credentialLifetimeDays.max) return fail("invalid_input", `ttlDays is over the maximum of ${credentialLifetimeDays.max}`);
      const principal = await this.#ownedPrincipal(ctx, input.principalId, note);
      if (!principal) return PRINCIPAL_NOT_FOUND;
      if (principal.deleted_at !== null) return PRINCIPAL_DELETED;
      const now = Date.now();
      const { token, credential } = await newCredential(principal.id, input.label ?? null, now, now + ttlDays * DAY_MS);
      note.target = { type: "credential", id: credential.keyId };
      note.details = { principalId: principal.id, expiresAt: credential.expiresAt, ttlDays };
      if (!await this.#control(Principals.issueCredential(credential, liveCredentialsPerPrincipal, auditRow("ok", now)))) {
        note.target = { type: "principal", id: principal.id };
        note.details = { ttlDays };
        const current = await this.#control(Principals.principalById(principal.id));
        return current?.deleted_at === null ? CREDENTIALS_AT_LIMIT : PRINCIPAL_DELETED;
      }
      note.recorded = true;
      return { ok: true, token, credential: credentialView(credential) };
    });
  }

  /**
   * Issues a replacement and shortens the old credential to
   * `min(its expiry, now + overlap)`; both work during the overlap (ADR 0006).
   */
  rotateCredential(ctx: ProvisioningContextV1, input: RotateCredentialInputV1): Promise<ProvisioningResult<RotatedCredentialV1>> {
    return this.#call("rotateCredential", ctx, input, decodeStrict(RotateCredentialInput), async ({ ctx, input, note, auditRow }) => {
      const { credentialLifetimeDays, rotationOverlapSeconds, liveCredentialsPerPrincipal } = this.env.IDENTITY_LIMITS;
      const overlapSeconds = input.overlapSeconds ?? rotationOverlapSeconds.default;
      note.target = { type: "credential", id: input.keyId };
      note.details = { overlapSeconds };
      if (overlapSeconds > rotationOverlapSeconds.max) {
        return fail("invalid_input", `overlapSeconds is over the maximum of ${rotationOverlapSeconds.max}`);
      }
      const old = await this.#ownedCredential(ctx, input.keyId, note);
      if (!old) return CREDENTIAL_NOT_FOUND;
      const now = Date.now();
      if (!Principals.isLive(old, now)) return CREDENTIAL_NOT_LIVE;
      const overlapEnd = now + overlapSeconds * 1000;
      const previousExpiresAt = Math.min(old.expires_at, overlapEnd);
      const { token, credential } = await newCredential(old.principal_id, old.label, now, now + credentialLifetimeDays.default * DAY_MS);
      note.details = {
        principalId: old.principal_id, keyId: credential.keyId, expiresAt: credential.expiresAt, previousExpiresAt, overlapSeconds,
      };
      if (!await this.#control(Principals.rotateCredential(old.key_id, overlapEnd, credential, liveCredentialsPerPrincipal, auditRow("ok", now)))) {
        note.details = { overlapSeconds };
        const current = await this.#control(Principals.credentialByKeyId(old.key_id));
        return current && Principals.isLive(current, now) ? CREDENTIALS_AT_LIMIT : CREDENTIAL_NOT_LIVE;
      }
      note.recorded = true;
      return {
        ok: true,
        token,
        credential: credentialView(credential),
        previous: credentialView({ ...rowView(old), expiresAt: previousExpiresAt }),
      };
    });
  }

  /** Takes effect on the next request: there is no credential cache (ADR 0006). */
  revokeCredential(ctx: ProvisioningContextV1, input: CredentialRefInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("revokeCredential", ctx, input, decodeStrict(CredentialRefInput), async ({ ctx, input, note, auditRow }) => {
      const credential = await this.#ownedCredential(ctx, input.keyId, note);
      if (!credential) return CREDENTIAL_NOT_FOUND;
      const now = Date.now();
      note.details = { principalId: credential.principal_id };
      if (await this.#control(Principals.revokeCredential(credential.key_id, now, auditRow("ok", now)))) note.recorded = true;
      else note.details = { principalId: credential.principal_id, alreadyRevoked: true };
      return { ok: true };
    });
  }

  listCredentials(ctx: ProvisioningContextV1, input: PrincipalRefInputV1): Promise<ProvisioningResult<CredentialListV1>> {
    return this.#call("listCredentials", ctx, input, decodeStrict(PrincipalRefInput), async ({ ctx, input, note }) => {
      const principal = await this.#ownedPrincipal(ctx, input.principalId, note);
      if (!principal) return PRINCIPAL_NOT_FOUND;
      const rows = await this.#control(Principals.credentialsOf(principal.id));
      return { ok: true, credentials: rows.map((row) => credentialView(rowView(row))) };
    });
  }
}

const policyActor = (ctx: ProvisioningContextV1): PolicyActor => ({
  organizationId: ctx.organizationId,
  actorUserId: ctx.actorUserId,
  requestId: ctx.requestId,
});

const principalView = (row: Principals.PrincipalRow): PrincipalV1 => ({
  principalId: row.id,
  name: row.name,
  description: row.description,
  createdAt: row.created_at,
  deletedAt: row.deleted_at,
});

type CredentialFields = Omit<Principals.NewCredential, "hash"> & { readonly revokedAt: number | null; readonly lastUsedAt: number | null };

const rowView = (row: Principals.CredentialRow): CredentialFields => ({
  keyId: row.key_id,
  principalId: row.principal_id,
  label: row.label,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
  lastUsedAt: row.last_used_at,
});

/** Picks the public fields only, so no hash can reach a reply. */
const credentialView = (credential: Omit<CredentialFields, "revokedAt" | "lastUsedAt"> & Partial<CredentialFields>): CredentialV1 => ({
  keyId: credential.keyId,
  principalId: credential.principalId,
  label: credential.label,
  createdAt: credential.createdAt,
  expiresAt: credential.expiresAt,
  revokedAt: credential.revokedAt ?? null,
  lastUsedAt: credential.lastUsedAt ?? null,
});

/** A fresh token and the row to store for it. The token itself is never logged or stored. */
const newCredential = async (principalId: string, label: string | null, createdAt: number, expiresAt: number) => {
  const { token, keyId } = newToken();
  const credential: Principals.NewCredential = { keyId, principalId, hash: await tokenHash(token), label, createdAt, expiresAt };
  return { token, credential };
};
