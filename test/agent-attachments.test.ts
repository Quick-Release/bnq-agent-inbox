/**
 * Attachment download (spec #36, ticket #42) through the Worker's `fetch`:
 * `GET /v1/inboxes/:inboxId/messages/:messageId/attachments/:index` with an
 * optional single byte range, and the metadata-only MCP
 * `get_attachment_info` tool. Mail is ingested through the real mail
 * handlers; bytes come from the real local R2 binding.
 */
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { freshIp, HOST } from "./agent-test-helpers.ts";
import { attachmentPart, deliverRaw, multipartMail, readableInbox, SENDER } from "./agent-mail-helpers.ts";

const download = (token: string, inboxId: string, messageId: string, index: number | string, headers: Record<string, string> = {}) =>
  exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages/${messageId}/attachments/${index}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp(), ...headers },
  }));

/** `length` bytes that differ at every position modulo 256, as a binary string the MIME helpers can base64. */
const binaryContent = (length: number) => String.fromCharCode(...Array.from({ length }, (_, i) => (i * 7 + 3) & 0x7f));

const bytesOf = (content: string) => new TextEncoder().encode(content);

const sha256Hex = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A message from `SENDER` with the given attachments; returns its id. */
const mailWithAttachments = async (address: string, attachments: ReadonlyArray<{ filename: string; type: string; content: string }>) =>
  deliverRaw(address, multipartMail(address, [`From: <${SENDER}>`, "Subject: files"], "see attached",
    attachments.map(({ filename, type, content }) => attachmentPart(filename, type, content))));

describe("downloading an attachment over HTTP", () => {
  it("streams the whole attachment as octet-stream with a safe disposition, nosniff, no-store and its length", async () => {
    const { inbox, reader } = await readableInbox();
    const content = binaryContent(3000);
    const id = await mailWithAttachments(inbox.address, [{ filename: "report.pdf", type: "application/pdf", content }]);

    const response = await download(reader.token, inbox.id, id, 0);

    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "application/octet-stream",
      "content-length": "3000",
      "content-disposition": 'attachment; filename="report.pdf"',
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "accept-ranges": "bytes",
      etag: `"${await sha256Hex(bytesOf(content))}"`,
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytesOf(content));
  });

  it("serves a satisfiable single range as 206 with Content-Range and the range's length", async () => {
    const { inbox, reader } = await readableInbox();
    const content = bytesOf(binaryContent(3000));
    const id = await mailWithAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: binaryContent(3000) }]);

    const cases: ReadonlyArray<[range: string, first: number, last: number]> = [
      ["bytes=100-1123", 100, 1123],
      ["bytes=2990-", 2990, 2999],
      ["bytes=-10", 2990, 2999],
      ["bytes=2900-999999", 2900, 2999],
      ["bytes=0-0", 0, 0],
      ["bytes=-5000", 0, 2999],
      ["Bytes=7-9", 7, 9],
    ];
    for (const [range, first, last] of cases) {
      const response = await download(reader.token, inbox.id, id, 0, { range });
      expect(response.status, range).toBe(206);
      expect(response.headers.get("content-range"), range).toBe(`bytes ${first}-${last}/3000`);
      expect(response.headers.get("content-length"), range).toBe(String(last - first + 1));
      expect(response.headers.get("content-type"), range).toBe("application/octet-stream");
      expect(response.headers.get("content-disposition"), range).toBe('attachment; filename="a.bin"');
      expect(new Uint8Array(await response.arrayBuffer()), range).toEqual(content.slice(first, last + 1));
    }
  });

  it("answers 416 with the size for an unsatisfiable range and for more than one range", async () => {
    const { inbox, reader } = await readableInbox();
    const id = await mailWithAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: binaryContent(3000) }]);

    for (const range of ["bytes=3000-", "bytes=3000-3005", "bytes=-0", "bytes=0-1,5-9", "bytes=0-1, 2990-"]) {
      const response = await download(reader.token, inbox.id, id, 0, { range });
      expect(response.status, range).toBe(416);
      expect(response.headers.get("content-range"), range).toBe("bytes */3000");
      expect(response.headers.get("content-type"), range).toBe("application/json");
      expect(await response.text(), range).toBe('{"_tag":"RangeNotSatisfiable","code":"range_not_satisfiable"}');
    }
  });

  it("ignores a Range header in another unit or with invalid syntax and serves the whole attachment", async () => {
    const { inbox, reader } = await readableInbox();
    const content = bytesOf(binaryContent(3000));
    const id = await mailWithAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: binaryContent(3000) }]);

    for (const range of ["items=0-1", "bytes=abc", "bytes=9-2", "bytes=", "bytes 0-1", "bytes=0-1,x", "BYTES = 7 - 9", "bytes=--1"]) {
      const response = await download(reader.token, inbox.id, id, 0, { range });
      expect(response.status, range).toBe(200);
      expect(response.headers.get("content-range"), range).toBeNull();
      expect(response.headers.get("content-length"), range).toBe("3000");
      expect(new Uint8Array(await response.arrayBuffer()), range).toEqual(content);
    }
  });

  it("builds the disposition from the cleaned filename: tabs and paths stripped, an ASCII fallback and an RFC 8187 name", async () => {
    const { inbox, reader } = await readableInbox();
    const names: ReadonlyArray<[raw: string, disposition: string]> = [
      ["relatório\tfinal.pdf", `attachment; filename="relat_riofinal.pdf"; filename*=UTF-8''relat%C3%B3riofinal.pdf`],
      ['../../x "q";.pdf', `attachment; filename="x__q__.pdf"; filename*=UTF-8''x%20%22q%22%3B.pdf`],
      ["it's (1)*.txt", `attachment; filename="it_s__1__.txt"; filename*=UTF-8''it%27s%20%281%29%2A.txt`],
      ["100%.txt", `attachment; filename="100_.txt"; filename*=UTF-8''100%25.txt`],
      ["\u202egnp.exe", `attachment; filename="gnp.exe"`],
    ];
    const id = await mailWithAttachments(inbox.address, names.map(([filename]) => ({ filename, type: "text/plain", content: "x" })));

    for (const [index, [raw, disposition]] of names.entries()) {
      const response = await download(reader.token, inbox.id, id, index);
      expect(response.headers.get("content-disposition"), raw).toBe(disposition);
      await response.arrayBuffer();
    }
  });
});
