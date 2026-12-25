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

/**
 * The purpose is organization-written and shown to agents as data: 1 to 500
 * characters after NFC and the removal of control, bidi and invisible
 * characters, and of leading and trailing white space. The policy mode is
 * `allowlist` when left out.
 */
export interface CreateInboxInputV1 {
  readonly schemaVersion: 1;
  readonly localPart: string;
  readonly purpose: string;
  readonly policyMode?: PolicyModeV1;
  /**
   * How many days the inbox keeps delivered mail, from delivery, and
   * quarantine stubs, from arrival: whole days, 90 when left out; outside
   * 7 to 730 is `invalid_input`.
   */
  readonly retentionDays?: number;
}

export interface InboxCursorV1 {
  readonly createdAt: number;
  readonly inboxId: string;
}

export interface ListInboxesInputV1 {
  readonly schemaVersion: 1;
  /** 1 to 100; 50 when left out. */
  readonly limit?: number;
  readonly cursor?: InboxCursorV1;
  /** Deleted inboxes are left out unless asked for. */
  readonly includeDeleted?: boolean;
  /**
   * Only inboxes whose address is on this domain, as addresses show it: the
   * shared domain (such as `bnq.pt`) or the organization's custom mail domain.
   * A DNS name of at most 253 characters, lower-cased before matching; `""`
   * or anything else that is not a domain is `invalid_input`. A domain the
   * organization has no inbox on gives an empty page. Older services refuse
   * the key as `invalid_input`.
   */
  readonly domain?: string;
}

export interface ListMailDomainsInputV1 {
  readonly schemaVersion: 1;
}

/**
 * Changes the purpose (same rules as at create) and, when given, the retention
 * period (same bounds as at create; a shorter period applies to stored mail at
 * the next scheduled run). The address never changes.
 */
export interface UpdateInboxInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  readonly purpose: string;
  readonly retentionDays?: number;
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

/** Names, descriptions and labels may hold no control characters. */
export interface CreatePrincipalInputV1 {
  readonly schemaVersion: 1;
  /** 1 to 100 characters. */
  readonly name: string;
  /** Up to 500 characters. */
  readonly description?: string;
}

export interface PrincipalCursorV1 {
  readonly createdAt: number;
  readonly principalId: string;
}

export interface ListPrincipalsInputV1 {
  readonly schemaVersion: 1;
  /** 1 to 100; 50 when left out. */
  readonly limit?: number;
  readonly cursor?: PrincipalCursorV1;
  /** Deleted principals are left out unless asked for. */
  readonly includeDeleted?: boolean;
}

export interface PrincipalRefInputV1 {
  readonly schemaVersion: 1;
  readonly principalId: string;
}

export interface IssueCredentialInputV1 {
  readonly schemaVersion: 1;
  readonly principalId: string;
  /** 1 to 100 characters. */
  readonly label?: string;
  /** Whole days, 90 when left out; over the maximum (365) is `invalid_input`. */
  readonly ttlDays?: number;
}

export interface RotateCredentialInputV1 {
  readonly schemaVersion: 1;
  readonly keyId: string;
  /** How long the old credential keeps working: 24 hours when left out; over the maximum (7 days) is `invalid_input`. */
  readonly overlapSeconds?: number;
}

export interface CredentialRefInputV1 {
  readonly schemaVersion: 1;
  readonly keyId: string;
}

export interface CredentialCursorV1 {
  readonly createdAt: number;
  readonly keyId: string;
}

/** A `PrincipalRefInputV1` is one too: the first page at the default size. */
export interface ListCredentialsInputV1 {
  readonly schemaVersion: 1;
  readonly principalId: string;
  /** 1 to 100; 50 when left out. */
  readonly limit?: number;
  readonly cursor?: CredentialCursorV1;
}

export const GRANT_SCOPES = ["read", "act", "delete"] as const;
/**
 * `read`: list, search and read mail. `act`: change state, labels, decisions;
 * needs `read` too (ADR 0006). `delete`: delete finished messages (agent
 * deletion); needs both `read` and `act` (ADR 0018).
 */
export type GrantScopeV1 = (typeof GRANT_SCOPES)[number];

/**
 * Sets the principal's scopes on the inbox, replacing any it had: `["read"]`,
 * `["read", "act"]` or `["read", "act", "delete"]`, in any order, each scope
 * once. `act` without `read`, or `delete` without both, is `invalid_input`.
 */
export interface SetGrantInputV1 {
  readonly schemaVersion: 1;
  readonly principalId: string;
  readonly inboxId: string;
  readonly scopes: ReadonlyArray<GrantScopeV1>;
}

export interface GrantRefInputV1 {
  readonly schemaVersion: 1;
  readonly principalId: string;
  readonly inboxId: string;
}

/**
 * A grant's place in the listing order: its creation time, then the pair that
 * names it. Replacing a grant's scopes keeps its `createdAt`, so a cursor stays
 * valid across `setGrant`; a removed and re-set grant is a new one and comes later.
 */
export interface GrantCursorV1 {
  readonly createdAt: number;
  readonly principalId: string;
  readonly inboxId: string;
}

/** Exactly one of `principalId` or `inboxId`. `limit` is 1 to 100, 50 when left out. */
export type ListGrantsInputV1 =
  | { readonly schemaVersion: 1; readonly principalId: string; readonly limit?: number; readonly cursor?: GrantCursorV1 }
  | { readonly schemaVersion: 1; readonly inboxId: string; readonly limit?: number; readonly cursor?: GrantCursorV1 };

/** A row's place in an audit listing, newest first: its time, then its id. */
export interface AuditCursorV1 {
  readonly at: number;
  readonly id: number;
}

export const ACT_OUTCOMES = [
  "applied",
  "no_op",
  "replayed",
  "not_found",
  "version_mismatch",
  "idempotency_key_reused",
  "daily_budget_exhausted",
  "label_limit_exceeded",
  "invalid_supersedes",
  "invalid_state",
] as const;
/** What became of one agent act: `applied` changed the message; every other outcome changed nothing. */
export type ActOutcomeV1 = (typeof ACT_OUTCOMES)[number];

export interface ListInboxActivityInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  /** 1 to 100; 50 when left out. */
  readonly limit?: number;
  readonly cursor?: AuditCursorV1;
  /** Only this principal's acts. */
  readonly principalId?: string;
  /** Only acts with this outcome. */
  readonly outcome?: ActOutcomeV1;
}

/**
 * UTC days as `YYYY-MM-DD`, both included: at most 31 days, `from` not after
 * `to`; otherwise `invalid_input`.
 */
export interface GetInboxUsageInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  readonly from: string;
  readonly to: string;
}

export interface ListControlAuditInputV1 {
  readonly schemaVersion: 1;
  /** 1 to 100; 50 when left out. */
  readonly limit?: number;
  readonly cursor?: AuditCursorV1;
  /** Only rows of this method, such as `createInbox` or a scheduled run's `purgeInbox`. */
  readonly method?: string;
  /**
   * Only rows about this target: an inbox, principal or credential id,
   * `principalId/inboxId` for a grant, or `inboxId/subscriptionId` for a
   * feed subscription.
   */
  readonly targetId?: string;
}

/** A found message's place in a `findMessages` listing, oldest first: its arrival, then its id. */
export interface FoundMessageCursorV1 {
  readonly receivedAt: number;
  readonly messageId: string;
}

/**
 * `sender` is one address, matched without regard to case against each
 * message's envelope sender and its `From:` author address; at most 320
 * characters, with an `@` that has something other than white space on each
 * side (else `invalid_input`).
 */
export interface FindMessagesInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  readonly sender: string;
  /** 1 to 100; 50 when left out. */
  readonly limit?: number;
  readonly cursor?: FoundMessageCursorV1;
}

/**
 * Exactly one of `messageIds` (1 to 500 ids) or `sender` (as in
 * `findMessages`; at most 500 of its messages per call, oldest first).
 */
export type EraseMessagesInputV1 =
  | { readonly schemaVersion: 1; readonly inboxId: string; readonly messageIds: ReadonlyArray<string> }
  | { readonly schemaVersion: 1; readonly inboxId: string; readonly sender: string };

/** 1 to 500 ids of messages pending deletion (ADR 0018), as `findMessages` lists them. */
export interface RestoreMessagesInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  readonly messageIds: ReadonlyArray<string>;
}

/**
 * A feed URL (ADR 0016): at most 2048 characters, `https:` on the default
 * port, no user name or password, and a host that is a DNS name with at
 * least one dot: not an IP address in any notation, not `localhost`, and
 * none of the service's own domains or any custom mail domain. The URL is
 * normalised before it is stored and compared (host lower-cased, a trailing
 * dot, a default `:443` and the fragment dropped); a URL the inbox already
 * follows after that is `invalid_input` too.
 */
export interface AddFeedSubscriptionInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  readonly url: string;
}

export interface FeedSubscriptionRefInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  readonly subscriptionId: string;
}

// Outputs

export const INBOX_STATUSES = ["active", "paused", "deleted"] as const;
/** Inbox status: `active` accepts mail, `paused` refuses new mail, `deleted` is gone and its address is a tombstone. */
export type InboxStatusNameV1 = (typeof INBOX_STATUSES)[number];

/**
 * An inbox as the dashboard shows it. `deletedAt` only on a deleted inbox;
 * `purgedAt` only once its purge has run to the end, Banquinha's
 * confirmation. The purge clears the purpose: `""` from then on (kept a
 * string, a compatible change under ADR 0004; `purgedAt` says why it is empty).
 */
export interface InboxViewV1 {
  readonly inboxId: string;
  readonly address: string;
  readonly purpose: string;
  readonly status: InboxStatusNameV1;
  readonly createdAt: number;
  readonly deletedAt?: number;
  readonly purgedAt?: number;
  /** The retention period in days. */
  readonly retentionDays: number;
}

export interface CreatedInboxV1 {
  readonly inbox: InboxViewV1;
}

export interface InboxResultV1 {
  readonly inbox: InboxViewV1;
}

/** `deletedAt` is the first delete's time; a repeated delete returns the same. */
export interface DeletedInboxV1 {
  readonly inboxId: string;
  readonly deletedAt: number;
}

export interface InboxListV1 {
  /** Organization's server-selected domain for new inboxes; older services omit this. */
  readonly mailDomain?: string;
  readonly inboxes: ReadonlyArray<InboxViewV1>;
  readonly nextCursor: InboxCursorV1 | null;
}

export const MAIL_DOMAIN_RECIPIENT_STATES = ["available", "in_use", "tombstoned"] as const;
/**
 * `available`: approved and never used, so `createInbox` may take it while the
 * domain is enabled. `in_use`: an active or paused inbox holds it, or one still
 * being created. `tombstoned`: its inbox was deleted; it can never be used again.
 */
export type MailDomainRecipientStateV1 = (typeof MAIL_DOMAIN_RECIPIENT_STATES)[number];

/** A local part an operator approved on a custom mail domain (ADR 0013). */
export interface MailDomainRecipientV1 {
  readonly localPart: string;
  /** `localPart@domain`. */
  readonly address: string;
  readonly approvedAt: number;
  readonly state: MailDomainRecipientStateV1;
  /**
   * The inbox holding it, or that held it before it was tombstoned. Left out
   * while `available`, and for an inbox still being created or abandoned
   * before it was (such an inbox is hidden from every other method too).
   */
  readonly inboxId?: string;
}

/**
 * One of the organization's custom mail domains, registered by an operator.
 * While `enabled` is false, mail to it is refused and `createInbox` and
 * `isAddressAvailable` answer `unavailable`; existing inboxes stay.
 */
export interface MailDomainV1 {
  readonly domain: string;
  readonly enabled: boolean;
  readonly verifiedAt: number;
  /** Ordered by local part. */
  readonly recipients: ReadonlyArray<MailDomainRecipientV1>;
}

/**
 * Custom mail domains only: empty when the organization uses the shared
 * domain alone (`InboxListV1.mailDomain` names the default for new inboxes).
 */
export interface MailDomainListV1 {
  readonly mailDomains: ReadonlyArray<MailDomainV1>;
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
  /**
   * How many delivered messages an agent has marked `needs_human`, as of
   * now. A count only: which messages, who wrote them and why stay with the
   * agent API.
   */
  readonly needsHuman: number;
  /** The storage quota on delivered mail, in bytes. */
  readonly storageQuotaBytes: number;
  /** The retention period in days. */
  readonly retentionDays: number;
}

/** An agent principal (ADR 0006). A deleted one is kept for the audit, with `deletedAt` set. */
export interface PrincipalV1 {
  readonly principalId: string;
  readonly name: string;
  readonly description: string | null;
  readonly createdAt: number;
  readonly deletedAt: number | null;
}

export interface CreatedPrincipalV1 {
  readonly principal: PrincipalV1;
}

export interface PrincipalListV1 {
  readonly principals: ReadonlyArray<PrincipalV1>;
  readonly nextCursor: PrincipalCursorV1 | null;
}

/** A credential as anyone may see it: its public key id, never the token or its hash. */
export interface CredentialV1 {
  readonly keyId: string;
  readonly principalId: string;
  readonly label: string | null;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly revokedAt: number | null;
  readonly lastUsedAt: number | null;
}

/** `token` appears only in this reply: shown once, never stored by either side. */
export interface IssuedCredentialV1 {
  readonly token: string;
  readonly credential: CredentialV1;
}

export interface RotatedCredentialV1 extends IssuedCredentialV1 {
  /** The rotated credential, with its shortened expiry. */
  readonly previous: CredentialV1;
}

export interface CredentialListV1 {
  readonly credentials: ReadonlyArray<CredentialV1>;
  readonly nextCursor: CredentialCursorV1 | null;
}

/** One principal's scopes on one inbox, in `read`, `act`, `delete` order. */
export interface GrantV1 {
  readonly principalId: string;
  readonly inboxId: string;
  readonly scopes: ReadonlyArray<GrantScopeV1>;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface GrantResultV1 {
  readonly grant: GrantV1;
}

export interface GrantListV1 {
  readonly grants: ReadonlyArray<GrantV1>;
  readonly nextCursor: GrantCursorV1 | null;
}

export const AGENT_STATES = ["new", "processed", "ignored", "needs_human"] as const;
/** The shared state agents give a delivered message (ADR 0009). */
export type AgentStateV1 = (typeof AGENT_STATES)[number];

/** What an applied or no-op `set_state` recorded. */
export interface SetStateDetailsV1 {
  readonly from: AgentStateV1;
  readonly to: AgentStateV1;
}

/** Label names an act added and removed; erasing the message empties both. */
export interface LabelDetailsV1 {
  readonly labelsAdded: ReadonlyArray<string>;
  readonly labelsRemoved: ReadonlyArray<string>;
}

/** The message state an agent deleted a message in (`processed` or `ignored`, ADR 0018). */
export interface DeleteMessageDetailsV1 {
  readonly state: AgentStateV1;
}

/** A decision's ids and its edits; never its summary or data (ADR 0009). */
export interface DecisionDetailsV1 extends LabelDetailsV1 {
  readonly decisionId: string;
  readonly supersedes: string | null;
  readonly stateFrom: AgentStateV1 | null;
  readonly stateTo: AgentStateV1 | null;
}

interface InboxActivityFieldsV1 {
  readonly at: number;
  readonly principalId: string;
  readonly keyId: string;
  /** `null` when no delivered message matched the act. */
  readonly messageId: string | null;
  readonly outcome: ActOutcomeV1;
  /** The inbox-wide change sequence an applied act took; `null` otherwise. */
  readonly changeSequence: number | null;
}

/**
 * One agent act on an inbox, from the act audit: no free text (ADR 0009).
 * `details` is set for `applied` and `no_op`, `null` for every other outcome.
 * `labels` covers every label edit, on HTTP and MCP alike.
 */
export type InboxActivityV1 = InboxActivityFieldsV1 & (
  | { readonly operation: "set_state"; readonly details: SetStateDetailsV1 | null }
  | { readonly operation: "labels"; readonly details: LabelDetailsV1 | null }
  | { readonly operation: "record_decision"; readonly details: DecisionDetailsV1 | null }
  | { readonly operation: "delete_message"; readonly details: DeleteMessageDetailsV1 | null }
);

export interface InboxActivityPageV1 {
  readonly activity: ReadonlyArray<InboxActivityV1>;
  readonly nextCursor: AuditCursorV1 | null;
}

/** Successful agent reads of one operation (such as `get_message`) by one principal on one UTC day. */
export interface ReadUsageV1 {
  readonly day: string;
  readonly principalId: string;
  readonly operation: string;
  readonly reads: number;
}

/** Applied agent acts by one principal on one UTC day. */
export interface ActUsageV1 {
  readonly day: string;
  readonly principalId: string;
  readonly applied: number;
}

/** Only days and principals with a count appear; ordered by day, then principal (then operation). */
export interface InboxUsageV1 {
  readonly reads: ReadonlyArray<ReadUsageV1>;
  readonly acts: ReadonlyArray<ActUsageV1>;
}

/** One value in a control-audit row's details: flat, never a nested object. */
export type AuditValueV1 = string | number | boolean | null | ReadonlyArray<string>;

/**
 * One control-audit row of the organization. Calls through this entrypoint
 * fill the actor fields; rows of background work (`caller` such as
 * `scheduled`) leave them `null`. `details` never holds mail or secrets.
 */
export interface ControlAuditEntryV1 {
  readonly at: number;
  readonly actorUserId: string | null;
  readonly actorRole: ActorRole | null;
  readonly impersonating: boolean | null;
  readonly caller: string;
  readonly requestId: string | null;
  readonly traceId: string | null;
  readonly correlationId: string | null;
  readonly method: string;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly outcome: "ok" | ErrorCode;
  readonly details: { readonly [key: string]: AuditValueV1 } | null;
}

export interface ControlAuditPageV1 {
  readonly entries: ReadonlyArray<ControlAuditEntryV1>;
  readonly nextCursor: AuditCursorV1 | null;
}

export const FOUND_MESSAGE_KINDS = ["delivered", "quarantined", "stub", "pending_deletion"] as const;
/**
 * `quarantined` holds its content; a `stub` is a quarantined message whose
 * content was dropped. `pending_deletion` is a delivered message an agent
 * deleted (ADR 0018): hidden from agents, erased 24 hours after the deletion
 * unless restored (`restoreMessages`).
 */
export type FoundMessageKindV1 = (typeof FOUND_MESSAGE_KINDS)[number];

/**
 * One message of an inbox as `findMessages` shows it: metadata only, never a
 * subject, body, address or decision text. `labels`, `readers` and
 * `decisions` are missing only from a provider older than them: read a
 * missing value as "not reported", not as empty or 0.
 */
export interface FoundMessageV1 {
  readonly messageId: string;
  readonly receivedAt: number;
  /** When it was delivered or released; `null` while quarantined. */
  readonly deliveredAt: number | null;
  readonly kind: FoundMessageKindV1;
  readonly rawSize: number;
  /** Attachments still stored: 0 for a stub. */
  readonly attachments: number;
  /**
   * The shared agent state of a delivered message, or of one pending
   * deletion (the state a restore returns it in); `null` otherwise.
   */
  readonly state: AgentStateV1 | null;
  /**
   * Current labels, by name (at most 32); empty unless delivered or pending
   * deletion. Removed labels are not listed.
   */
  readonly labels?: ReadonlyArray<string>;
  /**
   * Agent principals that read its body or attachments, by principal id;
   * empty unless delivered or pending deletion.
   */
  readonly readers?: ReadonlyArray<FoundMessageReaderV1>;
  /**
   * How many decisions agents recorded on it; 0 unless delivered or pending
   * deletion. Their text never comes here: the organization's own agent
   * lists them (`list_decisions`).
   */
  readonly decisions?: number;
  /** Who deleted it and when: set exactly when `kind` is `pending_deletion`. */
  readonly pendingDeletion?: FoundMessageDeletionV1;
}

/** An agent deletion awaiting erasure (ADR 0018): the deleting agent principal and the time. */
export interface FoundMessageDeletionV1 {
  readonly principalId: string;
  readonly deletedAt: number;
}

/** One agent principal's first and last read of a found message's body or attachments. */
export interface FoundMessageReaderV1 {
  readonly principalId: string;
  readonly firstAt: number;
  readonly lastAt: number;
}

export interface FoundMessagesPageV1 {
  readonly messages: ReadonlyArray<FoundMessageV1>;
  readonly nextCursor: FoundMessageCursorV1 | null;
}

/**
 * What one `restoreMessages` call returned to agents. `skipped` counts given
 * ids (each once) that named no message pending deletion: erased, unknown,
 * never deleted, or already restored (a repeated call skips what the first
 * one restored).
 */
export interface RestoredMessagesV1 {
  readonly restored: number;
  readonly skipped: number;
}

/** One agent principal's first and last read of an erased message's body or attachments. */
export interface MessageReaderV1 {
  readonly messageId: string;
  readonly principalId: string;
  readonly firstAt: number;
  readonly lastAt: number;
}

/**
 * What one `eraseMessages` call removed. `skipped` counts given ids that
 * named no message (already erased, expired or never there). `more` is true
 * when a by-sender call left messages from that sender for another call.
 */
export interface ErasedMessagesV1 {
  readonly erased: number;
  readonly skipped: number;
  /**
   * For telling each recipient about the erasure (GDPR Art. 19). After an
   * `unavailable` answer, the repeated call returns the first call's readers.
   */
  readonly readers: ReadonlyArray<MessageReaderV1>;
  readonly more: boolean;
  /**
   * Allowlist-history entries naming the sender (exactly, case ignored) that
   * this call replaced with `<erased>`: 0 for an erasure by ids, when nothing
   * matched, and on later calls for the same sender. Missing only from a
   * provider older than this field, which never replaced any: read a missing
   * value as "not reported", not as 0.
   *
   * After an `unavailable` answer, the repeated call reports 0 when the
   * first call had already applied its erasure (its replacements stand, and
   * the repeated call records them in the erasure ledger). An `unavailable`
   * that came before the erasure applied, such as in the inbox lookup, left
   * nothing replaced, so the repeated call replaces and counts them.
   */
  readonly allowlistEntriesErased?: number;
}

export const FEED_SUBSCRIPTION_STATUSES = ["active", "failing", "disabled", "gone", "moved"] as const;
/**
 * `active`: fetched on schedule. `failing`: recent fetches failed; still
 * retried. `disabled`: failed too long; no longer fetched. `gone`: the
 * publisher removed the feed (`410`). `moved`: the feed moved permanently to
 * another host; not fetched until the new URL is added as a new subscription.
 */
export type FeedSubscriptionStatusV1 = (typeof FEED_SUBSCRIPTION_STATUSES)[number];

export const FEED_ERROR_REASONS = [
  "timeout",
  "network_error",
  "http_status",
  "too_large",
  "too_many_entries",
  "invalid_feed",
  "url_refused",
  "redirect_refused",
  "too_many_redirects",
  "platform_refused",
  "rate_limited",
] as const;
/**
 * Why the last fetch failed: `http_status` an unexpected status code,
 * `too_large` a body over the size cap, `too_many_entries` too many entries
 * to parse, `url_refused` the subscription's own URL is now refused by the
 * rules (it names one of the service's domains added since), `redirect_refused`
 * a redirect to a URL the rules refuse,
 * `platform_refused` Cloudflare refused the target, `rate_limited` the host
 * answered `429` or `503`.
 */
export type FeedErrorReasonV1 = (typeof FEED_ERROR_REASONS)[number];

/** One feed an inbox follows (ADR 0016). Times are `null` until the first fetch. */
export interface FeedSubscriptionV1 {
  readonly subscriptionId: string;
  readonly inboxId: string;
  /** The normalised feed URL. */
  readonly url: string;
  readonly status: FeedSubscriptionStatusV1;
  /** When the last fetch ended, whatever its outcome. */
  readonly lastFetchedAt: number | null;
  readonly lastSuccessAt: number | null;
  /** Why the last fetch failed; `null` after a success or before any fetch. */
  readonly lastError: FeedErrorReasonV1 | null;
  /** Only while `moved`: where the feed moved permanently. */
  readonly movedTo?: string;
  readonly createdAt: number;
}

export interface FeedSubscriptionResultV1 {
  readonly subscription: FeedSubscriptionV1;
}

/** Oldest first; an inbox has few subscriptions, so the list is not paged. */
export interface FeedSubscriptionListV1 {
  readonly subscriptions: ReadonlyArray<FeedSubscriptionV1>;
}

// Attended inboxes: people read and answer the mail in Banquinha (ADR 0019)

export const ATTENDED_VIEWS = ["waiting", "set_aside", "handled"] as const;
/**
 * `waiting`: needs a person, oldest first. `set_aside`: an agent judged that
 * no person is needed. `handled`: a person answered or closed it. The last
 * two are newest first.
 */
export type AttendedViewV1 = (typeof ATTENDED_VIEWS)[number];

export interface ListAttendedInboxesInputV1 {
  readonly schemaVersion: 1;
}

export interface AttendedMessageCursorV1 {
  readonly receivedAt: number;
  readonly messageId: string;
}

export interface ListAttendedMessagesInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  readonly view: AttendedViewV1;
  /** 1 to 100; 50 when left out. */
  readonly limit?: number;
  readonly cursor?: AttendedMessageCursorV1;
}

export interface AttendedMessageRefInputV1 {
  readonly schemaVersion: 1;
  readonly inboxId: string;
  readonly messageId: string;
}

export interface OpenAttendedFileInputV1 extends AttendedMessageRefInputV1 {
  /** A file's `index`, or `original` for the whole message as received (`.eml`). */
  readonly file: number | "original";
}

export interface AnswerAttendedMessageInputV1 extends AttendedMessageRefInputV1 {
  /** The person's own words, plain text: 1 to 20,000 characters, not only white space. */
  readonly text: string;
  /** The number of `answers` the person saw when they wrote this one. */
  readonly expectedAnswers: number;
}

export const PRIVACY_REQUEST_TYPES = [
  "access", "rectification", "erasure", "restriction", "portability", "objection", "consent_withdrawal", "other",
] as const;
export type PrivacyRequestTypeV1 = (typeof PRIVACY_REQUEST_TYPES)[number];

export const PRIVACY_REQUEST_RESULTS = ["fulfilled", "partly_fulfilled", "refused", "no_data_held"] as const;
export type PrivacyRequestResultV1 = (typeof PRIVACY_REQUEST_RESULTS)[number];

export interface RecordPrivacyRequestInputV1 extends AttendedMessageRefInputV1 {
  readonly type: PrivacyRequestTypeV1;
  readonly result: PrivacyRequestResultV1;
}

export interface AttendedInboxV1 {
  readonly inboxId: string;
  readonly address: string;
  readonly waiting: number;
  /** Arrival of the oldest waiting message. */
  readonly oldestWaitingAt: number | null;
}

export interface AttendedInboxListV1 {
  readonly inboxes: ReadonlyArray<AttendedInboxV1>;
}

/**
 * One message in a list. `fromAddress`, `fromName` and `subject` are the
 * sender's words: show them as plain text, never as markup, and never log
 * them. They are cleaned of control, bidi and invisible characters.
 */
export interface AttendedMessageSummaryV1 {
  readonly messageId: string;
  readonly receivedAt: number;
  /** One month after arrival: the legal limit if it is a privacy request. */
  readonly answerBy: number;
  /** `null` when the message names no single author. */
  readonly fromAddress: string | null;
  readonly fromName: string | null;
  /** False: nothing proves that `fromAddress` sent it. Say so wherever the address is shown. */
  readonly senderVerified: boolean;
  /** Empty when the message has none. */
  readonly subject: string;
  readonly attachments: number;
  readonly hasDraft: boolean;
  readonly handled: AttendedHandlingV1 | null;
}

/** How a person ended a message, first time. `byUserId` is the acting user of that call. */
export interface AttendedHandlingV1 {
  readonly as: "answered" | "closed";
  readonly at: number;
  readonly byUserId: string;
}

export interface AttendedMessagePageV1 {
  readonly messages: ReadonlyArray<AttendedMessageSummaryV1>;
  /** Messages waiting in the inbox, whatever the view. */
  readonly waiting: number;
  readonly nextCursor: AttendedMessageCursorV1 | null;
}

/** A file of a message: offered as a download only, never opened or shown in the page. */
export interface AttendedFileV1 {
  readonly index: number;
  readonly filename: string;
  /** What the sender claims; never serve the file as this type. */
  readonly declaredType: string;
  readonly size: number;
  /** A kind of file that can run code or hide one that does. No file is scanned. */
  readonly risky: boolean;
}

export interface AttendedAnswerV1 {
  readonly text: string;
  readonly to: string;
  readonly byUserId: string;
  readonly at: number;
  /** False: the send was cut off, so it may or may not have gone out. */
  readonly confirmed: boolean;
}

/** One message in full. Every text field comes from the sender, with the same rules as the summary. */
export interface AttendedMessageV1 extends AttendedMessageSummaryV1 {
  /** The `To` header as written; not necessarily the inbox's address. */
  readonly to: string;
  /** Plain text with line breaks; never HTML. */
  readonly text: string;
  /** Converted from HTML: it can hold text the sender hid. */
  readonly textFromHtml: boolean;
  readonly textTruncated: boolean;
  /** The text and files of old unverified mail were deleted; only headers are left. */
  readonly contentDropped: boolean;
  /** Size of the original message in bytes, for its download; `null` when it was dropped. */
  readonly originalSize: number | null;
  readonly files: ReadonlyArray<AttendedFileV1>;
  /** Where an answer goes, which can differ from `fromAddress`; `null` when it cannot be answered. */
  readonly answerTo: string | null;
  /** Oldest first. */
  readonly answers: ReadonlyArray<AttendedAnswerV1>;
  /** An agent's proposed answer, for a person to check, change and send. */
  readonly draft: string | null;
  readonly proofRecordedAt: number | null;
}

export interface AttendedMessageResultV1 {
  readonly message: AttendedMessageV1;
}

/**
 * A file's bytes. Serve them only as `application/octet-stream` with
 * `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
 */
export interface AttendedFileContentV1 {
  readonly filename: string;
  readonly size: number;
  readonly body: ReadableStream<Uint8Array>;
}

export const ANSWER_OUTCOMES = ["sent", "changed", "no_recipient", "not_delivered", "unconfirmed"] as const;
/**
 * `sent`: handed over for delivery, and the message is handled. Nothing was
 * sent for `changed` (another answer exists since, or this `requestId` was used
 * for another text: reload first), `no_recipient` and `not_delivered` (the
 * address refuses mail). `unconfirmed`: it may or may not have gone out, and the
 * message still waits; sending again takes a new `requestId`.
 */
export type AnswerOutcomeV1 = (typeof ANSWER_OUTCOMES)[number];

export interface AnsweredMessageV1 {
  readonly outcome: AnswerOutcomeV1;
  readonly to: string | null;
}

// Method table

export interface ProvisioningMethodsV1 {
  /**
   * Idempotent per `requestId`: a retry gets the inbox the first call created,
   * whatever its input. `limit_reached` past 50 inboxes not deleted or 20
   * creates in 24 hours. `unavailable` when the inbox could not be set up
   * after its address was claimed: until a retry with the same `requestId`
   * finishes it, the inbox is hidden (`not_found`, not listed, mail refused)
   * yet holds its address and counts toward both limits. An inbox left so for
   * a day is abandoned: the scheduled run deletes it and tombstones its
   * address, and a later retry gets `invalid_state`.
   */
  createInbox(ctx: ProvisioningContextV1, input: CreateInboxInputV1): Promise<ProvisioningResult<CreatedInboxV1>>;
  /** Deleted inboxes too, with `deletedAt`. */
  getInbox(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<InboxResultV1>>;
  /** Oldest first. */
  listInboxes(ctx: ProvisioningContextV1, input: ListInboxesInputV1): Promise<ProvisioningResult<InboxListV1>>;
  /**
   * The organization's custom mail domains (at most one today) and every
   * recipient an operator approved on them, in one unpaged reply. Operators
   * approve at most 50 recipients per registration and a domain rarely has
   * more than a few hundred, so no cursor; a cursor would come as an optional
   * field. Read-only: operators register, approve and disable (ADR 0013).
   */
  listMailDomains(ctx: ProvisioningContextV1, input: ListMailDomainsInputV1): Promise<ProvisioningResult<MailDomainListV1>>;
  /** `invalid_state` for a deleted inbox. */
  updateInbox(ctx: ProvisioningContextV1, input: UpdateInboxInputV1): Promise<ProvisioningResult<InboxResultV1>>;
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
  /**
   * Refuses mail and removes the inbox's grants at once, tombstones its
   * address for good (not even this organization can create it again), then
   * purges its mail and Durable Object in the background. Principals and
   * credentials stay. Repeatable: a second call starts no second purge and
   * returns the same `deletedAt`.
   */
  deleteInbox(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<DeletedInboxV1>>;
  /** `invalid_state` for a deleted inbox. */
  getInboxStatus(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<InboxStatusV1>>;
  /**
   * Idempotent per `requestId`: a retry gets the principal the first call
   * created. `limit_reached` past 50 live principals or 20 creates in 24
   * hours, deleted principals included.
   */
  createPrincipal(ctx: ProvisioningContextV1, input: CreatePrincipalInputV1): Promise<ProvisioningResult<CreatedPrincipalV1>>;
  /** Oldest first. */
  listPrincipals(ctx: ProvisioningContextV1, input: ListPrincipalsInputV1): Promise<ProvisioningResult<PrincipalListV1>>;
  /** Marks the principal deleted, revokes its credentials and removes its grants at once. `invalid_state` if already deleted. */
  deletePrincipal(ctx: ProvisioningContextV1, input: PrincipalRefInputV1): Promise<ProvisioningResult<{}>>;
  /**
   * Not idempotent: a retry issues another credential. `limit_reached` when
   * the principal already has two unexpired, unrevoked credentials.
   */
  issueCredential(ctx: ProvisioningContextV1, input: IssueCredentialInputV1): Promise<ProvisioningResult<IssuedCredentialV1>>;
  /**
   * Issues a new credential (same principal and label, default lifetime) and
   * sets the old one's expiry to `min(its expiry, now + overlap)`.
   * `invalid_state` unless the old one is live; `limit_reached` past two live.
   */
  rotateCredential(ctx: ProvisioningContextV1, input: RotateCredentialInputV1): Promise<ProvisioningResult<RotatedCredentialV1>>;
  /** Takes effect on the next request. Revoking a revoked credential changes nothing and is `ok`. */
  revokeCredential(ctx: ProvisioningContextV1, input: CredentialRefInputV1): Promise<ProvisioningResult<{}>>;
  /** Every credential of the principal, revoked and expired ones included; oldest first. */
  listCredentials(ctx: ProvisioningContextV1, input: ListCredentialsInputV1): Promise<ProvisioningResult<CredentialListV1>>;
  /**
   * Creates or replaces the grant. The principal and the inbox must both be
   * the organization's (`not_found` otherwise); `invalid_state` for a deleted
   * principal, a deleted inbox or an attended inbox, which takes no agent grants.
   */
  setGrant(ctx: ProvisioningContextV1, input: SetGrantInputV1): Promise<ProvisioningResult<GrantResultV1>>;
  /** Takes effect on the next agent request. Removing a grant that does not exist changes nothing and is `ok`. */
  removeGrant(ctx: ProvisioningContextV1, input: GrantRefInputV1): Promise<ProvisioningResult<{}>>;
  /** Oldest first; grants of deleted principals and on deleted inboxes never appear. */
  listGrants(ctx: ProvisioningContextV1, input: ListGrantsInputV1): Promise<ProvisioningResult<GrantListV1>>;
  /** The inbox's act audit, newest first. `invalid_state` for a deleted inbox. */
  listInboxActivity(ctx: ProvisioningContextV1, input: ListInboxActivityInputV1): Promise<ProvisioningResult<InboxActivityPageV1>>;
  /** Read counts and applied acts per UTC day and principal. `invalid_state` for a deleted inbox. */
  getInboxUsage(ctx: ProvisioningContextV1, input: GetInboxUsageInputV1): Promise<ProvisioningResult<InboxUsageV1>>;
  /** The organization's own control-audit rows, newest first. */
  listControlAudit(ctx: ProvisioningContextV1, input: ListControlAuditInputV1): Promise<ProvisioningResult<ControlAuditPageV1>>;
  /**
   * The inbox's messages from one sender (on an attended inbox, also those
   * whose answer goes to that address), delivered, quarantined, stubs and
   * pending deletion, oldest first: metadata only, for an access request.
   * Owner or admin, never impersonating. `invalid_state` for a deleted inbox.
   */
  findMessages(ctx: ProvisioningContextV1, input: FindMessagesInputV1): Promise<ProvisioningResult<FoundMessagesPageV1>>;
  /**
   * Erases messages at once from live storage, with everything derived from
   * them; their act-audit rows stay, with label names cleared. Owner or
   * admin, never impersonating. Repeatable: an erased id is skipped. An
   * `unavailable` answer may follow an applied erasure; repeat the call.
   * `invalid_state` for a deleted inbox.
   *
   * By sender, every call also replaces that exact address (case ignored; a
   * `+tag` address or a domain is another entry) with `<erased>` in the
   * inbox's allowlist history, even when no messages are left. The current
   * allowlist entry stays: removing it, to block the sender, is the
   * organization's separate choice (`removeAllowlistEntries`).
   */
  eraseMessages(ctx: ProvisioningContextV1, input: EraseMessagesInputV1): Promise<ProvisioningResult<ErasedMessagesV1>>;
  /**
   * Undoes agent deletions (ADR 0018) until they are erased, normally 24
   * hours after the deletion: each message pending deletion returns
   * to agents as it was, with its message state, version, labels, decisions
   * and delivery sequence, so a feed position already past it does not
   * deliver it again. An agent may delete it again as before. Ids erased
   * meanwhile, unknown, or not pending deletion are skipped. Repeatable.
   * Owner or admin, never impersonating. `invalid_state` for a deleted inbox.
   */
  restoreMessages(ctx: ProvisioningContextV1, input: RestoreMessagesInputV1): Promise<ProvisioningResult<RestoredMessagesV1>>;
  /**
   * The inbox follows a feed (ADR 0016): the first successful fetch records
   * every entry it lists as seen and delivers none; only entries that appear
   * after it arrive, as messages. An entry published between this call and
   * that fetch is therefore not delivered. Checks the URL only; nothing is fetched during
   * the call, and the first fetch is due at once, so read the status with
   * `listFeedSubscriptions`. Idempotent per `requestId`: a retry gets the
   * subscription the first call created, whatever its input; once that
   * subscription was removed, a retry is `invalid_state` and adds nothing.
   * `invalid_input` for a URL the rules refuse or the inbox already follows;
   * `limit_reached` past 10 subscriptions on the inbox (a config value); `invalid_state`
   * unless the inbox is active.
   */
  addFeedSubscription(ctx: ProvisioningContextV1, input: AddFeedSubscriptionInputV1): Promise<ProvisioningResult<FeedSubscriptionResultV1>>;
  /** The inbox's subscriptions, oldest first. `invalid_state` for a deleted inbox. */
  listFeedSubscriptions(ctx: ProvisioningContextV1, input: InboxRefInputV1): Promise<ProvisioningResult<FeedSubscriptionListV1>>;
  /**
   * Stops fetching the feed; items already delivered stay until their
   * retention period ends. Removing a subscription that is not there changes
   * nothing and is `ok`. Deleting the inbox removes its subscriptions.
   */
  removeFeedSubscription(ctx: ProvisioningContextV1, input: FeedSubscriptionRefInputV1): Promise<ProvisioningResult<{}>>;
  /**
   * The organization's attended inboxes (ADR 0019), by address. An operator
   * makes an inbox attended. This and the six methods below are for the
   * organization's owners and admins, never impersonating; on an inbox that is
   * not attended they answer `not_found`, so no other mail can be read here.
   * The acting user of every call is in the control audit; no text ever is.
   */
  listAttendedInboxes(ctx: ProvisioningContextV1, input: ListAttendedInboxesInputV1): Promise<ProvisioningResult<AttendedInboxListV1>>;
  listAttendedMessages(ctx: ProvisioningContextV1, input: ListAttendedMessagesInputV1): Promise<ProvisioningResult<AttendedMessagePageV1>>;
  getAttendedMessage(ctx: ProvisioningContextV1, input: AttendedMessageRefInputV1): Promise<ProvisioningResult<AttendedMessageResultV1>>;
  /** `not_found` too when the content was dropped or there is no such file. */
  openAttendedFile(ctx: ProvisioningContextV1, input: OpenAttendedFileInputV1): Promise<ProvisioningResult<AttendedFileContentV1>>;
  /**
   * Sends a person's answer from the inbox's address to `answerTo`, with the
   * original quoted, and ends the wait. Idempotent per `requestId`, so use one
   * per written answer, not one per try: `unavailable` means nothing was
   * recorded as sent, and the same `requestId` may be tried again. A handled
   * message can be answered again.
   */
  answerAttendedMessage(ctx: ProvisioningContextV1, input: AnswerAttendedMessageInputV1): Promise<ProvisioningResult<AnsweredMessageV1>>;
  /** No answer needed. Closing a handled message changes nothing and is `ok`. */
  closeAttendedMessage(ctx: ProvisioningContextV1, input: AttendedMessageRefInputV1): Promise<ProvisioningResult<{}>>;
  /**
   * Keeps proof, for 10 years, that a privacy request was dealt with: the
   * message's id, the dates, this type and result, and the contact; no text.
   * It cannot be changed or deleted, so ask the person to confirm. Ends the
   * wait. `invalid_state` when the message already has one.
   */
  recordPrivacyRequest(ctx: ProvisioningContextV1, input: RecordPrivacyRequestInputV1): Promise<ProvisioningResult<{}>>;
}

export type ProvisioningMethodName = keyof ProvisioningMethodsV1;

/**
 * Reads are open to every role, impersonating or not; writes need owner or
 * admin, never impersonating. Restricted reads change nothing but are limited
 * as writes are, because they serve data-subject requests or show mail.
 */
export const PROVISIONING_METHODS = {
  createInbox: "write",
  getInbox: "read",
  listInboxes: "read",
  listMailDomains: "read",
  updateInbox: "write",
  isAddressAvailable: "read",
  getSenderPolicy: "read",
  setPolicyMode: "write",
  addAllowlistEntries: "write",
  removeAllowlistEntries: "write",
  listQuarantine: "read",
  pauseInbox: "write",
  resumeInbox: "write",
  deleteInbox: "write",
  getInboxStatus: "read",
  createPrincipal: "write",
  listPrincipals: "read",
  deletePrincipal: "write",
  issueCredential: "write",
  rotateCredential: "write",
  revokeCredential: "write",
  listCredentials: "read",
  setGrant: "write",
  removeGrant: "write",
  listGrants: "read",
  listInboxActivity: "read",
  getInboxUsage: "read",
  listControlAudit: "read",
  findMessages: "restricted_read",
  eraseMessages: "write",
  restoreMessages: "write",
  addFeedSubscription: "write",
  listFeedSubscriptions: "read",
  removeFeedSubscription: "write",
  listAttendedInboxes: "restricted_read",
  listAttendedMessages: "restricted_read",
  getAttendedMessage: "restricted_read",
  openAttendedFile: "restricted_read",
  answerAttendedMessage: "write",
  closeAttendedMessage: "write",
  recordPrivacyRequest: "write",
} as const satisfies Record<ProvisioningMethodName, "read" | "restricted_read" | "write">;
