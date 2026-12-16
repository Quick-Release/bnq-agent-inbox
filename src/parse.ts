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

/**
 * Where `text` came from (ADR 0007): `text/plain` when every text node had a
 * text/plain part, `html_derived` when at least one was converted from HTML
 * (hidden HTML text survives the conversion, spike 0004), `none` when there is
 * no text at all.
 */
export type TextSource = "text/plain" | "html_derived" | "none";

export type ParseOutcome =
  | {
      readonly ok: true;
      readonly email: Email;
      /** postal-mime's `text`, or our conversion of `html` when it gives none (HTML-only mail). */
      readonly text: string | undefined;
      readonly textSource: TextSource;
    }
  | { readonly ok: false; readonly unparsed: string };

/**
 * postal-mime's per-node text state after `parse` (v4.2.1, `@internal`, not
 * in its typings). Each entry is one text node, or one multipart/alternative:
 * when the body is rendered as plain text, an entry without `plain` items is
 * converted from its `html` items. Pinned by test/text-source.test.ts.
 */
interface TextItem {
  readonly type: "text" | "subMessage";
}
interface ParserInternals {
  readonly textMap: Map<unknown, { readonly plain?: TextItem[]; readonly html?: TextItem[] }>;
  readonly textTypes: Set<"plain" | "html">;
}

const internals = (parser: PostalMime): ParserInternals => {
  const p = parser as unknown as Partial<ParserInternals>;
  if (!(p.textMap instanceof Map) || !(p.textTypes instanceof Set)) {
    throw new Error("postal-mime internals changed: textMap/textTypes missing (see src/parse.ts)");
  }
  return p as ParserInternals;
};

/** True when rendering plain text converted at least one HTML part. */
const derivedFromHtml = ({ textMap }: ParserInternals): boolean =>
  [...textMap.values()].some((entry) => !entry.plain && (entry.html ?? []).some((item) => item.type === "text"));

const toBase64 = (s: string): string => {
  const bytes = new TextEncoder().encode(s);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

/**
 * postal-mime renders no `text` when the message has no text/plain part at
 * all, and does not export its `htmlToText`. Run the already decoded HTML
 * through the same converter by parsing a two-part message: an empty
 * text/plain part forces conversion of the HTML part. Base64 keeps any line
 * of the HTML from reading as a boundary.
 */
export const htmlToText = async (html: string): Promise<string> => {
  const raw = [
    'Content-Type: multipart/mixed; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "",
    "--b",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    toBase64(html),
    "--b--",
    "",
  ].join("\r\n");
  const email = await PostalMime.parse(new TextEncoder().encode(raw).buffer as ArrayBuffer, PARSE_OPTIONS);
  // The empty plain part renders as "", joined to the HTML's text with "\n".
  return (email.text ?? "").replace(/^\n/, "");
};

/**
 * Parses an `ArrayBuffer` in place (postal-mime copies a `Uint8Array` or a
 * stream, but uses an `ArrayBuffer` as is). Limit errors become an
 * `unparsed` outcome; anything else (a bug in our call) is thrown.
 */
export const parseMessage = async (raw: ArrayBuffer): Promise<ParseOutcome> => {
  const parser = new PostalMime(PARSE_OPTIONS);
  let email: Email;
  try {
    email = await parser.parse(raw);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && LIMIT_CODES.has(code)) return { ok: false, unparsed: code };
    throw error;
  }
  const state = internals(parser);
  if (email.text !== undefined) {
    return { ok: true, email, text: email.text, textSource: derivedFromHtml(state) ? "html_derived" : "text/plain" };
  }
  if (email.html !== undefined) {
    return { ok: true, email, text: await htmlToText(email.html), textSource: "html_derived" };
  }
  return { ok: true, email, text: undefined, textSource: "none" };
};
