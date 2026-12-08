/**
 * Clean-up of header-derived display strings (ADR 0007, spike 0004 question 1).
 * postal-mime decodes but does not sanitise: encoded words keep NUL, ESC, C1
 * controls, bidi controls and tag characters (it only folds CR and LF into a
 * space). Every function here is pure and keeps the raw value next to the
 * cleaned one; a non-empty `flags` list is itself a signal.
 */

export type DisplayFlag =
  | "controls_stripped"
  | "bidi_stripped"
  | "invisible_stripped"
  | "at_sign"
  | "path_stripped"
  | "truncated";

export interface CleanedText {
  /** The value as postal-mime returned it. Untrusted; never display it as is. */
  readonly raw: string;
  /** The value with controls, bidi controls and invisible characters removed, NFC. */
  readonly value: string;
  readonly flags: ReadonlyArray<DisplayFlag>;
}

/** C0 controls except tab, DEL, and C1 controls. CR and LF are controls here: a display field is one line. */
const CONTROLS = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/gu;
/** Unicode `Bidi_Control`. */
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
/**
 * Default-ignorable characters that render as nothing: soft hyphen, Mongolian
 * vowel separator, zero-width space and joiners, word joiner and invisible
 * operators, BOM, and the tag block (U+E0000–U+E007F). Variation selectors
 * are kept: they change only how a visible character looks (emoji ❤️).
 */
const INVISIBLE = /[\u00ad\u180e\u200b-\u200d\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/gu;

const strip = (s: string, re: RegExp, flag: DisplayFlag, flags: BodyFlag[]): string => {
  const out = s.replace(re, "");
  if (out !== s) flags.push(flag);
  return out;
};

const clean = (raw: string, flags: DisplayFlag[]): string => {
  let s = strip(raw, CONTROLS, "controls_stripped", flags);
  s = strip(s, BIDI, "bidi_stripped", flags);
  s = strip(s, INVISIBLE, "invisible_stripped", flags);
  return s.normalize("NFC");
};

/** Subject, `Content-Description`, list IDs: any header-derived string shown to an agent. */
export const cleanDisplayText = (raw: string): CleanedText => {
  const flags: DisplayFlag[] = [];
  return { raw, value: clean(raw, flags), flags };
};

/**
 * A sender display name. Also flags `@` (after NFKC, so fullwidth and small
 * commercial ats count): a name such as `ceo@bank.example` beside a different
 * real address is legal and DMARC says nothing about it. A label only; it
 * never changes the policy decision.
 */
export const cleanDisplayName = (raw: string): CleanedText => {
  const flags: DisplayFlag[] = [];
  const value = clean(raw, flags);
  if (value.normalize("NFKC").includes("@")) flags.push("at_sign");
  return { raw, value, flags };
};

const MAX_FILENAME = 255;
/** `String.prototype.toWellFormed` (ES2024, outside this project's `lib`): no `u` flag, so halves match alone. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const FALLBACK_FILENAME = "attachment";

/**
 * An attachment filename for display only (RFC 2183 §2.3, RFC 6266 §4.3):
 * made well-formed, cleaned as display text without tabs (a saved name must
 * not contain one), then reduced to its last path segment (`/` or
 * `\`), leading dots and surrounding whitespace removed, capped at 255 code
 * points keeping the extension. Never use it as a storage key.
 */
export const cleanFilename = (raw: string): CleanedText => {
  const flags: DisplayFlag[] = [];
  // Lone surrogates become U+FFFD, so the name encodes and round-trips
  // (spike 0006 question 4); workerd's NFC happens to repair them as well.
  const tabless = raw.replace(LONE_SURROGATE, "\ufffd").replace(/\t/g, "");
  const cleaned = clean(tabless, flags);
  if (tabless.length !== raw.length && !flags.includes("controls_stripped")) flags.unshift("controls_stripped");
  const segment = cleaned.slice(Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\")) + 1);
  let value = segment.trim().replace(/^[.\s]+/u, "");
  if (value !== cleaned.trim()) flags.push("path_stripped");
  const points = [...value];
  if (points.length > MAX_FILENAME) {
    const dot = value.lastIndexOf(".");
    const ext = dot > 0 ? [...value.slice(dot)] : [];
    const keep = ext.length > 0 && ext.length <= 16 ? ext : [];
    value = points.slice(0, MAX_FILENAME - keep.length).join("") + keep.join("");
    flags.push("truncated");
  }
  return { raw, value: value === "" ? FALLBACK_FILENAME : value, flags };
};

export type BodyFlag = DisplayFlag | "line_breaks_normalised";

export interface CleanedBody {
  readonly value: string;
  readonly flags: ReadonlyArray<BodyFlag>;
}

/** C0 except tab and LF, DEL, and C1. CR, VT and FF are turned into LF before this runs. */
const BODY_CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;
/**
 * `INVISIBLE` without ZWNJ and ZWJ (U+200C, U+200D): emoji sequences and
 * Persian or Indic spelling need them in running text (spike 0006, question 4).
 */
const BODY_INVISIBLE = /[\u00ad\u180e\u200b\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/gu;

/**
 * Body text for agents (ADR 0007), cleaned on read. Unlike display text it
 * keeps lines: CRLF becomes LF; a lone CR, VT or FF also becomes LF, flagged
 * `line_breaks_normalised` (CRLF alone is ordinary mail); other controls
 * except tab are removed; bidi controls and invisible characters (joiners
 * kept) are removed; NFC. Idempotent.
 */
export const cleanBodyText = (raw: string): CleanedBody => {
  const flags: BodyFlag[] = [];
  let s = raw.replace(/\r\n/g, "\n");
  const breaks = s.replace(/[\r\u000b\u000c]/g, "\n");
  if (breaks !== s) flags.push("line_breaks_normalised");
  s = strip(breaks, BODY_CONTROLS, "controls_stripped", flags);
  s = strip(s, BIDI, "bidi_stripped", flags);
  s = strip(s, BODY_INVISIBLE, "invisible_stripped", flags);
  return { value: s.normalize("NFC"), flags };
};
