/**
 * Mail fixtures for the agent read suites (spec #36): an inbox that delivers
 * mail from `SENDER`, a principal granted on it, and raw messages delivered
 * through the real mail handlers.
 */
import { expect } from "vitest";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { agent, freshOrganization, newInbox, ok } from "./agent-test-helpers.ts";
import { acceptAndConsume, cloudflareAuth } from "./mail-test-helpers.ts";

export const SENDER = "sender@outside.test";
export const AUTH = cloudflareAuth("mx.cloudflare.net; dkim=pass header.d=outside.test; spf=pass smtp.mailfrom=bounce@outside.test; dmarc=pass header.from=outside.test policy.dmarc=reject");

/** An inbox that delivers mail from `SENDER`, and a principal with the given scopes on it. */
export const readableInbox = async (scopes: ReadonlyArray<"read" | "act"> = ["read"]) => {
  const org = freshOrganization();
  const inbox = await newInbox(org);
  expect(await org.addAllowlistEntries(inbox.id, [SENDER])).toEqual({ ok: true });
  const reader = await agent(org);
  ok(await org.setGrant(reader.principalId, inbox.id, scopes));
  return { org, inbox, reader };
};

/** Delivers `raw` to the address through `email()` and `queue()`; returns the message id. */
export const deliverRaw = async (address: string, raw: string) => messageIdFromRawKey((await acceptAndConsume(address, raw)).r2Key)!;

/** A plain message from `from` (default `SENDER`), authenticated for outside.test. */
export const plainMail = (to: string, subject: string, body: string, from = SENDER) =>
  [AUTH, `From: <${from}>`, `To: <${to}>`, `Subject: ${subject}`, `Message-ID: <${crypto.randomUUID()}@outside.test>`,
    "Content-Type: text/plain; charset=utf-8", "", body, ""].join("\r\n");

export const base64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/.{76}/g, "$&\r\n");
};

export const encodedWord = (text: string) => `=?utf-8?b?${base64(text).replace(/\r\n/g, "")}?=`;

/** A multipart message: a base64 text/plain body (exact bytes) and the given extra parts. */
export const multipartMail = (to: string, headers: ReadonlyArray<string>, body: string, parts: ReadonlyArray<string> = []) =>
  [AUTH, ...headers, `To: <${to}>`, `Message-ID: <${crypto.randomUUID()}@outside.test>`,
    'Content-Type: multipart/mixed; boundary="b"', "",
    "--b", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", base64(body),
    ...parts, "--b--", ""].join("\r\n");

export const attachmentPart = (filename: string, type: string, content: string) =>
  ["--b", `Content-Type: ${type}`, `Content-Disposition: attachment; filename="${encodedWord(filename)}"`,
    "Content-Transfer-Encoding: base64", "", base64(content)].join("\r\n");

/** Status, content type and exact body bytes: what an agent can compare. */
export const outward = async (response: Response) => ({
  status: response.status,
  type: response.headers.get("content-type"),
  body: await response.text(),
});

export const NOT_FOUND = { status: 404, type: "application/json", body: '{"_tag":"NotFound","code":"not_found"}' };
