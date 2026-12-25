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
import { isOwnDomainContactName, isReservedName, isValidLocalPart } from "./address.ts";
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
  type GrantListV1,
  type GrantRefInputV1,
  type GrantResultV1,
  type GrantScopeV1,
  type GrantV1,
  type ListCredentialsInputV1,
  type ListGrantsInputV1,
  type SetGrantInputV1,
  type IssueCredentialInputV1,
  type IssuedCredentialV1,
  type ListPrincipalsInputV1,
  type PrincipalListV1,
  type PrincipalRefInputV1,
  type PrincipalV1,
  type RotateCredentialInputV1,
  type RotatedCredentialV1,
  type CreateInboxInputV1,
  type DeletedInboxV1,
  type ErrorCode,
  type InboxListV1,
  type InboxResultV1,
  type InboxViewV1,
  type ListInboxesInputV1,
  type ListMailDomainsInputV1,
  type MailDomainListV1,
  type MailDomainRecipientV1,
  type PolicyModeV1,
  type UpdateInboxInputV1,
  type InboxRefInputV1,
  type InboxStatusV1,
  type IsAddressAvailableInputV1,
  type InboxActivityPageV1,
  type ActorRole,
  type AuditValueV1,
  type ControlAuditEntryV1,
  type ControlAuditPageV1,
  type ListControlAuditInputV1,
  type GetInboxUsageInputV1,
  type InboxUsageV1,
  type ListInboxActivityInputV1,
  type ListQuarantineInputV1,
  type FindMessagesInputV1,
  type FoundMessagesPageV1,
  type EraseMessagesInputV1,
  type ErasedMessagesV1,
  type RestoreMessagesInputV1,
  type RestoredMessagesV1,
  type AddFeedSubscriptionInputV1,
  type FeedSubscriptionListV1,
  type FeedSubscriptionRefInputV1,
  type FeedSubscriptionResultV1,
  type FeedSubscriptionV1,
  type AnswerAttendedMessageInputV1,
  type AnsweredMessageV1,
  type AttendedFileContentV1,
  type AttendedInboxListV1,
  type AttendedMessagePageV1,
  type AttendedMessageRefInputV1,
  type AttendedMessageResultV1,
  type ListAttendedInboxesInputV1,
  type ListAttendedMessagesInputV1,
  type OpenAttendedFileInputV1,
  type RecordPrivacyRequestInputV1,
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
  addressEverUsed, attendedInboxes, claimInbox, ControlLayer, deleteInbox, inboxById, inboxByRequest, inboxOwner, listControlAudit, listInboxes, markInboxProvisioned,
  pauseInbox, publishInboxQuota, recordAudit, resumeInbox, updateInbox, type AttendedInbox, type AuditRow, type ControlAuditRow, type InboxRow,
} from "./control.ts";
import { recordProof, sendAnswer } from "./attended-desk.ts";
import { messageView, summaryView } from "./attended-mail.ts";
import { cleanFilename } from "./display.ts";
import type { Env, RetentionLimits } from "./env.ts";
import { recordErasures } from "./erasure-ledger.ts";
import {
  addSubscription, customMailDomains, inboxSubscriptions, removeSubscription, subscriptionByRequest, subscriptionOf, type FeedSubscriptionRow,
} from "./feed-subscriptions.ts";
import { checkFeedUrl, auditableUrl, type FeedUrlRefusal } from "./feed-url.ts";
import type { PolicyEntryRef } from "./inbox-erasure.ts";
import { hostLookup, HostLookupFailed } from "./host-lookup.ts";
import { purgeInboxObject, startInboxDeletion } from "./inbox-deletion.ts";
import { MAX_USAGE_DAYS, usageRange } from "./inbox-audit.ts";
import { log, loggedError } from "./log.ts";
import { customRecipientApproved, organizationMailDomain, organizationMailDomainRecipients } from "./mail-domains.ts";
import { inboxStub, type PolicyActor } from "./inbox-do.ts";
import {
  AllowlistEntriesInputV1 as AllowlistEntriesInput,
  contextFieldsForAudit,
  CreateInboxInputV1 as CreateInboxInput,
  CreatePrincipalInputV1 as CreatePrincipalInput,
  CredentialRefInputV1 as CredentialRefInput,
  GrantRefInputV1 as GrantRefInput,
  ListCredentialsInputV1 as ListCredentialsInput,
  ListGrantsInputV1 as ListGrantsInput,
  SetGrantInputV1 as SetGrantInput,
  IssueCredentialInputV1 as IssueCredentialInput,
  ListPrincipalsInputV1 as ListPrincipalsInput,
  PrincipalRefInputV1 as PrincipalRefInput,
  RotateCredentialInputV1 as RotateCredentialInput,
  decodeStrict,
  ERASE_BATCH,
  InboxRefInputV1 as InboxRefInput,
  IsAddressAvailableInputV1 as IsAddressAvailableInput,
  ListInboxActivityInputV1 as ListInboxActivityInput,
  ListControlAuditInputV1 as ListControlAuditInput,
  GetInboxUsageInputV1 as GetInboxUsageInput,
  ListInboxesInputV1 as ListInboxesInput,
  ListMailDomainsInputV1 as ListMailDomainsInput,
  UpdateInboxInputV1 as UpdateInboxInput,
  ListQuarantineInputV1 as ListQuarantineInput,
  FindMessagesInputV1 as FindMessagesInput,
  EraseMessagesInputV1 as EraseMessagesInput,
  RestoreMessagesInputV1 as RestoreMessagesInput,
  AddFeedSubscriptionInputV1 as AddFeedSubscriptionInput,
  FeedSubscriptionRefInputV1 as FeedSubscriptionRefInput,
  AnswerAttendedMessageInputV1 as AnswerAttendedMessageInput,
  AttendedMessageRefInputV1 as AttendedMessageRefInput,
  ListAttendedInboxesInputV1 as ListAttendedInboxesInput,
  ListAttendedMessagesInputV1 as ListAttendedMessagesInput,
  OpenAttendedFileInputV1 as OpenAttendedFileInput,
  RecordPrivacyRequestInputV1 as RecordPrivacyRequestInput,
  ProvisioningContextV1 as ProvisioningContext,
  SetPolicyModeInputV1 as SetPolicyModeInput,
} from "./provisioning-schema.ts";
import * as Grants from "./grants.ts";
import * as Principals from "./principals.ts";
import { cleanPurpose, purposeLength } from "./purpose.ts";
import { SWEEP_LOOKBACK_MS } from "./reconcile.ts";
import { normaliseAllowlistEntry } from "./sender-policy.ts";
import { newToken, tokenHash } from "./token.ts";
import { DAY_MS } from "./time.ts";
import { STAGE_HOSTNAMES } from "../stages.ts";

const DEFAULT_QUARANTINE_PAGE = 50;
/** The default page of every listing: inboxes, principals, credentials and grants. */
const DEFAULT_PAGE = 50;
const WRITE_ROLES: ReadonlySet<string> = new Set(["owner", "admin"]);

const decodeContext = decodeStrict(ProvisioningContext);

type Failure = { readonly ok: false; readonly error: ProvisioningError };

const fail = (code: ErrorCode, message: string, reason?: ProvisioningError["reason"]): Failure =>
  ({ ok: false, error: reason === undefined ? { code, message } : { code, message, reason } });

/** Same answer for "missing" and "not yours", so callers cannot probe ids. */
const NOT_FOUND = fail("not_found", "inbox not found");

const INBOX_DELETED = fail("invalid_state", "inbox is deleted");

/** A create retry for an inbox the scheduled run abandoned (ADR 0005): its address is a tombstone now. */
const CREATE_ABANDONED = fail("invalid_state", "this create was abandoned and its address can no longer be used");

const INVALID_PURPOSE = fail("invalid_input", "purpose must be 1 to 500 characters after clean-up");

/** A retention period within the configured bounds (ADR 0010), or the failure to return. */
const checkRetentionDays = (days: number, bounds: RetentionLimits["mailRetentionDays"]): Failure | undefined =>
  days < bounds.min || days > bounds.max ? fail("invalid_input", `retentionDays must be ${bounds.min} to ${bounds.max}`) : undefined;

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


const MESSAGE_NOT_FOUND = fail("not_found", "message not found");
/** Public addresses people rely on: only an operator stops one (ADR 0019). */
const ATTENDED_IS_OPERATORS = fail("invalid_state", "an attended inbox can only be paused or deleted by an operator");
const ATTENDED_TAKES_NO_GRANTS = fail("invalid_state", "an attended inbox takes no agent grants");

const LOOKUP_FAILED = fail("unavailable", "address check unavailable; retry");

const FEED_URL_MESSAGES: Record<FeedUrlRefusal, string> = {
  malformed: "feed URL is not a valid URL",
  length: "feed URL is too long",
  scheme: "feed URL must use https",
  userinfo: "feed URL may not hold a user name or password",
  port: "feed URL must use the default port",
  ip_address: "feed URL must name a host, not an IP address",
  host: "feed URL host must be a DNS name with at least one dot",
  local_host: "feed URL host is a local name",
  own_domain: "feed URL host is one of this service's own domains",
};
const FEED_ALREADY_FOLLOWED = fail("invalid_input", "the inbox already follows this feed URL");
const INBOX_NOT_ACTIVE = fail("invalid_state", "inbox is not active");
/** A late retry of an add whose subscription was removed since: it is not added back. */
const FEED_SUBSCRIPTION_REMOVED = fail("invalid_state", "the subscription this request added was removed");

/** What a method tells the audit about its call; set as the call learns it. */
interface AuditNote {
  target?: { readonly type: string; readonly id: string };
  details?: Record<string, AuditValueV1>;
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
        log("error", "control_audit_failed", { method, outcome: row.outcome, error: loggedError(error) });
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
    const access = PROVISIONING_METHODS[method];
    if (access !== "read" && (!WRITE_ROLES.has(ctx.actorRole) || ctx.impersonating)) {
      const what = access === "write" ? "make changes" : "look up messages";
      return fail("forbidden", ctx.impersonating ? `impersonated sessions cannot ${what}` : `role cannot ${what}`);
    }
    const input = decodeInput(rawInput);
    if (input === undefined) {
      note.details = { invalid: "input" };
      return fail("invalid_input", "invalid input");
    }
    try {
      return await run({ ctx, input, note, auditRow });
    } catch (error) {
      log("error", "provisioning_failed", { method, error: loggedError(error) });
      return fail("unavailable", "temporarily unavailable; retry");
    }
  }

  /**
   * The inbox's row if it belongs to the context's organization. A
   * half-created inbox (its Durable Object not yet initialised) is hidden:
   * `undefined`, as for a missing one. Deleted inboxes are returned.
   */
  async #ownedInboxRow(ctx: ProvisioningContextV1, inboxId: string, note: AuditNote): Promise<InboxRow | undefined> {
    note.target = { type: "inbox", id: inboxId };
    const row = await this.#control(inboxById(inboxId));
    return row?.organization_id === ctx.organizationId && row.provisioned_at !== null ? row : undefined;
  }

  /** As `#ownedInboxRow`, with a stub for the inbox's Durable Object. */
  async #ownedInbox(ctx: ProvisioningContextV1, inboxId: string, note: AuditNote) {
    note.target = { type: "inbox", id: inboxId };
    const owner = await Effect.runPromise(inboxOwner(inboxId).pipe(Effect.provide(ControlLayer(this.env.CONTROL))));
    return owner?.organization_id === ctx.organizationId && owner.provisioned_at !== null
      ? {
        stub: inboxStub(this.env, inboxId),
        quotaRevision: owner.quota_revision,
        retentionDays: owner.retention_days,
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
  async #addressVerdict(method: ProvisioningMethodName, localPart: string, organizationId: string, domain: string): Promise<{ readonly reason?: AddressUnavailableReason } | Failure> {
    if (!isValidLocalPart(localPart)) return { reason: "invalid" };
    // On its own domain a contact name still needs the operator's approval below (ADR 0019).
    if (isReservedName(localPart) && !(domain !== "" && isOwnDomainContactName(localPart))) return { reason: "reserved" };
    const used = await this.#control(addressEverUsed(localPart, domain));
    if (used) return { reason: "taken" };
    if (domain !== "") {
      // Only recipients whose host collision check an operator approved. No
      // wildcard or cross-zone runtime DNS credential is needed (ADR 0013).
      return await this.#control(customRecipientApproved(organizationId, domain, localPart)) ? {} : { reason: "reserved" };
    }
    try {
      return await hostLookup(this.env).isHost(`${localPart}.${this.env.MAIL_DOMAIN}`) ? { reason: "reserved" } : {};
    } catch (error) {
      if (!(error instanceof HostLookupFailed)) throw error;
      log("error", "host_lookup_failed", { method, error: loggedError(error) });
      return LOOKUP_FAILED;
    }
  }

  /**
   * Idempotent per (organization, `requestId`). The address is claimed in one
   * D1 batch, then the inbox's Durable Object is initialised, then one more
   * batch marks the inbox provisioned with the `ok` audit row (ADR 0005). If
   * initialising fails, the call is `unavailable` and audited so; the inbox
   * stays hidden until a retry with the same `requestId` finishes it.
   */
  createInbox(ctx: ProvisioningContextV1, input: CreateInboxInputV1): Promise<ProvisioningResult<CreatedInboxV1>> {
    return this.#call("createInbox", ctx, input, decodeStrict(CreateInboxInput), async ({ ctx, input, note, auditRow }) => {
      const localPart = input.localPart.toLowerCase();
      const { mailRetentionDays } = this.env.RETENTION_LIMITS;
      const retentionDays = input.retentionDays ?? mailRetentionDays.default;
      note.details = { localPart, policyMode: input.policyMode ?? "allowlist", retentionDays, purposeLength: purposeLength(input.purpose) };

      // A retry gets the first call's inbox whatever its input (contract), so
      // the lookup comes before the purpose is checked.
      const earlier = await this.#control(inboxByRequest(ctx.organizationId, ctx.requestId));
      if (earlier) {
        note.details = { ...note.details, localPart: earlier.local_part, retry: true };
        return this.#finishCreate(earlier, input.policyMode, note, auditRow);
      }

      const purpose = cleanPurpose(input.purpose);
      if (purpose === undefined) return INVALID_PURPOSE;
      note.details = { ...note.details, purposeLength: purposeLength(purpose) };
      const badRetention = checkRetentionDays(retentionDays, mailRetentionDays);
      if (badRetention) return badRetention;

      const registration = await this.#control(organizationMailDomain(ctx.organizationId));
      if (registration?.enabled === 0) return fail("unavailable", "mail domain is disabled");
      const domain = registration?.domain ?? "";
      const verdict = await this.#addressVerdict("createInbox", localPart, ctx.organizationId, domain);
      if ("ok" in verdict) return verdict;
      if (verdict.reason !== undefined) return fail("address_unavailable", ADDRESS_MESSAGES[verdict.reason], verdict.reason);
      const { inboxesPerOrganization, inboxCreatesPerDay } = this.env.IDENTITY_LIMITS;
      const claimed = await this.#control(claimInbox({
        id: crypto.randomUUID(),
        organizationId: ctx.organizationId,
        localPart,
        domain,
        purpose,
        retentionDays,
        requestId: ctx.requestId,
        now: Date.now(),
        limits: { inboxes: inboxesPerOrganization, createsPerDay: inboxCreatesPerDay, dayMs: DAY_MS },
      }).pipe(
        // A create that raced ours between the check and the batch.
        Effect.catchTag("AddressTaken", () => Effect.succeed(undefined)),
      ));
      if (!claimed) return fail("address_unavailable", ADDRESS_MESSAGES.taken, "taken");
      if (!claimed.inbox) {
        return claimed.limit === "inboxes"
          ? fail("limit_reached", `organization has the maximum of ${inboxesPerOrganization} inboxes`)
          : fail("limit_reached", `organization has made the maximum of ${inboxCreatesPerDay} inbox creates in 24 hours`);
      }
      // Lost a race with a concurrent retry of the same request: same answer as a retry.
      if (!claimed.created) note.details = { ...note.details, localPart: claimed.inbox.local_part, retry: true };
      return this.#finishCreate(claimed.inbox, input.policyMode, note, auditRow);
    });
  }

  /**
   * Initialises the inbox's Durable Object (idempotent) and marks the inbox
   * provisioned. A throw here leaves it half-created and the call `unavailable`.
   * If the scheduled run abandoned the create meanwhile, the object this call
   * initialised is purged again: the deletion Workflow may already have run.
   */
  async #finishCreate(
    inbox: InboxRow,
    policyMode: PolicyModeV1 | undefined,
    note: AuditNote,
    auditRow: Call<unknown>["auditRow"],
  ): Promise<ProvisioningResult<CreatedInboxV1>> {
    note.target = { type: "inbox", id: inbox.id };
    if (inbox.provisioned_at !== null) return { ok: true, inbox: this.#inboxView(inbox) };
    if (inbox.status === "deleted") {
      // A purge that failed below leaves the object for this retry to finish.
      if (inbox.purged_at !== null) await purgeInboxObject(this.env, inbox.id);
      return CREATE_ABANDONED;
    }
    // The Durable Object refuses every call until it is initialised (ADR 0005).
    await inboxStub(this.env, inbox.id).initialise(policyMode);
    const now = Date.now();
    if (await this.#control(markInboxProvisioned(inbox.id, now, auditRow("ok", now)))) note.recorded = true;
    else if ((await this.#control(inboxById(inbox.id)))?.provisioned_at == null) {
      await purgeInboxObject(this.env, inbox.id);
      return CREATE_ABANDONED;
    }
    return { ok: true, inbox: this.#inboxView({ ...inbox, provisioned_at: now }) };
  }

  #inboxView(row: InboxRow): InboxViewV1 {
    const view = {
      inboxId: row.id,
      address: `${row.local_part}@${row.domain || this.env.MAIL_DOMAIN}`,
      // The purge empties the purpose (`''` in D1); Banquinha sees `""`.
      purpose: row.purpose,
      status: row.status,
      createdAt: row.created_at,
      retentionDays: row.retention_days,
    };
    if (row.status !== "deleted" || row.deleted_at === null) return view;
    return { ...view, deletedAt: row.deleted_at, ...row.purged_at === null ? {} : { purgedAt: row.purged_at } };
  }

  /** Deleted inboxes too (ADR 0004); a half-created one is `not_found`. */
  getInbox(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<InboxResultV1>> {
    return this.#call("getInbox", ctx, input, decodeStrict(InboxRefInput), async ({ ctx, input, note }) => {
      const row = await this.#ownedInboxRow(ctx, input.inboxId, note);
      return row ? { ok: true, inbox: this.#inboxView(row) } : NOT_FOUND;
    });
  }

  listInboxes(ctx: ProvisioningContextV1, input: ListInboxesInputV1): Promise<ProvisioningResult<InboxListV1>> {
    return this.#call("listInboxes", ctx, input, decodeStrict(ListInboxesInput), async ({ ctx, input, note }) => {
      const limit = input.limit ?? DEFAULT_PAGE;
      const includeDeleted = input.includeDeleted ?? false;
      const domain = input.domain?.toLowerCase();
      note.details = { limit, includeDeleted, ...domain === undefined ? {} : { domain } };
      const rows = await this.#control(listInboxes(ctx.organizationId, {
        limit,
        includeDeleted,
        ...(input.cursor === undefined ? {} : { after: input.cursor }),
        // The shared domain is stored as `''` (migration 0012).
        ...(domain === undefined ? {} : { domain: domain === this.env.MAIL_DOMAIN.toLowerCase() ? "" : domain }),
      }));
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        ok: true,
        mailDomain: (await this.#control(organizationMailDomain(ctx.organizationId)))?.domain ?? this.env.MAIL_DOMAIN,
        inboxes: page.map((row) => this.#inboxView(row)),
        nextCursor: rows.length > limit && last ? { createdAt: last.created_at, inboxId: last.id } : null,
      };
    });
  }

  /**
   * Read-only view of the operator's registrations (ADR 0013). A recipient is
   * `in_use` until its address is tombstoned; its inbox id is shown only once
   * the inbox is provisioned, as `listInboxes` hides half-created inboxes.
   */
  listMailDomains(ctx: ProvisioningContextV1, input: ListMailDomainsInputV1): Promise<ProvisioningResult<MailDomainListV1>> {
    return this.#call("listMailDomains", ctx, input, decodeStrict(ListMailDomainsInput), async ({ ctx, note }) => {
      const rows = await this.#control(organizationMailDomainRecipients(ctx.organizationId));
      const domains = new Map<string, { domain: string; enabled: boolean; verifiedAt: number; recipients: MailDomainRecipientV1[] }>();
      for (const row of rows) {
        let entry = domains.get(row.domain);
        if (!entry) {
          entry = { domain: row.domain, enabled: row.enabled === 1, verifiedAt: row.verified_at, recipients: [] };
          domains.set(row.domain, entry);
        }
        if (row.local_part === null || row.approved_at === null) continue;
        const state = row.address_inbox_id === null ? "available" : row.tombstoned_at === null ? "in_use" : "tombstoned";
        entry.recipients.push({
          localPart: row.local_part,
          address: `${row.local_part}@${row.domain}`,
          approvedAt: row.approved_at,
          state,
          ...row.address_inbox_id !== null && row.provisioned_at !== null ? { inboxId: row.address_inbox_id } : {},
        });
      }
      const mailDomains = [...domains.values()];
      note.details = { domains: mailDomains.length, recipients: mailDomains.reduce((sum, domain) => sum + domain.recipients.length, 0) };
      return { ok: true, mailDomains };
    });
  }

  /**
   * Changes the purpose and, when given, the retention period; the audit holds
   * the old and new purpose lengths, never the text, and the old and new period.
   */
  updateInbox(ctx: ProvisioningContextV1, input: UpdateInboxInputV1): Promise<ProvisioningResult<InboxResultV1>> {
    return this.#call("updateInbox", ctx, input, decodeStrict(UpdateInboxInput), async ({ ctx, input, note, auditRow }) => {
      note.target = { type: "inbox", id: input.inboxId };
      const purpose = cleanPurpose(input.purpose);
      note.details = { purposeLength: purposeLength(input.purpose), ...input.retentionDays === undefined ? {} : { retentionDays: input.retentionDays } };
      if (purpose === undefined) return INVALID_PURPOSE;
      if (input.retentionDays !== undefined) {
        const badRetention = checkRetentionDays(input.retentionDays, this.env.RETENTION_LIMITS.mailRetentionDays);
        if (badRetention) return badRetention;
      }
      const row = await this.#ownedInboxRow(ctx, input.inboxId, note);
      if (!row) {
        delete note.details;
        return NOT_FOUND;
      }
      const retentionChange = input.retentionDays === undefined ? {} : { previousRetentionDays: row.retention_days, retentionDays: input.retentionDays };
      note.details = { previousPurposeLength: purposeLength(row.purpose), purposeLength: purposeLength(purpose), ...retentionChange };
      if (row.status === "deleted") return INBOX_DELETED;
      const stored = await this.#control(updateInbox(row.id, { purpose, retentionDays: input.retentionDays }, auditRow("ok", Date.now())));
      if (stored === undefined) return INBOX_DELETED;
      note.recorded = true;
      return { ok: true, inbox: this.#inboxView({ ...row, purpose, retention_days: stored }) };
    });
  }

  /** The same checks as `createInbox`, writing nothing but the audit row. */
  isAddressAvailable(ctx: ProvisioningContextV1, input: IsAddressAvailableInputV1): Promise<ProvisioningResult<AddressAvailabilityV1>> {
    return this.#call("isAddressAvailable", ctx, input, decodeStrict(IsAddressAvailableInput), async ({ ctx, input, note }) => {
      const localPart = input.localPart.toLowerCase();
      note.details = { localPart };
      const registration = await this.#control(organizationMailDomain(ctx.organizationId));
      if (registration?.enabled === 0) return fail("unavailable", "mail domain is disabled");
      const verdict = await this.#addressVerdict("isAddressAvailable", localPart, ctx.organizationId, registration?.domain ?? "");
      if ("ok" in verdict) return verdict;
      const answer = verdict.reason === undefined ? { available: true } : { available: false, reason: verdict.reason };
      note.details = { localPart, ...answer };
      return { ok: true, ...answer };
    });
  }

  getSenderPolicy(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<SenderPolicyV1>> {
    return this.#call("getSenderPolicy", ctx, input, decodeStrict(InboxRefInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      if (inbox.deleted) return INBOX_DELETED;
      return { ok: true, ...await inbox.stub.getSenderPolicy() };
    });
  }

  listQuarantine(ctx: ProvisioningContextV1, input: ListQuarantineInputV1): Promise<ProvisioningResult<QuarantinePageV1>> {
    return this.#call("listQuarantine", ctx, input, decodeStrict(ListQuarantineInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      if (inbox.deleted) return INBOX_DELETED;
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
      const { delivered, quarantine, overQuota, lastDeliveredAt, needsHuman } = await inbox.stub.status();
      const { retentionDays } = inbox;
      const { messages, bytes } = this.env.INGESTION_LIMITS.quarantineBudget;
      return {
        ok: true,
        delivered: { messages: delivered.messages, bytes: delivered.bytes },
        quarantine: { messages: quarantine.messages, bytes: quarantine.bytes, budget: { messages, bytes } },
        overQuota,
        lastDeliveredAt,
        needsHuman,
        storageQuotaBytes: this.env.INGESTION_LIMITS.storageQuota.bytes,
        retentionDays,
      };
    });
  }

  /** The act audit, newest first: who did what to which message, never free text (ADR 0009). */
  listInboxActivity(ctx: ProvisioningContextV1, input: ListInboxActivityInputV1): Promise<ProvisioningResult<InboxActivityPageV1>> {
    return this.#call("listInboxActivity", ctx, input, decodeStrict(ListInboxActivityInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      if (inbox.deleted) return INBOX_DELETED;
      const limit = input.limit ?? DEFAULT_PAGE;
      note.details = { limit };
      return { ok: true, ...await inbox.stub.listActivity({ ...input, limit }) };
    });
  }

  /** Counts only: reads from the read counters, applied acts from the act audit. */
  getInboxUsage(ctx: ProvisioningContextV1, input: GetInboxUsageInputV1): Promise<ProvisioningResult<InboxUsageV1>> {
    return this.#call("getInboxUsage", ctx, input, decodeStrict(GetInboxUsageInput), async ({ ctx, input, note }) => {
      note.target = { type: "inbox", id: input.inboxId };
      note.details = { from: input.from, to: input.to };
      const range = usageRange(input.from, input.to);
      if (!range) return fail("invalid_input", `from and to must be real UTC days, in order, at most ${MAX_USAGE_DAYS} days`);
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      if (inbox.deleted) return INBOX_DELETED;
      return { ok: true, ...await inbox.stub.usage(range) };
    });
  }

  /** The organization's own control-audit rows, newest first; this call's own row is written after it answers. */
  listControlAudit(ctx: ProvisioningContextV1, input: ListControlAuditInputV1): Promise<ProvisioningResult<ControlAuditPageV1>> {
    return this.#call("listControlAudit", ctx, input, decodeStrict(ListControlAuditInput), async ({ ctx, input, note }) => {
      const limit = input.limit ?? DEFAULT_PAGE;
      note.details = { limit };
      const rows = await this.#control(listControlAudit(ctx.organizationId, {
        limit, cursor: input.cursor, method: input.method, targetId: input.targetId,
      }));
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        ok: true,
        entries: page.map(controlAuditView),
        nextCursor: rows.length > limit && last ? { at: last.at, id: last.id } : null,
      };
    });
  }

  /**
   * One sender's messages, metadata only (ADR 0010): never a subject, body or
   * address, so Banquinha still sees no delivered mail. The audit holds counts.
   */
  findMessages(ctx: ProvisioningContextV1, input: FindMessagesInputV1): Promise<ProvisioningResult<FoundMessagesPageV1>> {
    return this.#call("findMessages", ctx, input, decodeStrict(FindMessagesInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      if (inbox.deleted) return INBOX_DELETED;
      const limit = input.limit ?? DEFAULT_PAGE;
      const page = await inbox.stub.findMessages(input.sender, limit, input.cursor);
      note.details = { limit, found: page.messages.length };
      return { ok: true, ...page };
    });
  }

  /**
   * Erases by ids or by sender, at most `ERASE_BATCH` per call (ADR 0010);
   * by sender, also erases that address from the allowlist history. Then
   * records the erased ids (`message`) and history entries (`allowlist`) in
   * the erasure ledger, in one batch. A failed ledger write answers
   * `unavailable`: the repeated call erases nothing more, writes what the
   * Durable Object still holds as unrecorded and returns the ids' readers.
   * The audit holds counts, never the sender.
   */
  eraseMessages(ctx: ProvisioningContextV1, input: EraseMessagesInputV1): Promise<ProvisioningResult<ErasedMessagesV1>> {
    return this.#call("eraseMessages", ctx, input, decodeStrict(EraseMessagesInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      const [target, targetDetails] = "messageIds" in input
        ? [{ messageIds: input.messageIds }, { by: "ids", requested: input.messageIds.length }] as const
        : [{ sender: input.sender }, { by: "sender" }] as const;
      note.details = targetDetails;
      if (!inbox) return NOT_FOUND;
      if (inbox.deleted) return INBOX_DELETED;
      const result = await inbox.stub.eraseMessages(target, ERASE_BATCH, this.env.INGESTION_LIMITS.storageQuota);
      const { erased, skipped, more, readers, unrecorded, allowlistEntriesErased, quota } = result;
      // The RPC stub's type widens each pair to an array; the object returns pairs.
      const unrecordedPolicyEntries = result.unrecordedPolicyEntries as ReadonlyArray<PolicyEntryRef>;
      note.details = { ...targetDetails, erased, skipped, readers: readers.length, more, allowlistEntriesErased };
      if (unrecorded.length > 0 || unrecordedPolicyEntries.length > 0) {
        const entry = { at: Date.now(), organizationId: ctx.organizationId, inboxId: input.inboxId };
        await this.#control(recordErasures([
          ...unrecorded.length > 0 ? [{ ...entry, kind: "message", messageIds: unrecorded } as const] : [],
          ...unrecordedPolicyEntries.length > 0 ? [{ ...entry, kind: "allowlist", entries: unrecordedPolicyEntries } as const] : [],
        ]));
        await inbox.stub.erasuresRecorded(unrecorded, unrecordedPolicyEntries);
      }
      await publishInboxQuota(this.env.CONTROL, input.inboxId, inbox.quotaRevision, quota);
      return { ok: true, erased, skipped, readers, more, allowlistEntriesErased };
    });
  }

  /**
   * Undoes agent deletions by ids (ADR 0018): the messages still pending
   * deletion return to agents as they were; the rest are skipped. Nothing
   * moves in storage, so the quota is unchanged. The audit holds the counts
   * and the restored ids, which a Durable Object restore re-applies (the
   * point-in-time runbook); the log event holds the ids too.
   */
  restoreMessages(ctx: ProvisioningContextV1, input: RestoreMessagesInputV1): Promise<ProvisioningResult<RestoredMessagesV1>> {
    return this.#call("restoreMessages", ctx, input, decodeStrict(RestoreMessagesInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      const requested = new Set(input.messageIds).size;
      note.details = { requested };
      if (!inbox) return NOT_FOUND;
      if (inbox.deleted) return INBOX_DELETED;
      const { restored, skipped } = await inbox.stub.restoreMessages(input.messageIds);
      note.details = { requested, restored: restored.length, skipped, restoredIds: [...restored] };
      if (restored.length > 0) {
        log("info", "agent-deletions.restored", { inboxId: input.inboxId, restored: restored.length, skipped, messageIds: [...restored] });
      }
      return { ok: true, restored: restored.length, skipped };
    });
  }

  /** The attended inbox if it is this organization's; anything else is `undefined`, so no other mail can be read (ADR 0019). */
  async #attended(ctx: ProvisioningContextV1, inboxId: string, note: AuditNote): Promise<AttendedInbox | undefined> {
    note.target = { type: "inbox", id: inboxId };
    const [attended] = await this.#control(attendedInboxes(inboxId));
    return attended?.organization_id === ctx.organizationId ? attended : undefined;
  }

  async #isAttended(inboxId: string): Promise<boolean> {
    return (await this.#control(attendedInboxes(inboxId))).length > 0;
  }

  listAttendedInboxes(ctx: ProvisioningContextV1, input: ListAttendedInboxesInputV1): Promise<ProvisioningResult<AttendedInboxListV1>> {
    return this.#call("listAttendedInboxes", ctx, input, decodeStrict(ListAttendedInboxesInput), async ({ ctx }) => {
      const own = (await this.#control(attendedInboxes())).filter(({ organization_id }) => organization_id === ctx.organizationId);
      const inboxes = await Promise.all(own.map(async ({ inbox_id, address }) => {
        const { waiting, oldest } = await inboxStub(this.env, inbox_id).attendedWaiting();
        return { inboxId: inbox_id, address, waiting, oldestWaitingAt: oldest };
      }));
      return { ok: true, inboxes };
    });
  }

  listAttendedMessages(ctx: ProvisioningContextV1, input: ListAttendedMessagesInputV1): Promise<ProvisioningResult<AttendedMessagePageV1>> {
    return this.#call("listAttendedMessages", ctx, input, decodeStrict(ListAttendedMessagesInput), async ({ ctx, input, note }) => {
      const attended = await this.#attended(ctx, input.inboxId, note);
      if (!attended) return NOT_FOUND;
      const limit = input.limit ?? DEFAULT_PAGE;
      const { rows, waiting } = await inboxStub(this.env, input.inboxId).listAttended(input.view, limit, input.cursor);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      note.details = { view: input.view, limit, shown: page.length };
      return {
        ok: true,
        messages: page.map(({ has_draft, ...row }) => summaryView(row, has_draft === 1)),
        waiting,
        nextCursor: rows.length > limit && last ? { receivedAt: last.received_at, messageId: last.id } : null,
      };
    });
  }

  getAttendedMessage(ctx: ProvisioningContextV1, input: AttendedMessageRefInputV1): Promise<ProvisioningResult<AttendedMessageResultV1>> {
    return this.#call("getAttendedMessage", ctx, input, decodeStrict(AttendedMessageRefInput), async ({ ctx, input, note }) => {
      const attended = await this.#attended(ctx, input.inboxId, note);
      if (!attended) return NOT_FOUND;
      note.details = { messageId: input.messageId };
      const thread = await inboxStub(this.env, input.inboxId).readAttended(input.messageId);
      return thread ? { ok: true, message: messageView(thread) } : MESSAGE_NOT_FOUND;
    });
  }

  openAttendedFile(ctx: ProvisioningContextV1, input: OpenAttendedFileInputV1): Promise<ProvisioningResult<AttendedFileContentV1>> {
    return this.#call("openAttendedFile", ctx, input, decodeStrict(OpenAttendedFileInput), async ({ ctx, input, note }) => {
      const attended = await this.#attended(ctx, input.inboxId, note);
      if (!attended) return NOT_FOUND;
      note.details = { messageId: input.messageId, file: input.file };
      const thread = await inboxStub(this.env, input.inboxId).readAttended(input.messageId);
      if (!thread || thread.row.body_dropped === 1) return MESSAGE_NOT_FOUND;
      const file = input.file === "original"
        ? { key: thread.row.r2_key, filename: "mensagem.eml" }
        : thread.attachments.filter(({ attachment_index }) => attachment_index === input.file)
          .map(({ r2_key, filename }) => ({ key: r2_key, filename: cleanFilename(filename ?? "").value }))[0];
      const object = file && await this.env.MAIL.get(file.key);
      return object ? { ok: true, filename: file.filename, size: object.size, body: object.body } : fail("not_found", "file not found");
    });
  }

  /** The audit names the message and the outcome, never the answer or its recipient. */
  answerAttendedMessage(ctx: ProvisioningContextV1, input: AnswerAttendedMessageInputV1): Promise<ProvisioningResult<AnsweredMessageV1>> {
    return this.#call("answerAttendedMessage", ctx, input, decodeStrict(AnswerAttendedMessageInput), async ({ ctx, input, note }) => {
      const attended = await this.#attended(ctx, input.inboxId, note);
      if (!attended) return NOT_FOUND;
      note.details = { messageId: input.messageId };
      const { messageId, expectedAnswers } = input;
      const answered = await sendAnswer(
        { requestId: ctx.requestId, messageId, userId: ctx.actorUserId, text: input.text.trim(), expectedAnswers }, attended, this.env,
      );
      if (answered === "not_found") return MESSAGE_NOT_FOUND;
      note.details = { messageId, answer: answered.outcome };
      return { ok: true, ...answered };
    });
  }

  closeAttendedMessage(ctx: ProvisioningContextV1, input: AttendedMessageRefInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("closeAttendedMessage", ctx, input, decodeStrict(AttendedMessageRefInput), async ({ ctx, input, note }) => {
      const attended = await this.#attended(ctx, input.inboxId, note);
      if (!attended) return NOT_FOUND;
      note.details = { messageId: input.messageId };
      return await inboxStub(this.env, input.inboxId).closeAttended(input.messageId, ctx.actorUserId) ? { ok: true } : MESSAGE_NOT_FOUND;
    });
  }

  recordPrivacyRequest(ctx: ProvisioningContextV1, input: RecordPrivacyRequestInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("recordPrivacyRequest", ctx, input, decodeStrict(RecordPrivacyRequestInput), async ({ ctx, input, note }) => {
      const attended = await this.#attended(ctx, input.inboxId, note);
      if (!attended) return NOT_FOUND;
      const { messageId, type, result } = input;
      note.details = { messageId, type, result };
      const recorded = await recordProof({ messageId, type, result, requestId: ctx.requestId, userId: ctx.actorUserId }, attended, this.env);
      if (recorded === "not_found") return MESSAGE_NOT_FOUND;
      return recorded === "recorded" ? { ok: true } : fail("invalid_state", "this message already has a proof record");
    });
  }

  /** Stops intake only (ADR 0005): `email()` refuses the inbox; agents keep reading and acting. */
  pauseInbox(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("pauseInbox", ctx, input, decodeStrict(InboxRefInput), async ({ ctx, input, note, auditRow }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      if (inbox.status !== "active") return inbox.deleted ? INBOX_DELETED : fail("invalid_state", "inbox is not active");
      if (await this.#isAttended(input.inboxId)) return ATTENDED_IS_OPERATORS;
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

  /**
   * One D1 batch refuses mail, removes the grants, tombstones the address and
   * writes the audit row; then the deletion Workflow purges the rest (ADR
   * 0005). A repeated call writes nothing, returns the first `deletedAt` and
   * starts no second run. If the Workflow cannot be started now, the call is
   * still `ok`: the deletion is committed and the scheduled run starts it.
   */
  deleteInbox(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<DeletedInboxV1>> {
    return this.#call("deleteInbox", ctx, input, decodeStrict(InboxRefInput), async ({ ctx, input, note, auditRow }) => {
      const row = await this.#ownedInboxRow(ctx, input.inboxId, note);
      if (!row) return NOT_FOUND;
      let deleted = row;
      if (row.status !== "deleted") {
        if (await this.#isAttended(row.id)) return ATTENDED_IS_OPERATORS;
        const grantsRemoved = await this.#control(Grants.grantCount({ inboxId: row.id }));
        const now = Date.now();
        note.details = { localPart: row.local_part, previousStatus: row.status, grantsRemoved };
        if (await this.#control(deleteInbox(row.id, now, auditRow("ok", now)))) {
          note.recorded = true;
          deleted = { ...row, status: "deleted", deleted_at: now };
        } else {
          // A concurrent delete won: answer as a repeat. Or the inbox became attended meanwhile, and stays.
          deleted = (await this.#control(inboxById(row.id)))!;
          if (deleted.status !== "deleted") return ATTENDED_IS_OPERATORS;
        }
      }
      if (!note.recorded) note.details = { localPart: row.local_part, repeated: true };
      if (deleted.purged_at === null) {
        try {
          await startInboxDeletion(this.env, row.id);
        } catch (error) {
          log("error", "inbox_deletion_start_failed", { inboxId: row.id, error: loggedError(error) });
        }
      }
      return { ok: true, inboxId: row.id, deletedAt: deleted.deleted_at! };
    });
  }

  setPolicyMode(ctx: ProvisioningContextV1, input: SetPolicyModeInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("setPolicyMode", ctx, input, decodeStrict(SetPolicyModeInput), async ({ ctx, input, note }) => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      note.details = { mode: input.mode };
      if (inbox.deleted) return INBOX_DELETED;
      const quota = await inbox.stub.setPolicyMode(input.mode, policyActor(ctx), this.env.INGESTION_LIMITS.storageQuota);
      await publishInboxQuota(this.env.CONTROL, input.inboxId, inbox.quotaRevision, quota);
      return { ok: true };
    });
  }

  // Policy writes are three steps: the D1 check, the DO write, the quota
  // publish. A deleteInbox landing between the first two lets one change
  // reach a deleted inbox's DO, which the deletion Workflow purges anyway
  // (mail is refused from D1 and its grants are gone). A publish failure
  // after the DO write answers `unavailable` for an applied change; every
  // policy write is safe to repeat, so Banquinha's retry converges.
  #changeAllowlist(method: "addAllowlistEntries" | "removeAllowlistEntries", rawContext: unknown, rawInput: unknown) {
    return this.#call(method, rawContext, rawInput, decodeStrict(AllowlistEntriesInput), async ({ ctx, input, note }): Promise<ProvisioningResult<{}>> => {
      const inbox = await this.#ownedInbox(ctx, input.inboxId, note);
      if (!inbox) return NOT_FOUND;
      // Entries are sender addresses: the audit keeps how many, not which.
      note.details = { entries: input.entries.length };
      if (inbox.deleted) return INBOX_DELETED;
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

  /**
   * Idempotent per (organization, `requestId`). Limits: principals not
   * deleted, and creates in 24 hours, deleted principals included, so a
   * create and delete loop cannot grow the control plane without bound.
   */
  createPrincipal(ctx: ProvisioningContextV1, input: CreatePrincipalInputV1): Promise<ProvisioningResult<CreatedPrincipalV1>> {
    return this.#call("createPrincipal", ctx, input, decodeStrict(CreatePrincipalInput), async ({ ctx, input, note, auditRow }) => {
      const id = crypto.randomUUID();
      const now = Date.now();
      note.target = { type: "principal", id };
      note.details = { name: input.name, descriptionLength: input.description?.length ?? 0 };
      const { principalsPerOrganization, principalCreatesPerDay } = this.env.IDENTITY_LIMITS;
      const { created, principal, limit } = await this.#control(Principals.createPrincipal({
        id,
        organizationId: ctx.organizationId,
        name: input.name,
        description: input.description ?? null,
        requestId: ctx.requestId,
        now,
        limits: { principals: principalsPerOrganization, createsPerDay: principalCreatesPerDay, dayMs: DAY_MS },
      }, auditRow("ok", now)));
      if (!principal) {
        delete note.target;
        return limit === "principals"
          ? fail("limit_reached", "organization has the maximum number of principals")
          : fail("limit_reached", `organization has made the maximum of ${principalCreatesPerDay} principal creates in 24 hours`);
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
    return this.#call("listPrincipals", ctx, input, decodeStrict(ListPrincipalsInput), async ({ ctx, input, note }) => {
      const limit = input.limit ?? DEFAULT_PAGE;
      const includeDeleted = input.includeDeleted ?? false;
      note.details = { limit, includeDeleted };
      const rows = await this.#control(Principals.listPrincipals(ctx.organizationId, {
        limit,
        includeDeleted,
        ...(input.cursor === undefined ? {} : { after: input.cursor }),
      }));
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        ok: true,
        principals: page.map(principalView),
        nextCursor: rows.length > limit && last ? { createdAt: last.created_at, principalId: last.id } : null,
      };
    });
  }

  /**
   * Marks the principal deleted (the row stays for the audit), and in the same
   * batch revokes its credentials and removes its grants (ADR 0006).
   */
  deletePrincipal(ctx: ProvisioningContextV1, input: PrincipalRefInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("deletePrincipal", ctx, input, decodeStrict(PrincipalRefInput), async ({ ctx, input, note, auditRow }) => {
      const principal = await this.#ownedPrincipal(ctx, input.principalId, note);
      if (!principal) return PRINCIPAL_NOT_FOUND;
      if (principal.deleted_at !== null) return PRINCIPAL_DELETED;
      const credentialsRevoked = await this.#control(Principals.unrevokedCredentialCount(principal.id));
      const grantsRemoved = await this.#control(Grants.grantCount({ principalId: principal.id }));
      const now = Date.now();
      note.details = { name: principal.name, credentialsRevoked, grantsRemoved };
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

  listCredentials(ctx: ProvisioningContextV1, input: ListCredentialsInputV1): Promise<ProvisioningResult<CredentialListV1>> {
    return this.#call("listCredentials", ctx, input, decodeStrict(ListCredentialsInput), async ({ ctx, input, note }) => {
      const limit = input.limit ?? DEFAULT_PAGE;
      const principal = await this.#ownedPrincipal(ctx, input.principalId, note);
      note.details = { limit };
      if (!principal) return PRINCIPAL_NOT_FOUND;
      const rows = await this.#control(Principals.credentialsOf(principal.id, {
        limit,
        ...(input.cursor === undefined ? {} : { after: input.cursor }),
      }));
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        ok: true,
        credentials: page.map((row) => credentialView(rowView(row))),
        nextCursor: rows.length > limit && last ? { createdAt: last.created_at, keyId: last.key_id } : null,
      };
    });
  }

  /**
   * Creates or replaces a grant joining a principal and an inbox of the
   * context's organization, on an active or paused inbox (ADR 0006). The
   * audit holds the old and new scopes.
   */
  setGrant(ctx: ProvisioningContextV1, input: SetGrantInputV1): Promise<ProvisioningResult<GrantResultV1>> {
    return this.#call("setGrant", ctx, input, decodeStrict(SetGrantInput), async ({ ctx, input, note, auditRow }) => {
      const { principalId, inboxId } = input;
      const target = grantTarget(principalId, inboxId);
      note.target = target;
      note.details = { principalId, inboxId, scopes: input.scopes };
      const scopes = new Set(input.scopes);
      if (scopes.size !== input.scopes.length) return fail("invalid_input", "each scope may appear once");
      if (scopes.has("delete") && !(scopes.has("read") && scopes.has("act"))) return fail("invalid_input", "delete requires read and act");
      if (scopes.has("act") && !scopes.has("read")) return fail("invalid_input", "act requires read");
      const stored = Grants.storedScopes(scopes);

      const refused = await this.#grantRefusal(ctx, principalId, inboxId);
      note.target = target;
      if (refused) return refused;
      const previous = await this.#control(Grants.grantOf(principalId, inboxId));
      note.details = { principalId, inboxId, previousScopes: previous ? Grants.scopeList(previous.scopes) : null, scopes: Grants.scopeList(stored) };
      const now = Date.now();
      const written = await this.#control(Grants.setGrant(
        { organizationId: ctx.organizationId, principalId, inboxId, scopes: stored, now },
        auditRow("ok", now),
      ));
      if (!written) {
        // A delete won the race between our checks and the write.
        note.details = { principalId, inboxId, scopes: input.scopes };
        const after = await this.#grantRefusal(ctx, principalId, inboxId);
        note.target = target;
        return after ?? fail("unavailable", "temporarily unavailable; retry");
      }
      note.recorded = true;
      return { ok: true, grant: grantView(written) };
    });
  }

  /** Why a grant may not join this principal and inbox now, or `undefined` if it may. */
  async #grantRefusal(ctx: ProvisioningContextV1, principalId: string, inboxId: string): Promise<Failure | undefined> {
    const principal = await this.#ownedPrincipal(ctx, principalId, {});
    if (!principal) return PRINCIPAL_NOT_FOUND;
    const inbox = await this.#ownedInbox(ctx, inboxId, {});
    if (!inbox) return NOT_FOUND;
    if (principal.deleted_at !== null) return PRINCIPAL_DELETED;
    if (inbox.deleted) return INBOX_DELETED;
    if (await this.#isAttended(inboxId)) return ATTENDED_TAKES_NO_GRANTS;
    return undefined;
  }

  /** Repeatable: removing a grant that is not there is `ok`. Works for deleted principals and inboxes too. */
  removeGrant(ctx: ProvisioningContextV1, input: GrantRefInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("removeGrant", ctx, input, decodeStrict(GrantRefInput), async ({ ctx, input, note, auditRow }) => {
      const { principalId, inboxId } = input;
      note.target = grantTarget(principalId, inboxId);
      if (!await this.#ownedPrincipal(ctx, principalId, {})) return PRINCIPAL_NOT_FOUND;
      if (!await this.#ownedInbox(ctx, inboxId, {})) return NOT_FOUND;
      const previous = await this.#control(Grants.grantOf(principalId, inboxId));
      note.details = { principalId, inboxId, previousScopes: previous ? Grants.scopeList(previous.scopes) : null, scopes: null };
      const now = Date.now();
      if (previous && await this.#control(Grants.removeGrant(principalId, inboxId, auditRow("ok", now)))) note.recorded = true;
      else note.details = { principalId, inboxId, previousScopes: null, scopes: null };
      return { ok: true };
    });
  }

  /**
   * By principal or by inbox, oldest first. The cursor is the last grant's
   * (createdAt, principalId, inboxId): `setGrant` keeps `createdAt` when it
   * replaces scopes, so a grant keeps its place between pages.
   */
  listGrants(ctx: ProvisioningContextV1, input: ListGrantsInputV1): Promise<ProvisioningResult<GrantListV1>> {
    return this.#call("listGrants", ctx, input, decodeStrict(ListGrantsInput), async ({ ctx, input, note }) => {
      const limit = input.limit ?? DEFAULT_PAGE;
      if ("principalId" in input) {
        if (!await this.#ownedPrincipal(ctx, input.principalId, note)) return PRINCIPAL_NOT_FOUND;
      } else if (!await this.#ownedInbox(ctx, input.inboxId, note)) {
        return NOT_FOUND;
      }
      note.details = { limit };
      const rows = await this.#control(Grants.listGrants(
        "principalId" in input ? { principalId: input.principalId } : { inboxId: input.inboxId },
        { limit, ...(input.cursor === undefined ? {} : { after: input.cursor }) },
      ));
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        ok: true,
        grants: page.map(grantView),
        nextCursor: rows.length > limit && last ? { createdAt: last.created_at, principalId: last.principal_id, inboxId: last.inbox_id } : null,
      };
    });
  }

  /**
   * Checks the URL and stores the subscription, due for its first fetch at
   * once; nothing is fetched here (ADR 0016). Idempotent per (organization,
   * `requestId`): the lookup comes first, so a retry gets the first call's
   * subscription whatever its input, or `invalid_state` once it was removed. The audit holds the URL without its
   * query, which may carry a token.
   */
  addFeedSubscription(ctx: ProvisioningContextV1, input: AddFeedSubscriptionInputV1): Promise<ProvisioningResult<FeedSubscriptionResultV1>> {
    return this.#call("addFeedSubscription", ctx, input, decodeStrict(AddFeedSubscriptionInput), async ({ ctx, input, note, auditRow }) => {
      const given = auditableUrl(input.url);
      note.target = { type: "inbox", id: input.inboxId };
      note.details = { inboxId: input.inboxId, ...given ?? { urlLength: input.url.length } };

      const earlier = await this.#control(subscriptionByRequest(ctx.organizationId, ctx.requestId));
      if (earlier) return addedFeed(earlier, note, true);

      const row = await this.#ownedInboxRow(ctx, input.inboxId, note);
      if (!row) return NOT_FOUND;
      if (row.status !== "active") return row.status === "deleted" ? INBOX_DELETED : INBOX_NOT_ACTIVE;
      const checked = checkFeedUrl(input.url, await this.#ownHosts(), this.env.FEED_LIMITS.urlMaxLength);
      if (!checked.ok) {
        note.details = { ...note.details, refused: checked.refused };
        return fail("invalid_input", FEED_URL_MESSAGES[checked.refused]);
      }

      const id = crypto.randomUUID();
      const now = Date.now();
      note.target = feedTarget(row.id, id);
      note.details = { inboxId: row.id, ...auditableUrl(checked.url) };
      const limit = this.env.FEED_LIMITS.subscriptionsPerInbox;
      const { created, subscription, refusal } = await this.#control(addSubscription({
        id, organizationId: ctx.organizationId, inboxId: row.id, url: checked.url, createdBy: ctx.actorUserId, requestId: ctx.requestId, now, limit,
      }, auditRow("ok", now)));
      if (subscription) {
        if (created) note.recorded = true;
        // Lost a race with a concurrent retry of the same request: same answer as a retry.
        return addedFeed(subscription, note, !created);
      }
      note.target = { type: "inbox", id: row.id };
      switch (refusal) {
        case "inbox_not_active": return INBOX_NOT_ACTIVE;
        case "duplicate": return FEED_ALREADY_FOLLOWED;
        case "limit": return fail("limit_reached", `inbox has the maximum of ${limit} feed subscriptions`);
        default: return fail("unavailable", "temporarily unavailable; retry");
      }
    });
  }

  /** Lower-case hosts no feed URL may name: every stage's, this stage's and every custom mail domain. */
  async #ownHosts(): Promise<ReadonlySet<string>> {
    const hosts = [...STAGE_HOSTNAMES, this.env.MAIL_DOMAIN, this.env.AGENT_HOSTNAME, ...await this.#control(customMailDomains)];
    return new Set(hosts.map((host) => host.toLowerCase().replace(/\.$/, "")));
  }

  /** Open to every role: URLs and statuses, no feed content. */
  listFeedSubscriptions(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<FeedSubscriptionListV1>> {
    return this.#call("listFeedSubscriptions", ctx, input, decodeStrict(InboxRefInput), async ({ ctx, input, note }) => {
      const row = await this.#ownedInboxRow(ctx, input.inboxId, note);
      if (!row) return NOT_FOUND;
      if (row.status === "deleted") return INBOX_DELETED;
      const rows = await this.#control(inboxSubscriptions(row.id));
      note.details = { subscriptions: rows.length };
      return { ok: true, subscriptions: rows.map(feedSubscriptionView) };
    });
  }

  /**
   * Repeatable, as `removeGrant`: a subscription that is not on the inbox
   * (removed already, or never there) is `ok` and changes nothing. Items
   * already delivered stay in the inbox until their retention period ends.
   */
  removeFeedSubscription(ctx: ProvisioningContextV1, input: FeedSubscriptionRefInputV1): Promise<ProvisioningResult<{}>> {
    return this.#call("removeFeedSubscription", ctx, input, decodeStrict(FeedSubscriptionRefInput), async ({ ctx, input, note, auditRow }) => {
      const row = await this.#ownedInboxRow(ctx, input.inboxId, note);
      if (!row) return NOT_FOUND;
      note.details = { inboxId: row.id, removed: false };
      const subscription = await this.#control(subscriptionOf(row.id, input.subscriptionId));
      if (!subscription) return { ok: true };
      note.target = feedTarget(row.id, subscription.id);
      const shown = auditableUrl(subscription.url);
      note.details = { inboxId: row.id, ...shown, removed: true };
      const now = Date.now();
      if (await this.#control(removeSubscription(row.id, subscription.id, now, auditRow("ok", now)))) note.recorded = true;
      else note.details = { inboxId: row.id, ...shown, removed: false };
      return { ok: true };
    });
  }
}

/** `inboxId/subscriptionId`: `/` is not allowed in ids, so the pair reads back unambiguously. */
const feedTarget = (inboxId: string, subscriptionId: string) => ({ type: "feed_subscription", id: `${inboxId}/${subscriptionId}` });

/** The answer to an add that stored the subscription or found an earlier call's, with the audit note to match. */
const addedFeed = (row: FeedSubscriptionRow, note: AuditNote, retry: boolean): ProvisioningResult<FeedSubscriptionResultV1> => {
  note.target = feedTarget(row.inbox_id, row.id);
  note.details = { inboxId: row.inbox_id, ...auditableUrl(row.url), ...retry ? { retry: true } : {} };
  return row.removed_at === null ? { ok: true, subscription: feedSubscriptionView(row) } : FEED_SUBSCRIPTION_REMOVED;
};

const feedSubscriptionView = (row: FeedSubscriptionRow): FeedSubscriptionV1 => ({
  subscriptionId: row.id,
  inboxId: row.inbox_id,
  url: row.url,
  status: row.status,
  lastFetchedAt: row.last_fetched_at,
  lastSuccessAt: row.last_success_at,
  lastError: row.last_error,
  ...row.status === "moved" && row.moved_to !== null ? { movedTo: row.moved_to } : {},
  createdAt: row.created_at,
});

/** `/` is not allowed in ids, so the pair reads back unambiguously. */
const grantTarget = (principalId: string, inboxId: string) => ({ type: "grant", id: `${principalId}/${inboxId}` });

const grantView = (row: Grants.GrantRow): GrantV1 => ({
  principalId: row.principal_id,
  inboxId: row.inbox_id,
  scopes: [...Grants.scopeList(row.scopes)] satisfies Array<GrantScopeV1>,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const controlAuditView = (row: ControlAuditRow): ControlAuditEntryV1 => ({
  at: row.at,
  actorUserId: row.actor_user_id,
  actorRole: row.actor_role as ActorRole | null,
  impersonating: row.impersonating === null ? null : row.impersonating === 1,
  caller: row.caller,
  requestId: row.request_id,
  traceId: row.trace_id,
  correlationId: row.correlation_id,
  method: row.method,
  targetType: row.target_type,
  targetId: row.target_id,
  outcome: row.outcome as ControlAuditEntryV1["outcome"],
  details: row.details === null ? null : JSON.parse(row.details) as ControlAuditEntryV1["details"],
});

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
