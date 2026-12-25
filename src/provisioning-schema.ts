/**
 * Effect Schemas for the provisioning contract (`contract/provisioning.ts`).
 * `test/provisioning-contract.test.ts` checks they accept exactly the
 * contract's shapes. Decoding refuses unknown keys, so a context or input
 * with an extra field is `invalid_input` (ADR 0004).
 */
import { Option, Schema } from "effect";
import { isValidMailDomain } from "./address.ts";
import {
  ACT_OUTCOMES, ACTOR_ROLES, ATTENDED_VIEWS, GRANT_SCOPES, POLICY_MODES, PRIVACY_REQUEST_RESULTS, PRIVACY_REQUEST_TYPES, SAFE_ID_PATTERN,
} from "./contract/provisioning.ts";
import { KEY_ID_PATTERN } from "./token.ts";

const SafeId = Schema.String.check(Schema.isPattern(new RegExp(SAFE_ID_PATTERN)));

export const ProvisioningContextV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  organizationId: SafeId,
  actorUserId: SafeId,
  actorRole: Schema.Literals(ACTOR_ROLES),
  impersonating: Schema.Boolean,
  requestId: SafeId,
  traceId: Schema.optionalKey(SafeId),
  correlationId: Schema.optionalKey(SafeId),
});

/**
 * A bound on the input only, so the audit never stores an unbounded value;
 * the address rule (3 to 40 characters, ADR 0001) answers `invalid` below it.
 */
const LocalPart = Schema.String.check(Schema.isMaxLength(64));

/**
 * The purpose's length (1 to 500) is checked after clean-up, by the methods;
 * this raw bound only keeps the clean-up and the audit cheap.
 */
const RawPurpose = Schema.String.check(Schema.isMaxLength(5_000));

/** Whole days; the bounds are config values, checked by the methods. */
const RetentionDays = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const CreateInboxInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  localPart: LocalPart,
  purpose: RawPurpose,
  policyMode: Schema.optionalKey(Schema.Literals(POLICY_MODES)),
  retentionDays: Schema.optionalKey(RetentionDays),
});

/** A page size: 1 to 100; each method has its default. */
const PageLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));

const Timestamp = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * A domain as addresses show it, in any case: the method lower-cases it. The
 * stored form of the shared domain, `''`, is internal and refused.
 */
const MailDomainFilter = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.makeFilter((value) => isValidMailDomain(value.toLowerCase()) || "a domain name"),
);

export const ListInboxesInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  limit: Schema.optionalKey(PageLimit),
  cursor: Schema.optionalKey(Schema.Struct({ createdAt: Timestamp, inboxId: SafeId })),
  includeDeleted: Schema.optionalKey(Schema.Boolean),
  domain: Schema.optionalKey(MailDomainFilter),
});

export const ListMailDomainsInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
});

export const UpdateInboxInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  purpose: RawPurpose,
  retentionDays: Schema.optionalKey(RetentionDays),
});

export const IsAddressAvailableInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  localPart: LocalPart,
});

export const InboxRefInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
});

export const SetPolicyModeInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  mode: Schema.Literals(POLICY_MODES),
});

export const AllowlistEntriesInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  entries: Schema.Array(Schema.String.check(Schema.isMaxLength(320))).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});

export const ListQuarantineInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  limit: Schema.optionalKey(PageLimit),
  cursor: Schema.optionalKey(Schema.Struct({
    receivedAt: Timestamp,
    id: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  })),
});

/** Names, descriptions and labels: bounded, and no control characters. */
const Text = (minimum: number, maximum: number) =>
  Schema.String.check(Schema.isMinLength(minimum), Schema.isMaxLength(maximum), Schema.isPattern(/^[^\p{Cc}]*$/u));

const KeyId = Schema.String.check(Schema.isPattern(new RegExp(KEY_ID_PATTERN)));

export const CreatePrincipalInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  name: Text(1, 100),
  description: Schema.optionalKey(Text(0, 500)),
});

export const ListPrincipalsInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  limit: Schema.optionalKey(PageLimit),
  cursor: Schema.optionalKey(Schema.Struct({ createdAt: Timestamp, principalId: SafeId })),
  includeDeleted: Schema.optionalKey(Schema.Boolean),
});

export const PrincipalRefInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  principalId: SafeId,
});

/** The maximum lifetime and overlap are config values, checked by the methods. */
export const IssueCredentialInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  principalId: SafeId,
  label: Schema.optionalKey(Text(1, 100)),
  ttlDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
});

export const RotateCredentialInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  keyId: KeyId,
  overlapSeconds: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

export const CredentialRefInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  keyId: KeyId,
});

export const ListCredentialsInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  principalId: SafeId,
  limit: Schema.optionalKey(PageLimit),
  cursor: Schema.optionalKey(Schema.Struct({ createdAt: Timestamp, keyId: KeyId })),
});

/** One to three scopes; that each appears once, `act` comes with `read` and `delete` with both is checked by `setGrant`. */
export const SetGrantInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  principalId: SafeId,
  inboxId: SafeId,
  scopes: Schema.Array(Schema.Literals(GRANT_SCOPES)).check(Schema.isMinLength(1), Schema.isMaxLength(GRANT_SCOPES.length)),
});

export const GrantRefInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  principalId: SafeId,
  inboxId: SafeId,
});

const GrantPage = {
  limit: Schema.optionalKey(PageLimit),
  cursor: Schema.optionalKey(Schema.Struct({ createdAt: Timestamp, principalId: SafeId, inboxId: SafeId })),
};

/** Both keys at once match neither member, so the strict decode refuses them. */
export const ListGrantsInputV1 = Schema.Union([
  Schema.Struct({ schemaVersion: Schema.Literal(1), principalId: SafeId, ...GrantPage }),
  Schema.Struct({ schemaVersion: Schema.Literal(1), inboxId: SafeId, ...GrantPage }),
]);

/** A row's place in an audit listing: its time and its integer id. */
const AuditCursor = Schema.Struct({ at: Timestamp, id: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) });

export const ListInboxActivityInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  limit: Schema.optionalKey(PageLimit),
  cursor: Schema.optionalKey(AuditCursor),
  principalId: Schema.optionalKey(SafeId),
  outcome: Schema.optionalKey(Schema.Literals(ACT_OUTCOMES)),
});

/** A UTC day, `YYYY-MM-DD`; that it is a real date and the range's length are checked by the method. */
const UtcDay = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

export const GetInboxUsageInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  from: UtcDay,
  to: UtcDay,
});

export const ListControlAuditInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  limit: Schema.optionalKey(PageLimit),
  cursor: Schema.optionalKey(AuditCursor),
  method: Schema.optionalKey(SafeId),
  // A grant's target is `principalId/inboxId`: two safe ids and a slash.
  targetId: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(257))),
});

/** A message id as the inbox stores it; bounded like the quarantine cursor's. */
const MessageId = Schema.NonEmptyString.check(Schema.isMaxLength(128));

/**
 * One address, matched by the methods; bounded so the audit and the match stay
 * cheap. It must hold an `@` with something other than white space on each
 * side, so blank input cannot match mail with an empty envelope sender.
 */
const Sender = Schema.String.check(Schema.isMaxLength(320), Schema.isPattern(/\S@\S/));

export const FindMessagesInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  sender: Sender,
  limit: Schema.optionalKey(PageLimit),
  cursor: Schema.optionalKey(Schema.Struct({ receivedAt: Timestamp, messageId: MessageId })),
});

/** At most this many messages per `eraseMessages` call (ADR 0010), and per `restoreMessages` call. */
export const ERASE_BATCH = 500;

/** 1 to `ERASE_BATCH` message ids. */
const MessageIds = Schema.Array(MessageId).check(Schema.isMinLength(1), Schema.isMaxLength(ERASE_BATCH));

export const EraseMessagesInputV1 = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    inboxId: SafeId,
    messageIds: MessageIds,
  }),
  Schema.Struct({ schemaVersion: Schema.Literal(1), inboxId: SafeId, sender: Sender }),
]);

export const RestoreMessagesInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  messageIds: MessageIds,
});

/**
 * A raw feed URL; the rules (ADR 0016) are checked by `addFeedSubscription`.
 * This bound is above the URL cap (a config value) and only keeps the check
 * and the audit cheap.
 */
const RawFeedUrl = Schema.String.check(Schema.isMaxLength(8_192));

export const AddFeedSubscriptionInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  url: RawFeedUrl,
});

export const FeedSubscriptionRefInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  subscriptionId: SafeId,
});

export const ListAttendedInboxesInputV1 = Schema.Struct({ schemaVersion: Schema.Literal(1) });

export const ListAttendedMessagesInputV1 = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  inboxId: SafeId,
  view: Schema.Literals(ATTENDED_VIEWS),
  limit: Schema.optionalKey(PageLimit),
  cursor: Schema.optionalKey(Schema.Struct({ receivedAt: Timestamp, messageId: MessageId })),
});

const attendedMessage = { schemaVersion: Schema.Literal(1), inboxId: SafeId, messageId: MessageId } as const;

export const AttendedMessageRefInputV1 = Schema.Struct(attendedMessage);

export const OpenAttendedFileInputV1 = Schema.Struct({
  ...attendedMessage,
  file: Schema.Union([Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), Schema.Literal("original")]),
});

export const AnswerAttendedMessageInputV1 = Schema.Struct({
  ...attendedMessage,
  text: Schema.String.check(Schema.isMaxLength(20_000), Schema.isPattern(/\S/)),
  expectedAnswers: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

export const RecordPrivacyRequestInputV1 = Schema.Struct({
  ...attendedMessage,
  type: Schema.Literals(PRIVACY_REQUEST_TYPES),
  result: Schema.Literals(PRIVACY_REQUEST_RESULTS),
});

/** Strict decode: unknown keys fail. `undefined` when the value does not match. */
export const decodeStrict = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) => {
  const decode = Schema.decodeUnknownOption(schema as never, { onExcessProperty: "error" }) as (u: unknown) => Option.Option<S["Type"]>;
  return (value: unknown): S["Type"] | undefined => Option.getOrUndefined(decode(value));
};

/** Each context field that is valid on its own, for the audit row of a call whose context was refused. */
export const contextFieldsForAudit = (value: unknown) => {
  const record = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const field = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S, key: string): S["Type"] | null =>
    decodeStrict(schema)(record[key]) ?? null;
  return {
    organizationId: field(SafeId, "organizationId"),
    actorUserId: field(SafeId, "actorUserId"),
    actorRole: field(Schema.Literals(ACTOR_ROLES), "actorRole"),
    impersonating: field(Schema.Boolean, "impersonating"),
    requestId: field(SafeId, "requestId"),
    traceId: field(SafeId, "traceId"),
    correlationId: field(SafeId, "correlationId"),
  };
};
