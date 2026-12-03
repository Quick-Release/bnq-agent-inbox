/**
 * Provisioning contract between Banquinha and bnq-agent-inbox (ADR 0004).
 *
 * This file is the contract. It has no imports, so Banquinha copies it as is
 * into `@banquinha/contracts`; both sides check its SHA-256. Change it only
 * compatibly: add methods or optional fields, or add a new `schemaVersion`
 * and accept both, because the two Workers deploy separately.
 *
 * Every method takes the context first, then one versioned input object, and
 * answers a `ProvisioningResult`: expected failures are values, never thrown.
 */

/** Props on the service binding name only the calling Worker. */
export interface ProvisioningCallerProps {
  readonly caller: ProvisioningCaller;
}

export const PROVISIONING_CALLERS = ["banquinha-dashboard"] as const;
export type ProvisioningCaller = (typeof PROVISIONING_CALLERS)[number];

export const ACTOR_ROLES = ["owner", "admin", "member", "viewer"] as const;
export type ActorRole = (typeof ACTOR_ROLES)[number];

/**
 * Ids in the context: 1 to 128 characters of letters, digits and `_ . : -`,
 * starting with a letter or digit.
 */
export const SAFE_ID_PATTERN = "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$";

/** Server-owned identity of a call, built by Banquinha; never browser-derived. */
export interface ProvisioningContextV1 {
  readonly schemaVersion: 1;
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly actorRole: ActorRole;
  readonly impersonating: boolean;
  readonly requestId: string;
  readonly traceId?: string;
  readonly correlationId?: string;
}

export const ERROR_CODES = [
  "not_found",
  "invalid_input",
  "address_unavailable",
  "limit_reached",
  "invalid_state",
  "forbidden",
  "unavailable",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type AddressUnavailableReason = "invalid" | "reserved" | "taken";

export interface ProvisioningError {
  readonly code: ErrorCode;
  readonly message: string;
  /** Only with `address_unavailable`. */
  readonly reason?: AddressUnavailableReason;
}

export type ProvisioningResult<T extends object> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly error: ProvisioningError };

export const POLICY_MODES = ["allowlist", "any_authenticated"] as const;
export type PolicyModeV1 = (typeof POLICY_MODES)[number];

// Inputs

export interface CreateInboxInputV1 {
  readonly schemaVersion: 1;
  readonly localPart: string;
}

/** The name is lower-cased before any check, as `createInbox` does. */
export interface IsAddressAvailableInputV1 {
  readonly schemaVersion: 1;
  readonly localPart: string;
}

export interface InboxRefInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
}

export interface SetPolicyModeInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  readonly mode: PolicyModeV1;
}

export interface AllowlistEntriesInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  /** Whole addresses or whole domains; 1 to 100 entries. */
  readonly entries: ReadonlyArray<string>;
}

export interface QuarantineCursorV1 {
  readonly receivedAt: number;
  readonly id: string;
}

export interface ListQuarantineInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  /** 1 to 100; 50 when left out. */
  readonly limit?: number;
  readonly cursor?: QuarantineCursorV1;
}

// Outputs

export interface CreatedInboxV1 {
  readonly inboxId: string;
  readonly localPart: string;
  readonly address: string;
  readonly createdAt: number;
}

/** `reason` only when not available; a failed host check is the error `unavailable` instead. */
export interface AddressAvailabilityV1 {
  readonly available: boolean;
  readonly reason?: AddressUnavailableReason;
}

export interface SenderPolicyV1 {
  readonly mode: PolicyModeV1;
  readonly allowlist: ReadonlyArray<string>;
}

/** Quarantine metadata only: no subject, body or display name (ADR 0007). */
export interface QuarantineMetadataV1 {
  readonly author_mailbox: string | null;
  readonly authentication_verdict: string | null;
  readonly quarantine_reason: string | null;
  readonly raw_size: number;
  readonly received_at: number;
  readonly body_dropped: boolean;
}

export interface QuarantineUsageV1 {
  readonly messages: number;
  readonly bytes: number;
  readonly evictions: number;
  readonly stubs: number;
}

export interface QuarantinePageV1 {
  readonly messages: ReadonlyArray<QuarantineMetadataV1>;
  readonly nextCursor: QuarantineCursorV1 | null;
  readonly usage: QuarantineUsageV1;
}

/** Counts and bytes of one kind of stored mail in an inbox. */
export interface MailUsageV1 {
  readonly messages: number;
  readonly bytes: number;
}

/**
 * An inbox's health as counts only: never a subject, sender or body, since
 * Banquinha sees no delivered mail (ADR 0007). Quarantine counts cover full
 * quarantined messages, the ones that use the budget; stubs do not.
 */
export interface InboxStatusV1 {
  readonly delivered: MailUsageV1;
  readonly quarantine: MailUsageV1 & { readonly budget: MailUsageV1 };
  /** True while delivered mail exceeds the storage quota, so new mail is deferred. */
  readonly overQuota: boolean;
  /** When the newest delivered message was delivered; `null` before any. */
  readonly lastDeliveredAt: number | null;
}

// Method table

export interface ProvisioningMethodsV1 {
  createInbox(ctx: ProvisioningContextV1, input: CreateInboxInputV1): Promise<ProvisioningResult<CreatedInboxV1>>;
  isAddressAvailable(ctx: ProvisioningContextV1, input: IsAddressAvailableInputV1): Promise<ProvisioningResult<AddressAvailabilityV1>>;
  getSenderPolicy(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<SenderPolicyV1>>;
  setPolicyMode(ctx: ProvisioningContextV1, input: SetPolicyModeInputV1): Promise<ProvisioningResult<{}>>;
  addAllowlistEntries(ctx: ProvisioningContextV1, input: AllowlistEntriesInputV1): Promise<ProvisioningResult<{}>>;
  removeAllowlistEntries(ctx: ProvisioningContextV1, input: AllowlistEntriesInputV1): Promise<ProvisioningResult<{}>>;
  listQuarantine(ctx: ProvisioningContextV1, input: ListQuarantineInputV1): Promise<ProvisioningResult<QuarantinePageV1>>;
  /**
   * Stops intake only: new mail is refused, agents keep reading and acting.
   * `invalid_state` unless the inbox is active.
   */
  pauseInbox(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<{}>>;
  /**
   * Lets mail in again; the next scheduled sweep stores any mail held while
   * paused, however long the pause. `invalid_state` unless the inbox is paused.
   */
  resumeInbox(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<{}>>;
  /** `invalid_state` for a deleted inbox. */
  getInboxStatus(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<InboxStatusV1>>;
}

export type ProvisioningMethodName = keyof ProvisioningMethodsV1;

/** Reads are open to every role, impersonating or not; writes need owner or admin, never impersonating. */
export const PROVISIONING_METHODS = {
  createInbox: "write",
  isAddressAvailable: "read",
  getSenderPolicy: "read",
  setPolicyMode: "write",
  addAllowlistEntries: "write",
  removeAllowlistEntries: "write",
  listQuarantine: "read",
  pauseInbox: "write",
  resumeInbox: "write",
  getInboxStatus: "read",
} as const satisfies Record<ProvisioningMethodName, "read" | "write">;
