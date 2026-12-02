import { env } from "cloudflare:test";
import { isRiskyAttachment } from "../src/attachments.ts";
import { describe, expect, it } from "vitest";
import { inboxStub } from "../src/inbox-do.ts";
import { attachmentKey, messageIdFromRawKey, messagePrefix } from "../src/mail-keys.ts";
import { accept, acceptAndConsume, authenticatedMime, consume, createAllowlistedInbox, inboxIdOf } from "./mail-test-helpers.ts";

const attachmentPart = (filename: string | null, type: string, base64: string) => [
  "--b",
  `Content-Type: ${type}`,
  filename === null ? "Content-Disposition: attachment" : `Content-Disposition: attachment; filename="${filename}"`,
  "Content-Transfer-Encoding: base64",
  "",
  base64,
].join("\r\n");

const multipartMail = (to: string, subject: string, parts: readonly string[]) =>
  authenticatedMime(to, subject, [
    "--b", "Content-Type: text/plain", "", "Message body.", ...parts, "--b--",
  ].join("\r\n")).replace(
    "Content-Type: text/plain; charset=utf-8", 'Content-Type: multipart/mixed; boundary="b"',
  );

describe("attachments at ingestion", () => {
  it("stores decoded attachment bytes and metadata, including a risky executable", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "attachment-storage");
    const to = "attachment-storage@example.test";
    const raw = multipartMail(to, "Two attachments", [
      attachmentPart("invoice.pdf", "application/pdf", "AP9wZGY="),
      attachmentPart("payload.EXE", "application/octet-stream", "TVoQgAA="),
    ]);

    const { r2Key } = await acceptAndConsume(to, raw);
    const id = messageIdFromRawKey(r2Key)!;
    const pdfKey = `${inboxId}/${id}/att/0`;
    const exeKey = `${inboxId}/${id}/att/1`;

    expect(await inboxStub(env, inboxId).getMessage(id)).toMatchObject({
      state: "delivered",
      attachments: [
        {
          attachment_index: 0, r2_key: pdfKey, filename: "invoice.pdf", declared_type: "application/pdf",
          size: 5, sha256: "1b8ed5f732fb7fc14e1b219a93cf767df98f440af6ae718c93cacece2ef04113",
          risky: false, scan_state: "not_scanned",
        },
        {
          attachment_index: 1, r2_key: exeKey, filename: "payload.EXE", declared_type: "application/octet-stream",
          size: 5, sha256: "33d5ef2e571492559c1a0fe5b35509312ab2261e6056eeb6d5a548a41625a3f4",
          risky: true, scan_state: "not_scanned",
        },
      ],
    });
    const stored = await env.MAIL.list({ prefix: messagePrefix(inboxId, id) });
    expect(stored.objects.map(({ key }) => key).sort()).toEqual([pdfKey, exeKey, r2Key]);
    const pdf = await env.MAIL.get(pdfKey);
    const exe = await env.MAIL.get(exeKey);
    expect(new Uint8Array(await pdf!.arrayBuffer())).toEqual(new Uint8Array([0, 255, 112, 100, 102]));
    expect(new Uint8Array(await exe!.arrayBuffer())).toEqual(new Uint8Array([77, 90, 16, 128, 0]));
  });

  it("labels risky filenames and declared types without blocking delivery", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "attachment-risk");
    const to = "attachment-risk@example.test";
    const raw = multipartMail(to, "Risky attachments", [
      attachmentPart("sheet.XLSM", "application/octet-stream", "eA=="),
      attachmentPart("ordinary.pdf", "application/vnd.ms-word.document.macroEnabled.12", "eA=="),
      attachmentPart("archive.tar.gz", "application/octet-stream", "eA=="),
      attachmentPart("ordinary.txt", "application/zip", "eA=="),
      attachmentPart("page.html", "text/plain", "eA=="),
      attachmentPart(null, "text/html", "eA=="),
      attachmentPart("diagram.svg", "application/octet-stream", "eA=="),
      attachmentPart("image.png", "image/svg+xml", "eA=="),
      attachmentPart("generic", "application/octet-stream", "eA=="),
    ]);

    const { r2Key } = await acceptAndConsume(to, raw);
    const id = messageIdFromRawKey(r2Key)!;

    expect(await inboxStub(env, inboxId).getMessage(id)).toMatchObject({
      state: "delivered",
      attachments: [
        { filename: "sheet.XLSM", risky: true },
        { declared_type: "application/vnd.ms-word.document.macroenabled.12", risky: true },
        { filename: "archive.tar.gz", risky: true },
        { declared_type: "application/zip", risky: true },
        { filename: "page.html", risky: true },
        { filename: null, declared_type: "text/html", risky: true },
        { filename: "diagram.svg", risky: true },
        { declared_type: "image/svg+xml", risky: true },
        { filename: "generic", risky: false },
      ],
    });
  });

  it("preserves a hostile filename and indexes its cleaned name on delivery and release", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "attachment-search" }));
    const inbox = inboxStub(env, inboxId);
    const to = "attachment-search@example.test";
    const parts = [attachmentPart("=?utf-8?q?../pathsentinel/relat=C3=B3=E2=80=AErio=00mensal.pdf?=", "application/pdf", "eA==")];
    const rawFilename = "../pathsentinel/relató\u202erio\u0000mensal.pdf";

    const waiting = messageIdFromRawKey((await acceptAndConsume(to, multipartMail(to, "Waiting", parts))).r2Key)!;
    expect(await inbox.getMessage(waiting)).toMatchObject({
      state: "quarantined", attachments: [{ filename: rawFilename }],
    });
    expect(await env.CLIENT_A.searchMessages(inboxId, "relatoriomensal")).toEqual({ ok: true, hits: [] });

    expect(await env.CLIENT_A.addAllowlistEntries(inboxId, ["outside.test"], "user-a")).toEqual({ ok: true });
    expect(await env.CLIENT_A.searchMessages(inboxId, "relatoriomensal")).toEqual({
      ok: true, hits: [{ id: waiting, subject: "Waiting" }],
    });

    const delivered = messageIdFromRawKey((await acceptAndConsume(to, multipartMail(to, "Delivered", parts))).r2Key)!;
    expect(await inbox.getMessage(delivered)).toMatchObject({
      state: "delivered", attachments: [{ filename: rawFilename }],
    });
    expect(await env.CLIENT_A.searchMessages(inboxId, "relatoriomensal")).toEqual({
      ok: true,
      hits: expect.arrayContaining([{ id: waiting, subject: "Waiting" }, { id: delivered, subject: "Delivered" }]),
    });
    expect(await env.CLIENT_A.searchMessages(inboxId, "pathsentinel")).toEqual({ ok: true, hits: [] });
  });

  it("deletes the whole message prefix and acknowledges mail for an inbox deleted in flight", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "attachment-inactive");
    const to = "attachment-inactive@example.test";
    const raw = multipartMail(to, "Accepted before deletion", [attachmentPart("invoice.pdf", "application/pdf", "eA==")]);
    const { sent, rejected } = await accept(to, raw);
    expect(rejected).toEqual([]);
    expect(sent).toHaveLength(1);
    const pointer = sent[0]!;
    const id = messageIdFromRawKey(pointer.r2Key)!;
    const prefix = messagePrefix(inboxId, id);
    const neighbor = (await accept(to, authenticatedMime(to, "Another message", "Message body."))).sent[0]!;

    // A previous attempt can write attachments before it reaches the inbox DO.
    await env.MAIL.put(attachmentKey(inboxId, id, 0), "x");
    expect((await env.MAIL.list({ prefix })).objects).toHaveLength(2);
    // There is no deletion RPC yet. Set the lifecycle state the consumer reads.
    await env.CONTROL.prepare("UPDATE inboxes SET status = 'deleted' WHERE id = ?").bind(inboxId).run();

    expect((await consume(pointer)).explicitAcks).toHaveLength(1);
    expect((await env.MAIL.list({ prefix })).objects).toEqual([]);
    expect(await inboxStub(env, inboxId).getMessage(id)).toBeNull();
    expect(await env.MAIL.head(neighbor.r2Key)).not.toBeNull();
    expect((await consume(pointer)).explicitAcks).toHaveLength(1);
  });

  it("keeps accepted mail in R2 for a paused inbox and stores it once the inbox is active again", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "attachment-paused");
    const to = "attachment-paused@example.test";
    const pointer = (await accept(to, authenticatedMime(to, "Accepted before pause", "Message body."))).sent[0]!;
    const id = messageIdFromRawKey(pointer.r2Key)!;
    // There is no lifecycle RPC yet. Set the state the consumer reads.
    await env.CONTROL.prepare("UPDATE inboxes SET status = 'paused' WHERE id = ?").bind(inboxId).run();

    expect((await consume(pointer)).explicitAcks).toHaveLength(1);
    expect(await env.MAIL.head(pointer.r2Key)).not.toBeNull();
    expect(await inboxStub(env, inboxId).getMessage(id)).toBeNull();

    // After resume, the reconciliation sweep re-enqueues the same pointer.
    await env.CONTROL.prepare("UPDATE inboxes SET status = 'active' WHERE id = ?").bind(inboxId).run();
    expect((await consume(pointer)).explicitAcks).toHaveLength(1);
    expect(await inboxStub(env, inboxId).getMessage(id)).toMatchObject({ state: "delivered", subject: "Accepted before pause" });
  });

  it("overwrites the same attachment objects and preserves one set of metadata on replay", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "attachment-replay");
    const inbox = inboxStub(env, inboxId);
    const to = "attachment-replay@example.test";
    const raw = multipartMail(to, "Retry", [
      attachmentPart("invoice.pdf", "application/pdf", "ZmlsZQ=="),
      attachmentPart("archive.zip", "application/zip", "eA=="),
    ]);

    const pointer = await acceptAndConsume(to, raw);
    const id = messageIdFromRawKey(pointer.r2Key)!;
    const before = await inbox.getMessage(id);
    expect(before?.attachments).toHaveLength(2);
    const [pdf, zip] = before!.attachments;
    await env.MAIL.put(pdf!.r2_key, "stale bytes");

    expect((await consume(pointer)).explicitAcks).toHaveLength(1);
    expect(await inbox.getMessage(id)).toEqual(before);
    const stored = await env.MAIL.list({ prefix: messagePrefix(inboxId, id) });
    expect(stored.objects.map(({ key }) => key).sort()).toEqual([pdf!.r2_key, zip!.r2_key, pointer.r2Key]);
    expect(await (await env.MAIL.get(pdf!.r2_key))?.text()).toBe("file");
  });

  it("stores calendar attachments and hashes their stored bytes", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "attachment-calendar");
    const to = "attachment-calendar@example.test";
    const raw = multipartMail(to, "Calendar", [
      attachmentPart("event.ics", "text/calendar", "QkVHSU46VkNBTEVOREFSCkVORDpWQ0FMRU5EQVIK"),
    ]);

    const { r2Key } = await acceptAndConsume(to, raw);
    const id = messageIdFromRawKey(r2Key)!;
    const key = attachmentKey(inboxId, id, 0);

    expect(await inboxStub(env, inboxId).getMessage(id)).toMatchObject({
      attachments: [{
        r2_key: key, filename: "event.ics", size: 30,
        sha256: "be46d5a463390b4537813cac084ae608c121650f383bc72707d32a37241905d1",
      }],
    });
    expect(await (await env.MAIL.get(key))?.text()).toBe("BEGIN:VCALENDAR\nEND:VCALENDAR\n");
  });

  it("keeps only raw MIME when a multipart message exceeds the parse limit", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "attachment-unparsed");
    const to = "attachment-unparsed@example.test";
    const part = attachmentPart("invoice.pdf", "application/pdf", "eA==");
    const raw = multipartMail(to, "Too many parts", Array<string>(501).fill(part));

    const { r2Key } = await acceptAndConsume(to, raw);
    const id = messageIdFromRawKey(r2Key)!;

    expect(await inboxStub(env, inboxId).getMessage(id)).toMatchObject({
      state: "delivered", unparsed_code: "EMAXPARTCOUNT", attachments: [],
    });
    const stored = await env.MAIL.list({ prefix: messagePrefix(inboxId, id) });
    expect(stored.objects.map(({ key }) => key)).toEqual([r2Key]);
  });
});

describe("risky attachment label (pure)", () => {
  it("is not bypassed by what Windows drops when saving a file", () => {
    for (const name of ["invoice.exe.", "invoice.EXE ", "invoice.exe. . ", "x.exe::$DATA", "x.exe:stream", "pay.msix", "disk.vhdx"]) {
      expect(isRiskyAttachment(name, "application/octet-stream"), name).toBe(true);
    }
    expect(isRiskyAttachment("report.pdf.", "application/pdf")).toBe(false);
    expect(isRiskyAttachment(null, "application/x-zip")).toBe(true);
  });
});
