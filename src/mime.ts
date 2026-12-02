/**
 * MIME header handling and the duplicate key (ADR 0005). Full parsing
 * (postal-mime, attachments, encodings) happens in the consumer.
 */

export interface SplitMessage {
  readonly headerText: string;
  /** Top-level header fields in message order, unfolded (continuation lines joined with a space). */
  readonly headers: ReadonlyArray<readonly [name: string, value: string]>;
  /** A view into the raw bytes, never a copy. */
  readonly body: Uint8Array;
}

/**
 * The header block ends at the first empty line, whichever line ending the
 * message uses (`\n\n`, `\r\n\r\n`, or a mix). Returns the header end and the
 * body start.
 */
const findHeaderEnd = (raw: Uint8Array): { readonly end: number; readonly bodyStart: number } => {
  if (raw[0] === 10) return { end: 0, bodyStart: 1 };
  if (raw[0] === 13 && raw[1] === 10) return { end: 0, bodyStart: 2 };
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== 10) continue;
    if (raw[i + 1] === 10) return { end: i, bodyStart: i + 2 };
    if (raw[i + 1] === 13 && raw[i + 2] === 10) return { end: i, bodyStart: i + 3 };
  }
  return { end: raw.length, bodyStart: raw.length };
};

export const splitMessage = (raw: Uint8Array): SplitMessage => {
  const { end, bodyStart } = findHeaderEnd(raw);
  const headerText = new TextDecoder().decode(raw.subarray(0, end));
  const body = raw.subarray(bodyStart);
  const headers: Array<[string, string]> = [];
  for (const line of headerText.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length > 0) {
      const last = headers[headers.length - 1]!;
      last[1] += " " + line.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon > 0) headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  return { headerText, headers, body };
};

export const header = (m: SplitMessage, name: string): string | undefined =>
  m.headers.find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];

/**
 * Allowlist of top-level fields in the duplicate key (ADR 0005), in a fixed
 * order. Everything else is ignored, which covers trace fields (`Received`,
 * `Return-Path`), `Authentication-Results`, `ARC-*`, signatures and every
 * provider header, all of which change between delivery attempts.
 * `Content-Type` carries the boundary, so the body is read the same way;
 * `Resent-*` keeps a deliberate resend from being flagged.
 */
const KEY_HEADERS = [
  "from",
  "sender",
  "reply-to",
  "to",
  "cc",
  "date",
  "message-id",
  "in-reply-to",
  "references",
  "subject",
  "content-type",
  "content-transfer-encoding",
  "resent-from",
  "resent-date",
  "resent-message-id",
  "resent-to",
  "resent-cc",
] as const;

/** DKIM "relaxed" header value (RFC 6376 §3.4.2): unfold, collapse whitespace runs to one space, trim. */
const relaxed = (value: string): string => value.replace(/[ \t\r\n]+/g, " ").trim();

const hex = (buf: ArrayBuffer): string =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const sha256 = async (bytes: BufferSource): Promise<string> =>
  hex(await crypto.subtle.digest("SHA-256", bytes));

const CHUNK = 1024 * 1024;

/**
 * SHA-256 of the body after DKIM "simple" body canonicalisation (RFC 6376
 * §3.4.3): every line ending (CRLF, bare LF, bare CR) becomes CRLF, trailing
 * empty lines are dropped and the body ends in exactly one CRLF. Whitespace
 * inside lines is kept. Hashes in 1 MiB chunks, so a 25 MiB body is never
 * copied whole.
 */
export const bodyHash = async (body: Uint8Array): Promise<string> => {
  let end = body.length;
  while (end > 0 && (body[end - 1] === 10 || body[end - 1] === 13)) end--;
  const digest = new crypto.DigestStream("SHA-256");
  const writer = digest.getWriter();
  const out = new Uint8Array(CHUNK * 2 + 2);
  let n = 0;
  for (let i = 0; i < end; i++) {
    const b = body[i]!;
    if (b === 13) {
      out[n++] = 13;
      out[n++] = 10;
      if (body[i + 1] === 10) i++;
    } else if (b === 10) {
      out[n++] = 13;
      out[n++] = 10;
    } else {
      out[n++] = b;
    }
    if (n >= CHUNK * 2) {
      await writer.write(out.slice(0, n));
      n = 0;
    }
  }
  out[n++] = 13;
  out[n++] = 10;
  await writer.write(out.slice(0, n));
  await writer.close();
  return hex(await digest.digest);
};

/** The envelope sender as it goes into the key: lower-cased, `<>` and empty both mean the null sender. */
const envelopeSender = (from: string): string => {
  const f = from.trim().toLowerCase();
  return f === "<>" ? "" : f.replace(/^<(.*)>$/, "$1");
};

/**
 * Duplicate key (ADR 0005): SHA-256 over the envelope sender, every occurrence
 * of each allowlisted header (relaxed), and the canonical body hash. Encoded
 * as JSON, so no separator can be ambiguous. Scoped to an inbox by the caller.
 */
export const duplicateKey = async (envelopeFrom: string, m: SplitMessage): Promise<string> => {
  const headers = KEY_HEADERS.map((name) => [
    name,
    m.headers.filter(([n]) => n.toLowerCase() === name).map(([, v]) => relaxed(v)),
  ]);
  const canonical = JSON.stringify([1, envelopeSender(envelopeFrom), headers, await bodyHash(m.body)]);
  return sha256(new TextEncoder().encode(canonical));
};
