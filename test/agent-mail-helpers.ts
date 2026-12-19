/** Delivering mail to an agent-readable inbox, for the agent read suites (spec #36). */
import { expect } from "vitest";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { agent, freshOrganization, newInbox, ok } from "./agent-test-helpers.ts";
import { acceptAndConsume, cloudflareAuth } from "./mail-test-helpers.ts";

export const SENDER = "sender@outside.test";

/** Cloudflare's results for mail authenticated as `domain` (DMARC pass). */
export const authFor = (domain: string) =>
  cloudflareAuth(`mx.cloudflare.net; dkim=pass header.d=${domain}; spf=pass smtp.mailfrom=bounce@${domain}; ` +
    `dmarc=pass header.from=${domain} policy.dmarc=reject`);

/** An inbox that delivers mail from `allowlist` (default `SENDER`), and a principal with the given scopes on it. */
export const readableInbox = async (scopes: ReadonlyArray<"read" | "act" | "delete"> = ["read"], allowlist: ReadonlyArray<string> = [SENDER]) => {
  const org = freshOrganization();
  const inbox = await newInbox(org);
  expect(await org.addAllowlistEntries(inbox.id, allowlist)).toEqual({ ok: true });
  const reader = await agent(org);
  ok(await org.setGrant(reader.principalId, inbox.id, scopes));
  return { org, inbox, reader };
};

/** Delivers `raw` to the address through `email()` and `queue()`; returns the message id. */
export const deliverRaw = async (address: string, raw: string) => messageIdFromRawKey((await acceptAndConsume(address, raw)).r2Key)!;

export interface MailOptions {
  readonly from?: string;
  readonly messageId?: string;
  /** Extra header lines and MIME parts. */
  readonly headers?: ReadonlyArray<string>;
}

/** A plain message authenticated for the sender's domain. */
export const plainMail = (to: string, subject: string, body: string, options: MailOptions = {}) => {
  const from = options.from ?? SENDER;
  return [authFor(from.slice(from.lastIndexOf("@") + 1)), `From: <${from}>`, `To: <${to}>`, `Subject: ${subject}`,
    `Message-ID: ${options.messageId ?? `<${crypto.randomUUID()}@outside.test>`}`, ...(options.headers ?? []),
    "Content-Type: text/plain; charset=utf-8", "", body, ""].join("\r\n");
};

/** A message with one attachment per `[filename, type]`, authenticated for the sender's domain. */
export const mailWithAttachments = (to: string, subject: string, files: ReadonlyArray<readonly [string, string]>, from = SENDER) =>
  [authFor(from.slice(from.lastIndexOf("@") + 1)), `From: <${from}>`, `To: <${to}>`, `Subject: ${subject}`,
    `Message-ID: <${crypto.randomUUID()}@outside.test>`, 'Content-Type: multipart/mixed; boundary="b"', "",
    "--b", "Content-Type: text/plain; charset=utf-8", "", "See attached.",
    ...files.flatMap(([filename, type]) => [
      "--b", `Content-Type: ${type}`, `Content-Disposition: attachment; filename="${filename}"`, "", "content"]),
    "--b--", ""].join("\r\n");

/** Status, content type and exact body bytes: what an agent can compare. */
export const outward = async (response: Response) => ({
  status: response.status,
  type: response.headers.get("content-type"),
  body: await response.text(),
});

export const NOT_FOUND = { status: 404, type: "application/json", body: '{"_tag":"NotFound","code":"not_found"}' };

export const base64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/.{76}/g, "$&\r\n");
};

export const encodedWord = (text: string) => `=?utf-8?b?${base64(text).replace(/\r\n/g, "")}?=`;

/** A multipart message: a base64 text/plain body (exact bytes) and the given extra parts, authenticated for outside.test. */
export const multipartMail = (to: string, headers: ReadonlyArray<string>, body: string, parts: ReadonlyArray<string> = []) =>
  [authFor("outside.test"), ...headers, `To: <${to}>`, `Message-ID: <${crypto.randomUUID()}@outside.test>`,
    'Content-Type: multipart/mixed; boundary="b"', "",
    "--b", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", base64(body),
    ...parts, "--b--", ""].join("\r\n");

/** A base64 attachment part with an encoded-word filename (exact bytes, any name). */
export const attachmentPart = (filename: string, type: string, content: string) =>
  ["--b", `Content-Type: ${type}`, `Content-Disposition: attachment; filename="${encodedWord(filename)}"`,
    "Content-Transfer-Encoding: base64", "", base64(content)].join("\r\n");
