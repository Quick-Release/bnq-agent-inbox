/**
 * An inbox's purpose (ADR 0004): organization-written and shown to agents as data,
 * so it is cleaned like a display string (NFC; control, bidi and invisible
 * characters removed) and trimmed before its length is checked.
 */
import { cleanDisplayText } from "./display.ts";

export const PURPOSE_MAX_CHARACTERS = 500;

/** The cleaned purpose, or `undefined` unless it is 1 to 500 characters (code points). */
export const cleanPurpose = (raw: string): string | undefined => {
  const value = cleanDisplayText(raw).value.trim();
  const length = [...value].length;
  return length >= 1 && length <= PURPOSE_MAX_CHARACTERS ? value : undefined;
};

/** Code points, as the limit counts them; the audit records this, never the text. */
export const purposeLength = (purpose: string): number => [...purpose].length;
