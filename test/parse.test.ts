// postal-mime on broken mail, inside workerd (spike 0003, question 2).
import { describe, expect, it } from "vitest";
import { PARSE_OPTIONS, parseMessage } from "../src/parse.ts";

const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const bytes = (...parts: Array<string | number[]>) => {
  const chunks = parts.map((p) => (typeof p === "string" ? new TextEncoder().encode(p) : new Uint8Array(p)));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) (out.set(c, o), (o += c.length));
  return out.buffer as ArrayBuffer;
};

const parsed = async (raw: ArrayBuffer) => {
  const r = await parseMessage(raw);
  if (!r.ok) throw new Error(`unparsed: ${r.unparsed}`);
  return r.email;
};

describe("charsets", () => {
  it("decodes an unknown charset label as UTF-8 when the bytes are UTF-8", async () => {
    const e = await parsed(enc("Content-Type: text/plain; charset=x-made-up\r\n\r\nOlá"));
    expect(e.text?.trim()).toBe("Olá");
  });

  it("falls back to windows-1252 for an unknown label with non-UTF-8 bytes", async () => {
    const e = await parsed(bytes("Content-Type: text/plain; charset=x-made-up\r\n\r\nOl", [0xe1]));
    expect(e.text?.trim()).toBe("Olá");
  });

  it("decodes iso-8859-1 and windows-1252 through workerd's TextDecoder", async () => {
    const e = await parsed(bytes("Content-Type: text/plain; charset=iso-8859-1\r\n\r\nAt", [0xe9], " j", [0xe1, 0x80]));
    expect(e.text?.trim()).toBe("Até já€");
  });

  it("decodes Shift_JIS (a legacy multi-byte label)", async () => {
    // 日本 in Shift_JIS
    const e = await parsed(bytes("Content-Type: text/plain; charset=shift_jis\r\n\r\n", [0x93, 0xfa, 0x96, 0x7b]));
    expect(e.text?.trim()).toBe("日本");
  });

  it("decodes iso-2022-kr (WHATWG 'replacement') to U+FFFD, without throwing", async () => {
    const e = await parsed(enc("Content-Type: text/plain; charset=iso-2022-kr\r\n\r\nhello"));
    expect(e.text).toContain("�");
  });

  it("reads raw 8-bit headers as UTF-8, else windows-1252", async () => {
    const utf8 = await parsed(enc("Subject: Olá\r\n\r\nx"));
    const latin = await parsed(bytes("Subject: Ol", [0xe1], "\r\n\r\nx"));
    expect(utf8.subject).toBe("Olá");
    expect(latin.subject).toBe("Olá");
  });
});

describe("broken structure", () => {
  it("reads a multipart without a boundary parameter as text", async () => {
    const e = await parsed(enc("Content-Type: multipart/mixed\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\nhi\r\n--x--\r\n"));
    expect(e.text).toContain("hi");
    expect(e.attachments).toHaveLength(0);
  });

  it("parses a multipart whose closing boundary is missing", async () => {
    const e = await parsed(
      enc('Content-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nbody\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\n\r\nPDF'),
    );
    expect(e.text?.trim()).toBe("body");
    expect(e.attachments.map((a) => a.filename)).toEqual(["a.pdf"]);
  });

  it("tolerates invalid base64 in an attachment", async () => {
    const e = await parsed(
      enc('Content-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\n\r\n!!!not*base64###\r\n--b--\r\n'),
    );
    expect(e.attachments).toHaveLength(1);
  });

  it("parses an empty input to an empty message", async () => {
    const e = await parsed(new ArrayBuffer(0));
    expect(e.attachments).toEqual([]);
  });
});

describe("limits (PARSE_OPTIONS)", () => {
  const nested = (depth: number) => {
    let s = "Content-Type: text/plain\r\n\r\nleaf\r\n";
    for (let i = 0; i < depth; i++) s = `Content-Type: multipart/mixed; boundary="b${i}"\r\n\r\n--b${i}\r\n${s}--b${i}--\r\n`;
    return enc(s);
  };

  it("marks nesting deeper than maxNestingDepth as unparsed (EMAXNESTINGDEPTH)", async () => {
    expect(await parseMessage(nested(300))).toEqual({ ok: false, unparsed: "EMAXNESTINGDEPTH" });
    expect((await parseMessage(nested(PARSE_OPTIONS.maxNestingDepth - 2))).ok).toBe(true);
  });

  it("marks more parts than maxPartCount as unparsed (EMAXPARTCOUNT)", async () => {
    const parts = Array.from({ length: 20_000 }, (_, i) => `--b\r\nContent-Type: text/plain\r\n\r\n${i}\r\n`).join("");
    expect(await parseMessage(enc(`Content-Type: multipart/mixed; boundary="b"\r\n\r\n${parts}--b--\r\n`))).toEqual({
      ok: false,
      unparsed: "EMAXPARTCOUNT",
    });
  });

  it("marks headers over maxHeadersSize as unparsed (EMAXHEADERSIZE)", async () => {
    const huge = Array.from({ length: 40_000 }, (_, i) => `X-Pad-${i}: ${"a".repeat(50)}`).join("\r\n");
    expect(await parseMessage(enc(`${huge}\r\n\r\nbody`))).toEqual({ ok: false, unparsed: "EMAXHEADERSIZE" });
  });

  it("keeps message/rfc822 deeper than maxRfc822NestingDepth as a flagged attachment", async () => {
    let s = "Subject: innermost\r\nContent-Type: text/plain\r\n\r\nsecret payload\r\n";
    for (let i = 0; i < PARSE_OPTIONS.maxRfc822NestingDepth + 2; i++) s = `Subject: level ${i}\r\nContent-Type: message/rfc822\r\n\r\n${s}`;
    const e = await parsed(enc(s));
    expect(e.attachments.some((a) => a.rfc822DepthExceeded)).toBe(true);
    expect(e.text ?? "").not.toContain("secret payload");
  });
});

describe("delivery status reports", () => {
  it("keeps the bounced original as an attachment, not in the text", async () => {
    const dsn = [
      'Content-Type: multipart/report; report-type=delivery-status; boundary="r"',
      "",
      "--r",
      "Content-Type: text/plain",
      "",
      "Delivery failed.",
      "--r",
      "Content-Type: message/delivery-status",
      "",
      "Reporting-MTA: dns; mx.outside.test",
      "",
      "Final-Recipient: rfc822; gone@outside.test",
      "Action: failed",
      "Status: 5.1.1",
      "--r",
      "Content-Type: message/rfc822",
      "",
      "Subject: original",
      "",
      "original body text",
      "--r--",
      "",
    ].join("\r\n");
    const e = await parsed(enc(dsn));
    expect(e.text).toContain("Delivery failed.");
    expect(e.text).not.toContain("original body text");
    expect(e.attachments.map((a) => a.mimeType)).toContain("message/rfc822");
  });
});
