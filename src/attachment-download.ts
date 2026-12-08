/**
 * Attachment download (spec #36, research note `agent-read-api.md` §7, ADR
 * 0007): the bytes stream from R2 through the Worker as
 * `application/octet-stream`, never with the sender's declared type, with a
 * `Content-Disposition` built from the cleaned filename. The storage key is
 * resolved by the inbox DO after it checked the message is visible; it never
 * comes from the client.
 */
import { Schema } from "effect";
import { RangeNotSatisfiable } from "./agent-failures.ts";
import { cleanFilename } from "./display.ts";
import type { OpenedAttachment } from "./inbox-do.ts";

/** RFC 8187 §3.2.1 `attr-char`: ALPHA / DIGIT / "!" / "#" / "$" / "&" / "+" / "-" / "." / "^" / "_" / "`" / "|" / "~". */
const ATTR_CHAR = /^[A-Za-z0-9!#$&+\-.^_`|~]$/;

/** `filename*` value: `UTF-8''` and every byte outside `attr-char` percent-encoded (upper-case hex). */
const extValue = (value: string) => {
  let out = "UTF-8''";
  for (const byte of new TextEncoder().encode(value)) {
    const ch = String.fromCharCode(byte);
    out += byte < 0x80 && ATTR_CHAR.test(ch) ? ch : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
};

/**
 * `attachment; filename="<ASCII fallback>"[; filename*=UTF-8''<RFC 8187>]`
 * (RFC 6266 App. D). The fallback replaces every code point outside
 * `attr-char` (so also `"`, `\`, `%` and space) with `_`; `filename*` is
 * added only when the fallback loses something.
 */
export const contentDisposition = (filename: string | null) => {
  const value = cleanFilename(filename ?? "").value;
  const fallback = [...value].map((ch) => (ATTR_CHAR.test(ch) ? ch : "_")).join("");
  return fallback === value
    ? `attachment; filename="${fallback}"`
    : `attachment; filename="${fallback}"; filename*=${extValue(value)}`;
};

/** The declared `416` body, as `HttpApi` would encode it, with the size the client may ask for. */
const unsatisfiable = (size: number) => {
  const body = JSON.stringify(Schema.encodeSync(RangeNotSatisfiable)(new RangeNotSatisfiable()));
  return new Response(body, {
    status: 416,
    headers: {
      "content-type": "application/json",
      "content-length": String(new TextEncoder().encode(body).length),
      "content-range": `bytes */${size}`,
    },
  });
};

/**
 * The download response for an opened attachment, or null when R2 no longer
 * holds the object. Served as a raw `Response` so the status and every header
 * survive `HttpApi` (spike 0006); `Content-Length` is set explicitly.
 */
export const attachmentResponse = async (bucket: R2Bucket, { attachment, range }: OpenedAttachment): Promise<Response | null> => {
  const headers = new Headers({
    "content-type": "application/octet-stream",
    "content-disposition": contentDisposition(attachment.filename),
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "accept-ranges": "bytes",
    etag: `"${attachment.sha256}"`,
  });
  if (range === "unsatisfiable") return unsatisfiable(attachment.size);
  const object = await bucket.get(attachment.r2_key, range === null ? {} : { range });
  if (object === null) return null;
  if (range === null) {
    headers.set("content-length", String(object.size));
    return new Response(object.body, { status: 200, headers });
  }
  headers.set("content-length", String(range.length));
  headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
  return new Response(object.body, { status: 206, headers });
};
