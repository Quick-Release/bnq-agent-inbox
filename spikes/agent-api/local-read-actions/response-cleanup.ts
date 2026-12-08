// Question 4 (R7-L5, R7-L6): the attachment `Content-Disposition` encoder of
// agent-read-api.md §7 and the body clean-up of §4, as proposed there.
import { cleanFilename, type DisplayFlag } from "../../../src/display.ts";

/** RFC 8187 §3.2.1 `attr-char`: ALPHA / DIGIT / "!" / "#" / "$" / "&" / "+" / "-" / "." / "^" / "_" / "`" / "|" / "~". */
const ATTR_CHAR = /^[A-Za-z0-9!#$&+\-.^_`|~]$/;

/** `filename*` value: `UTF-8''` and every byte outside `attr-char` percent-encoded (upper-case hex). */
export const encodeExtValue = (value: string): string => {
  let out = "UTF-8''";
  for (const byte of new TextEncoder().encode(value)) {
    const ch = String.fromCharCode(byte);
    out += byte < 0x80 && ATTR_CHAR.test(ch) ? ch : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
};

/** ASCII fallback: every code point outside `attr-char` (so also `"`, `\`, `%`, space) becomes `_`. */
export const asciiFallback = (value: string): string => [...value].map((ch) => (ATTR_CHAR.test(ch) ? ch : "_")).join("");

export interface DispositionOptions {
  /** Repair lone surrogates before encoding (TextEncoder would turn them into U+FFFD anyway). */
  readonly wellFormed?: boolean;
}

/**
 * `attachment; filename="…"[; filename*=UTF-8''…]` (RFC 6266 App. D: ASCII
 * `filename` first; `filename*` only when the ASCII form loses something).
 */
export const contentDisposition = (rawFilename: string | null, options: DispositionOptions = {}) => {
  const cleaned = cleanFilename(rawFilename ?? "");
  const value = options.wellFormed === false ? cleaned.value : cleaned.value.toWellFormed();
  const fallback = asciiFallback(value);
  const header = fallback === value
    ? `attachment; filename="${fallback}"`
    : `attachment; filename="${fallback}"; filename*=${encodeExtValue(value)}`;
  return { header, value, flags: cleaned.flags };
};

// ---------------------------------------------------------------------------
// Body text

export type BodyFlag = DisplayFlag | "line_breaks_normalised";

/** C0 except tab and LF, DEL, C1. CR is handled before this runs. */
const BODY_CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;
/** Vertical tab and form feed separate lines in old mail: keep the break, not the control. */
const BREAKING_CONTROLS = /[\u000b\u000c]/gu;
/** The same sets as `src/display.ts` (not exported there). */
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const INVISIBLE = /[\u00ad\u180e\u200b-\u200d\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/gu;
/** The same, keeping ZWNJ and ZWJ (U+200C, U+200D): emoji sequences and Persian / Indic text need them. */
const INVISIBLE_KEEP_JOINERS = /[\u00ad\u180e\u200b\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/gu;

export interface CleanedBody {
  readonly value: string;
  readonly flags: ReadonlyArray<BodyFlag>;
}

/**
 * Body text for agents: CRLF and lone CR to LF; VT and FF to LF; other C0/C1
 * controls removed (tab and LF kept); bidi controls and invisible characters
 * removed; NFC. Flags as `cleanDisplayText`, plus `line_breaks_normalised`
 * when a lone CR, VT or FF became LF (CRLF alone is ordinary mail, no flag).
 */
export const cleanBodyText = (raw: string, options: { readonly keepJoiners?: boolean } = {}): CleanedBody => {
  const flags: BodyFlag[] = [];
  let s = raw.replace(/\r\n/g, "\n");
  const breaks = s.replace(/\r/g, "\n").replace(BREAKING_CONTROLS, "\n");
  if (breaks !== s) flags.push("line_breaks_normalised");
  s = breaks;
  const strip = (re: RegExp, flag: DisplayFlag) => {
    const out = s.replace(re, "");
    if (out !== s) flags.push(flag);
    s = out;
  };
  strip(BODY_CONTROLS, "controls_stripped");
  strip(BIDI, "bidi_stripped");
  strip(options.keepJoiners ? INVISIBLE_KEEP_JOINERS : INVISIBLE, "invisible_stripped");
  return { value: s.normalize("NFC"), flags };
};
