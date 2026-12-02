/**
 * Parsing with postal-mime (feature 03, spike 0003). Limits are set
 * explicitly, tighter than the library defaults; a message over a limit is
 * kept raw and marked unparsed rather than retried, since retrying cannot
 * change the outcome.
 */
import PostalMime, { type Email } from "postal-mime";

export const PARSE_OPTIONS = {
  /** Keep attachments as ArrayBuffer; "base64" or "utf8" copies every attachment again. */
  attachmentEncoding: "arraybuffer",
  maxNestingDepth: 50,
  maxHeadersSize: 512 * 1024,
  maxPartCount: 500,
  maxRfc822NestingDepth: 3,
  maxForwardedAddresses: 1000,
} as const;

const LIMIT_CODES = new Set(["EMAXNESTINGDEPTH", "EMAXHEADERSIZE", "EMAXPARTCOUNT", "EMAXFORWARDEDADDRESSES"]);

export type ParseOutcome =
  | { readonly ok: true; readonly email: Email }
  | { readonly ok: false; readonly unparsed: string };

/**
 * Parses an `ArrayBuffer` in place (postal-mime copies a `Uint8Array` or a
 * stream, but uses an `ArrayBuffer` as is). Limit errors become an
 * `unparsed` outcome; anything else (a bug in our call) is thrown.
 */
export const parseMessage = async (raw: ArrayBuffer): Promise<ParseOutcome> => {
  try {
    return { ok: true, email: await PostalMime.parse(raw, PARSE_OPTIONS) };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && LIMIT_CODES.has(code)) return { ok: false, unparsed: code };
    throw error;
  }
};
