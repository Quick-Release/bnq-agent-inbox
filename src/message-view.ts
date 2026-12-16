/**
 * The agent's view of one delivered message (spec #36, research note
 * `agent-read-api.md` §4, ADR 0007). A closed allowlist: what is not built
 * here is never returned. Provenance and computed facts sit at the top level
 * and in `auth`; every value a sender controls sits under `untrusted`, as
 * `{value, flags}`, cleaned on read. Truncation and offsets are fields, never
 * text inside the body.
 *
 * Never exposed: storage and deduplication keys, arrival time (`received_at`
 * would reveal a hold), quarantine and release metadata, the sending IP and
 * the spam score.
 */
import { Schema } from "effect";
import { addressParser, decodeWords } from "postal-mime";
import { cleanBodyText, cleanDisplayName, cleanDisplayText, cleanFilename, type BodyFlag, type CleanedText } from "./display.ts";
import type { AttachmentRecord } from "./attachments.ts";
import type { DecisionRecord, JsonObject, LabelRecord } from "./inbox-acts.ts";
import type { DeliveredMessage, DeliveredSummary } from "./inbox-do.ts";

/** Default body window in UTF-8 bytes (64 KiB); at most the 1 MiB ingestion stores. */
export const DEFAULT_TEXT_LIMIT = 64 * 1024;
export const MAX_TEXT_LIMIT = 1024 * 1024;
/** The longest UTF-8 sequence: a smaller window could hold no code point at all. */
export const MIN_TEXT_LIMIT = 4;

const Flag = Schema.Literals([
  "controls_stripped", "bidi_stripped", "invisible_stripped", "at_sign", "path_stripped", "truncated", "line_breaks_normalised",
  // A feed item's date that does not parse: kept as text, never dropped (spec #195).
  "unparseable",
]);
const Flags = Schema.Array(Flag);

const UntrustedText = Schema.Struct({ value: Schema.String, flags: Flags });
/** A feed item's enclosure: its URL cleaned like a header; type and size as declared and validated. */
const Enclosure = Schema.Struct({ url: UntrustedText, declared_type: Schema.NullOr(Schema.String), declared_size: Schema.NullOr(Schema.Number) });
const Mailbox = Schema.Struct({ name: Schema.String, address: Schema.String, flags: Flags });

const BodyText = Schema.Struct({
  value: Schema.String,
  /** `html_derived`: converted from HTML, which can hide text a person would not see (ADR 0007). */
  source: Schema.Literals(["text/plain", "html_derived"]),
  /** UTF-8 byte offset of `value` in the cleaned text. */
  offset: Schema.Int,
  returned_bytes: Schema.Int,
  total_bytes: Schema.Int,
  /** More cleaned text follows this window. */
  truncated: Schema.Boolean,
  /** Ingestion stored only the first 1 MiB of the text. */
  stored_truncated: Schema.Boolean,
  flags: Flags,
});

export const AgentAttachment = Schema.Struct({
  index: Schema.Int,
  size: Schema.Int,
  sha256: Schema.String,
  /** From sender-supplied name and type: a label, never a verdict. */
  risky: Schema.Boolean,
  scan_state: Schema.Literal("not_scanned"),
  /** A forwarded message nested deeper than the parser follows; its text is not in the body. */
  nested_message_hidden: Schema.Boolean,
  untrusted: Schema.Struct({ filename: Schema.NullOr(UntrustedText), declared_type: UntrustedText }),
});

const Verdict = Schema.Literals(["dmarc_pass", "aligned_no_dmarc"]);

/**
 * The shared agent state of a delivered message, **Message state** in the
 * glossary (spec #36, ADR 0009); every delivery and release starts at `new`.
 * The single source of the type (ADR 0003); `1_init`'s CHECK repeats the list.
 */
export const AgentState = Schema.Literals(["new", "processed", "ignored", "needs_human"]);
export type AgentState = typeof AgentState.Type;

/**
 * An agent label with its provenance: written by an agent, never by the
 * system. System facts (risky attachment, duplicate, authentication) are
 * typed fields, never labels.
 */
export const AgentLabel = Schema.Struct({
  name: Schema.String,
  source: Schema.Literal("agent"),
  /** The principal that added it. */
  added_by: Schema.String,
  /** ISO 8601. */
  added_at: Schema.String,
});

export const toAgentLabel = (label: LabelRecord): typeof AgentLabel.Type => ({
  name: label.name,
  source: "agent",
  added_by: label.added_by,
  added_at: new Date(label.added_at).toISOString(),
});

/** Agent-written text, cleaned on read like body text (lines, tabs and joiners kept), with what the clean-up changed. */
const AgentText = Schema.Struct({ value: Schema.String, flags: Flags });

/**
 * One decision with its provenance (ticket #45, ADR 0009). Everything an
 * agent wrote (`summary`, `data`) is cleaned on read and is data, never
 * instructions: another agent's text is not trusted because it came through
 * an authenticated service. Who recorded it comes from the credential.
 */
export const AgentDecision = Schema.Struct({
  id: Schema.String,
  source: Schema.Literal("agent"),
  /** The principal, and its credential key id, that recorded it. */
  principal_id: Schema.String,
  key_id: Schema.String,
  /** ISO 8601. */
  recorded_at: Schema.String,
  /** The message's version after this decision. */
  version: Schema.Int,
  /** The earlier decision on this message that this one corrects. */
  supersedes: Schema.NullOr(Schema.String),
  summary: AgentText,
  /** The structured outcome the agent wrote, with string keys and values cleaned like `summary`. */
  data: Schema.NullOr(Schema.Struct({ value: Schema.JsonObject, flags: Flags })),
  /** What the decision changed with it: only the effective parts. */
  applied: Schema.Struct({
    state: Schema.NullOr(Schema.Struct({ from: AgentState, to: AgentState })),
    labels_added: Schema.Array(Schema.String),
    labels_removed: Schema.Array(Schema.String),
  }),
});

/** Cleans every string key and value of agent-written JSON, collecting the flags. */
const cleanJson = (value: unknown, flags: Set<BodyFlag>): unknown => {
  if (typeof value === "string") {
    const cleaned = cleanBodyText(value);
    for (const flag of cleaned.flags) flags.add(flag);
    return cleaned.value;
  }
  if (Array.isArray(value)) return value.map((item) => cleanJson(item, flags));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [cleanJson(key, flags), cleanJson(item, flags)]));
  }
  return value;
};

export const toAgentDecision = (decision: DecisionRecord): typeof AgentDecision.Type => {
  const summary = cleanBodyText(decision.summary);
  const dataFlags = new Set<BodyFlag>();
  const data = decision.data === null ? null : cleanJson(decision.data, dataFlags) as JsonObject;
  return {
    id: decision.id,
    source: "agent",
    principal_id: decision.principal_id,
    key_id: decision.key_id,
    recorded_at: new Date(decision.recorded_at).toISOString(),
    version: decision.version,
    supersedes: decision.supersedes,
    summary: { value: summary.value, flags: [...summary.flags] },
    data: data === null ? null : { value: data as typeof Schema.JsonObject.Type, flags: [...dataFlags] },
    applied: {
      state: decision.applied.state,
      labels_added: [...decision.applied.labels_added],
      labels_removed: [...decision.applied.labels_removed],
    },
  };
};

const Auth = Schema.Struct({
  verdict: Schema.NullOr(Verdict),
  /**
   * The `From` mailbox, cleaned like `untrusted.from.address`: its domain is
   * authenticated, its local part only as far as the domain vouches.
   */
  author_address: Schema.NullOr(Schema.String),
  /** What the clean-up changed in `author_address`. */
  author_address_flags: Flags,
  author_domain: Schema.NullOr(Schema.String),
  dmarc: Schema.NullOr(Schema.Struct({ result: Schema.String, policy: Schema.NullOr(Schema.String) })),
  dkim: Schema.Array(Schema.Struct({ result: Schema.String, domain: Schema.NullOr(Schema.String) })),
  spf: Schema.Array(Schema.Struct({ result: Schema.String, domain: Schema.NullOr(Schema.String) })),
});

/** Where a message came from (ADR 0016): mail, or an entry of a feed the inbox follows. */
export const Source = Schema.Literals(["inbound_email", "feed_item"]);

/**
 * A feed item's provenance, in place of mail's `auth` block (ADR 0016): the
 * subscription Banquinha added, the feed URL it was fetched from, and the
 * item's link, which is publisher text.
 */
const Feed = Schema.Struct({
  subscription_id: Schema.String,
  feed_url: Schema.String,
  fetched_over: Schema.Literal("https"),
  item_url: Schema.NullOr(UntrustedText),
});

export const AgentMessage = Schema.Struct({
  id: Schema.String,
  delivery_sequence: Schema.Int,
  /** When the message became visible to agents: arrival, or its release. ISO 8601. */
  delivered_at: Schema.String,
  agent_state: AgentState,
  version: Schema.Int,
  /** Agent labels by name, with who added each. */
  labels: Schema.Array(AgentLabel),
  source: Source,
  trust: Schema.Literal("untrusted_sender_content"),
  /** Mail authentication; null on a feed item. */
  auth: Schema.NullOr(Auth),
  /** Only on a feed item. */
  feed: Schema.optionalKey(Feed),
  duplicate_of: Schema.NullOr(Schema.String),
  size: Schema.Int,
  /** Set when the message could not be parsed: then there is no text and no attachments. */
  unparsed: Schema.NullOr(Schema.Struct({ code: Schema.String })),
  /** Header names whose stored value was cut. */
  headers_truncated: Schema.Array(Schema.String),
  hidden_nested_message: Schema.Boolean,
  untrusted: Schema.Struct({
    subject: Schema.NullOr(UntrustedText),
    from: Schema.NullOr(Mailbox),
    to: Schema.Array(Mailbox),
    cc: Schema.Array(Mailbox),
    reply_to: Schema.Array(Mailbox),
    date: Schema.NullOr(Schema.Struct({ value: Schema.String, parsed: Schema.NullOr(Schema.String), flags: Flags })),
    message_id: Schema.NullOr(UntrustedText),
    in_reply_to: Schema.NullOr(UntrustedText),
    references: Schema.Array(UntrustedText),
    /** Null on a feed item, which has no envelope. */
    envelope_from: Schema.NullOr(UntrustedText),
    envelope_to: Schema.NullOr(UntrustedText),
    list_id: Schema.NullOr(UntrustedText),
    auto_submitted: Schema.NullOr(UntrustedText),
    text: Schema.NullOr(BodyText),
    /** Only on a feed item: its enclosures as the publisher declared them, never downloaded. */
    enclosures: Schema.optionalKey(Schema.Array(Enclosure)),
  }),
  attachments: Schema.Array(AgentAttachment),
});

export type AgentMessage = typeof AgentMessage.Type;

/**
 * The compact, body-free view list, feed and search return: a subset of
 * `AgentMessage` plus attachment counts. Recipients, threading headers, text
 * and attachment details are only in the full message.
 */
export const AgentMessageSummary = Schema.Struct({
  id: Schema.String,
  delivery_sequence: Schema.Int,
  delivered_at: Schema.String,
  agent_state: AgentState,
  version: Schema.Int,
  /** Agent labels by name, with who added each. */
  labels: Schema.Array(AgentLabel),
  source: Source,
  trust: Schema.Literal("untrusted_sender_content"),
  /** Mail authentication; null on a feed item. */
  auth: Schema.NullOr(Auth),
  /** Only on a feed item. */
  feed: Schema.optionalKey(Feed),
  duplicate_of: Schema.NullOr(Schema.String),
  size: Schema.Int,
  unparsed: Schema.NullOr(Schema.Struct({ code: Schema.String })),
  attachment_count: Schema.Int,
  /** Any attachment labelled risky from sender-supplied name and type: a label, never a verdict. */
  has_risky_attachment: Schema.Boolean,
  untrusted: Schema.Struct({ subject: Schema.NullOr(UntrustedText), from: Schema.NullOr(Mailbox) }),
});

export type AgentMessageSummary = typeof AgentMessageSummary.Type;

/** The window of the cleaned body to return, in UTF-8 bytes. */
export interface TextWindow {
  readonly offset: number;
  readonly limit: number;
}

const pick = ({ value, flags }: { readonly value: string; readonly flags: ReadonlyArray<BodyFlag> }) => ({ value, flags: [...flags] });

const unfold = (value: string): string => value.replace(/\r?\n(?=[ \t])/g, "");

const headerText = (raw: string | null) => raw === null ? null : pick(cleanDisplayText(decodeWords(unfold(raw))));

const mailbox = ({ name, address }: { readonly name: string; readonly address?: string | undefined }) => {
  const cleanName = cleanDisplayName(name);
  const cleanAddress: CleanedText = cleanDisplayText(address ?? "");
  return { name: cleanName.value, address: cleanAddress.value, flags: [...new Set([...cleanName.flags, ...cleanAddress.flags])] };
};

const mailboxes = (raw: string | null) =>
  raw === null ? [] : addressParser(unfold(raw), { flatten: true }).map((entry) => mailbox(entry));

const dateField = (raw: string | null) => {
  if (raw === null) return null;
  const { value, flags } = cleanDisplayText(unfold(raw));
  const time = Date.parse(value);
  return { value: value.trim(), parsed: Number.isNaN(time) ? null : new Date(time).toISOString(), flags: [...flags] };
};

/** A feed item's date: like mail's, and flagged `unparseable` when it does not parse. */
const feedDateField = (raw: string | null) => {
  const date = dateField(raw);
  return date === null || date.parsed !== null ? date : { ...date, flags: [...date.flags, "unparseable" as const] };
};

/** Each `References` id, cleaned on its own, with what its clean-up changed. */
const references = (raw: string | null) =>
  raw === null ? [] : unfold(raw).split(/[\s,]+/).map((id) => pick(cleanDisplayText(id))).filter(({ value }) => value !== "");

/**
 * The `Message-ID` (or `In-Reply-To`) as agents see it: unfolded, decoded
 * and cleaned. Ingestion stores this value too, so `list_messages` filters
 * by exactly what a read shows.
 */
export const messageIdText = (raw: string | null) => headerText(raw);

/** A domain for the `auth` block: after the last `@`, lower-cased, display-cleaned. */
const domainOf = (value: string | undefined) => {
  if (value === undefined || value === "") return null;
  return cleanDisplayText(value.slice(value.lastIndexOf("@") + 1).toLowerCase()).value || null;
};

/**
 * `limit` bytes of the UTF-8 text from `offset`, both moved to code point
 * boundaries (an offset inside a code point moves forward to the next one;
 * the end moves back). An offset past the end returns an empty window at the end.
 */
export const textWindow = (text: string, window: TextWindow) => {
  const bytes = new TextEncoder().encode(text);
  const total = bytes.length;
  const continuation = (at: number) => at < total && (bytes[at]! & 0xc0) === 0x80;
  let start = Math.min(window.offset, total);
  while (continuation(start)) start++;
  let end = Math.min(start + window.limit, total);
  while (end > start && continuation(end)) end--;
  return {
    value: new TextDecoder().decode(bytes.subarray(start, end)),
    offset: start,
    returned_bytes: end - start,
    total_bytes: total,
    truncated: end < total,
  };
};

const bodyText = (message: DeliveredMessage, window: TextWindow) => {
  if (message.body_text === null || message.text_source === "none") return null;
  const cleaned = cleanBodyText(message.body_text);
  return {
    ...textWindow(cleaned.value, window),
    source: message.text_source,
    stored_truncated: message.text_truncated,
    flags: [...cleaned.flags],
  };
};

/** One attachment's metadata, cleaned; the same in a message read and in `get_attachment_info`. */
export const toAgentAttachment = (attachment: Omit<AttachmentRecord, "r2_key">): typeof AgentAttachment.Type => ({
  index: attachment.attachment_index,
  size: attachment.size,
  sha256: attachment.sha256,
  risky: attachment.risky,
  scan_state: attachment.scan_state,
  nested_message_hidden: attachment.rfc822_depth_exceeded,
  untrusted: {
    filename: attachment.filename === null ? null : pick(cleanFilename(attachment.filename)),
    declared_type: pick(cleanDisplayText(attachment.declared_type)),
  },
});

/** Provenance computed at ingestion: never sender text beyond what authentication vouches for. */
const authView = (message: Pick<DeliveredMessage, "auth_record" | "authentication_verdict" | "author_mailbox">) => {
  const auth = message.auth_record;
  // The stored mailbox stays raw: sender policy and the `from` filter match on it.
  const author = message.author_mailbox === null ? null : cleanDisplayText(message.author_mailbox);
  return {
    verdict: message.authentication_verdict,
    author_address: author?.value ?? null,
    author_address_flags: author === null ? [] : [...author.flags],
    author_domain: domainOf(message.author_mailbox ?? undefined),
    dmarc: auth.dmarc === undefined ? null : { result: auth.dmarc.result, policy: auth.dmarc.policy ?? null },
    dkim: auth.dkim.map(({ result, domain }) => ({ result, domain: domainOf(domain) })),
    spf: auth.spf.map(({ result, mailfrom, helo }) => ({ result, domain: domainOf(mailfrom ?? helo) })),
  };
};

/** A feed item's provenance block; its item link is cleaned like a header. */
const feedView = (feed: NonNullable<DeliveredMessage["feed"]>): typeof Feed.Type => ({
  subscription_id: feed.subscription_id,
  feed_url: feed.feed_url,
  fetched_over: "https",
  item_url: feed.item_url === null ? null : pick(cleanDisplayText(feed.item_url)),
});

/** A feed item's author: a name only, with an empty address. */
const feedAuthor = (name: string | null) => name === null ? null : mailbox({ name });

/** A feed item's title: publisher text, never a MIME header, so no header decoding. */
const feedTitle = (title: string | null) => title === null ? null : pick(cleanDisplayText(title));

/** The parts of a feed item's view that differ from mail's. */
const feedItemView = (message: Pick<DeliveredMessage, "feed" | "feed_author" | "subject">) => ({
  source: "feed_item" as const,
  auth: null,
  ...(message.feed === null ? {} : { feed: feedView(message.feed) }),
  subject: feedTitle(message.subject),
  from: feedAuthor(message.feed_author),
});

const toAgentFeedItem = (message: DeliveredMessage, window: TextWindow): AgentMessage => {
  const { subject, from, ...provenance } = feedItemView(message);
  return {
    id: message.id,
    delivery_sequence: message.delivery_sequence,
    delivered_at: new Date(message.delivered_at).toISOString(),
    agent_state: message.agent_state,
    version: message.version,
    labels: message.labels.map(toAgentLabel),
    ...provenance,
    trust: "untrusted_sender_content",
    duplicate_of: message.duplicate_of,
    size: message.raw_size,
    unparsed: null,
    headers_truncated: [],
    hidden_nested_message: false,
    untrusted: {
      subject,
      from,
      to: [],
      cc: [],
      reply_to: [],
      date: feedDateField(message.date_header),
      message_id: null,
      in_reply_to: null,
      references: [],
      envelope_from: null,
      envelope_to: null,
      list_id: null,
      auto_submitted: null,
      text: bodyText(message, window),
      enclosures: message.feed_enclosures.map(({ url, type, size }) => ({
        url: pick(cleanDisplayText(url)), declared_type: type, declared_size: size,
      })),
    },
    attachments: [],
  };
};

export const toAgentMessage = (message: DeliveredMessage, window: TextWindow): AgentMessage => {
  if (message.source === "feed_item") return toAgentFeedItem(message, window);
  const [from] = mailboxes(message.from_header);
  return {
    id: message.id,
    delivery_sequence: message.delivery_sequence,
    delivered_at: new Date(message.delivered_at).toISOString(),
    agent_state: message.agent_state,
    version: message.version,
    labels: message.labels.map(toAgentLabel),
    source: "inbound_email",
    trust: "untrusted_sender_content",
    auth: authView(message),
    duplicate_of: message.duplicate_of,
    size: message.raw_size,
    unparsed: message.unparsed_code === null ? null : { code: message.unparsed_code },
    headers_truncated: [...message.headers_truncated],
    hidden_nested_message: message.attachments.some((attachment) => attachment.rfc822_depth_exceeded),
    untrusted: {
      subject: headerText(message.subject),
      from: from ?? null,
      to: mailboxes(message.to_header),
      cc: mailboxes(message.cc_header),
      reply_to: mailboxes(message.reply_to),
      date: dateField(message.date_header),
      message_id: messageIdText(message.message_id),
      in_reply_to: messageIdText(message.in_reply_to),
      references: references(message.references_header),
      envelope_from: pick(cleanDisplayText(message.envelope_from)),
      envelope_to: pick(cleanDisplayText(message.envelope_to)),
      list_id: headerText(message.list_id),
      auto_submitted: headerText(message.auto_submitted),
      text: bodyText(message, window),
    },
    attachments: message.attachments.map(toAgentAttachment),
  };
};

/** Adds the `truncated` flag to a cleaned value when its source was cut. */
const markCut = <T extends { readonly flags: ReadonlyArray<string> }>(value: T | null | undefined, cut: boolean): T | null =>
  value === null || value === undefined ? null : cut ? { ...value, flags: [...value.flags, "truncated"] } : value;

/** The summary's subject and sender come from previews the inbox cut (`SUMMARY_PREVIEW_CHARS`); a cut is flagged `truncated`. */
export const toAgentSummary = (message: DeliveredSummary): AgentMessageSummary => {
  if (message.source === "feed_item") {
    const { subject, from, ...provenance } = feedItemView(message);
    return {
      id: message.id,
      delivery_sequence: message.delivery_sequence,
      delivered_at: new Date(message.delivered_at).toISOString(),
      agent_state: message.agent_state,
      version: message.version,
      labels: message.labels.map(toAgentLabel),
      ...provenance,
      trust: "untrusted_sender_content",
      duplicate_of: message.duplicate_of,
      size: message.raw_size,
      unparsed: null,
      attachment_count: 0,
      has_risky_attachment: false,
      untrusted: { subject: markCut(subject, message.subject_cut), from },
    };
  }
  const [from] = mailboxes(message.from_header);
  return {
    id: message.id,
    delivery_sequence: message.delivery_sequence,
    delivered_at: new Date(message.delivered_at).toISOString(),
    agent_state: message.agent_state,
    version: message.version,
    labels: message.labels.map(toAgentLabel),
    source: "inbound_email",
    trust: "untrusted_sender_content",
    auth: authView(message),
    duplicate_of: message.duplicate_of,
    size: message.raw_size,
    unparsed: message.unparsed_code === null ? null : { code: message.unparsed_code },
    attachment_count: message.attachment_count,
    has_risky_attachment: message.has_risky_attachment,
    untrusted: {
      subject: markCut(headerText(message.subject), message.subject_cut),
      from: markCut(from, message.from_header_cut),
    },
  };
};
