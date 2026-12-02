import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { inboxStub } from "../src/inbox-do.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { OUTLOOK_AUTH } from "./mail-auth-fixtures.ts";
import { acceptAndConsume, authenticatedMime, cloudflareAuth, createAllowlistedInbox, inboxIdOf, mime } from "./mail-test-helpers.ts";

const allowlistedInbox = async (localPart: string) => {
  const inboxId = await createAllowlistedInbox(env.CLIENT_A, localPart);
  return { inboxId, to: `${localPart}@example.test`, inbox: inboxStub(env, inboxId) };
};

const storeMail = async (to: string, raw: string) => messageIdFromRawKey((await acceptAndConsume(to, raw)).r2Key)!;

describe("message content at ingestion", () => {
  it("preserves plain text from a multipart alternative and records its source", async () => {
    const { inbox, to } = await allowlistedInbox("content-alternative");
    const body = [
      "--b", "Content-Type: text/plain; charset=utf-8", "", "plain\u200btext", "",
      "--b", "Content-Type: text/html", "", "<p>HTML alternative</p>", "--b--",
    ].join("\r\n");
    const raw = authenticatedMime(to, "alternative", body).replace(
      "Content-Type: text/plain; charset=utf-8", 'Content-Type: multipart/alternative; boundary="b"',
    );

    const id = await storeMail(to, raw);

    expect(await inbox.getMessage(id)).toMatchObject({
      body_text: "plain\u200btext\n", text_source: "text/plain",
    });
  });

  it("stores derived text and its source for HTML-only mail", async () => {
    const { inbox, to } = await allowlistedInbox("content-html");
    const raw = authenticatedMime(to, "HTML only", "<body><p>Olá &amp; adeus</p></body>").replace(
      "Content-Type: text/plain", "Content-Type: text/html",
    );

    const id = await storeMail(to, raw);

    expect(await inbox.getMessage(id)).toMatchObject({
      body_text: "\nOlá & adeus\n", text_source: "html_derived", text_truncated: false, unparsed_code: null,
    });
  });

  it("caps stored text at 1 MiB of UTF-8 without splitting a character", async () => {
    const { inbox, to } = await allowlistedInbox("content-long");
    const limit = 1024 * 1024;
    // Include the line feed the parser returns in the exact-length case.
    const prefix = "é".repeat((limit - 4) / 2) + "abc";
    const exactId = await storeMail(to, authenticatedMime(to, "exact length", prefix));
    const longId = await storeMail(to, authenticatedMime(to, "over length", `${prefix}🚀 tail`));

    const exact = await inbox.getMessage(exactId);
    expect(exact?.text_truncated).toBe(false);
    expect(new TextEncoder().encode(exact?.body_text ?? "").length).toBe(limit);
    expect(exact?.body_text?.endsWith("abc\n")).toBe(true);

    const long = await inbox.getMessage(longId);
    expect(long?.text_truncated).toBe(true);
    expect(new TextEncoder().encode(long?.body_text ?? "").length).toBe(limit - 1);
    expect(long?.body_text?.endsWith("abc")).toBe(true);
  });

  it("applies sender policy to unparsed mail and keeps no text", async () => {
    const { inboxId, inbox, to } = await allowlistedInbox("content-unparsed");
    const parts = "--b\r\nContent-Type: text/plain\r\n\r\nrawbodysentinel\r\n".repeat(501) + "--b--";
    const multipart = (raw: string) => raw.replace(
      "Content-Type: text/plain; charset=utf-8", 'Content-Type: multipart/mixed; boundary="b"',
    );
    const listed = await storeMail(to, multipart(authenticatedMime(to, "Listed", parts)));
    const unlisted = await storeMail(to, multipart(mime(to, "Unlisted", parts, [
      cloudflareAuth(OUTLOOK_AUTH), "From: Sender <sender@ua.pt>",
    ])));

    const unparsed = {
      authentication_verdict: "dmarc_pass", unparsed_code: "EMAXPARTCOUNT",
      body_text: null, text_source: "none", text_truncated: false,
    };
    expect(await inbox.getMessage(listed)).toMatchObject({ ...unparsed, state: "delivered" });
    expect(await inbox.getMessage(unlisted)).toMatchObject({
      ...unparsed, state: "quarantined", quarantine_reason: "not_allowlisted",
    });
    expect(await env.CLIENT_A.listMessages(inboxId)).toEqual({
      ok: true, messages: [expect.objectContaining({ id: listed })],
    });
    expect(await env.CLIENT_A.searchMessages(inboxId, "rawbodysentinel")).toEqual({ ok: true, hits: [] });
  });

  it("returns raw top-level header values, including encoded words and folding", async () => {
    const { inbox, to } = await allowlistedInbox("content-headers");
    const from = "=?UTF-8?Q?Jo=C3=A3o?=\r\n\t<sender@outside.test>";
    const subject = "=?UTF-8?Q?Ol=C3=A1?=\r\n  informa\u202eção  ";
    const references = "<root@outside.test>\r\n\t<parent@outside.test>";
    const contentType = 'multipart/mixed;\r\n\tboundary="part"';
    const raw = [
      cloudflareAuth("mx.cloudflare.net; dmarc=pass header.from=outside.test"),
      `From: ${from}`,
      "To: recipient@outside.test",
      "Cc: copy@outside.test",
      "Reply-To: reply@outside.test",
      `Subject: ${subject}`,
      "Date: Wed, 02 Dec 2026 01:00:00 +0000",
      "Message-ID: <child@outside.test>",
      "In-Reply-To: <parent@outside.test>",
      `References: ${references}`,
      "Auto-Submitted: auto-replied",
      "List-Id: =?UTF-8?Q?Not=C3=ADcias?= <news.outside.test>",
      `Content-Type: ${contentType}`,
      "", "--part", "Content-Type: text/plain", "", "body", "--part--", "",
    ].join("\r\n");

    const id = await storeMail(to, raw);

    expect(await inbox.getMessage(id)).toMatchObject({
      state: "delivered", from_header: from, to_header: "recipient@outside.test", cc_header: "copy@outside.test",
      reply_to: "reply@outside.test", subject, date_header: "Wed, 02 Dec 2026 01:00:00 +0000",
      message_id: "<child@outside.test>", in_reply_to: "<parent@outside.test>", references_header: references,
      auto_submitted: "auto-replied", list_id: "=?UTF-8?Q?Not=C3=ADcias?= <news.outside.test>", content_type: contentType,
    });
  });

  it("searches the cleaned subject, body and author only after delivery", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "content-search" }));
    const to = "content-search@example.test";
    const raw = mime(to, "=?UTF-8?Q?relat=C3=B3rio=E2=80=8Bmensal?=", "intro\r\ninfor\u200bma\u202eção nguồn", [
      cloudflareAuth("mx.cloudflare.net; dmarc=pass header.from=outside.test"),
      "From: =?UTF-8?Q?Com=C3=A9r=E2=80=AEcio?= <cobre\u2060azul@outside.test>",
    ]);
    const waiting = await storeMail(to, raw);
    const queries = ["relatoriomensal", "informacao", "nguon", "comercio", "cobreazul"];

    for (const query of queries) {
      expect(await env.CLIENT_A.searchMessages(inboxId, query)).toEqual({ ok: true, hits: [] });
    }

    expect(await env.CLIENT_A.addAllowlistEntries(inboxId, ["outside.test"], "user-a")).toEqual({ ok: true });
    const delivered = await storeMail(to, raw);
    for (const query of queries) {
      const result = await env.CLIENT_A.searchMessages(inboxId, query);
      expect(result.ok, query).toBe(true);
      if (!result.ok) throw new Error("search failed");
      expect(result.hits.map(({ id }) => id).sort(), query).toEqual([waiting, delivered].sort());
    }
  });

  it("searches the first 256 KiB of a longer stored body", async () => {
    const { inboxId, to, inbox } = await allowlistedInbox("content-search-length");
    const prefix = "é".repeat((256 * 1024 - 12) / 2) + " searchable ";
    const id = await storeMail(to, authenticatedMime(to, "long body", `${prefix}outsideprefix`));

    expect((await inbox.getMessage(id))?.body_text?.endsWith("outsideprefix\n")).toBe(true);
    expect(await env.CLIENT_A.searchMessages(inboxId, "searchable")).toEqual({ ok: true, hits: [{ id, subject: "long body" }] });
    expect(await env.CLIENT_A.searchMessages(inboxId, "outsideprefix")).toEqual({ ok: true, hits: [] });
  });

  it("keeps metadata when the selected headers exceed the parser's header limit", async () => {
    const { inbox, to } = await allowlistedInbox("content-header-limit");
    const references = "<root@outside.test>" + "\r\n\t<previous@outside.test>".repeat(340_000);
    const raw = `References: ${references}\r\n${authenticatedMime(to, "large references", "unparsed body")}`;

    const id = await storeMail(to, raw);

    const message = await inbox.getMessage(id);
    expect(message?.state).toBe("delivered");
    expect(message?.unparsed_code).toBe("EMAXHEADERSIZE");
    expect(message?.body_text).toBeNull();
    // Cut at 512 KiB with a flag; the whole value stays in the raw MIME.
    expect(message?.headers_truncated).toEqual(["references"]);
    expect(references.startsWith(message!.references_header!)).toBe(true);
    expect(new TextEncoder().encode(message!.references_header!).length).toBeLessThanOrEqual(512 * 1024);
    expect(message?.subject).toBe("large references");
  });

  it("answers an invalid search query with a failure value", async () => {
    const { inboxId } = await allowlistedInbox("content-invalid-query");
    for (const query of ["", "a OR", "\"unterminated"]) {
      expect(await env.CLIENT_A.searchMessages(inboxId, query), query).toEqual({ ok: false, error: "invalid query" });
    }
    expect(await env.CLIENT_A.searchMessages(inboxId, "anything")).toEqual({ ok: true, hits: [] });
  });
});
