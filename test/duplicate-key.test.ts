// Duplicate key corpus (spike 0003, question 1; ADR 0005).
import { describe, expect, it } from "vitest";
import { bodyHash, duplicateKey, splitMessage } from "../src/mime.ts";

const ENVELOPE = "bounce+abc@outside.test";

const base = {
  headers: [
    "From: Sender <sender@outside.test>",
    "To: inbox@example.test",
    "Subject: Quarterly figures",
    "Date: Wed, 02 Dec 2026 01:00:00 +0000",
    "Message-ID: <m1@outside.test>",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
  ],
  body: ["Hello,", "", "the figures are attached.", ""],
};

const build = (opts: { prefix?: string[]; headers?: string[]; body?: string[]; eol?: string } = {}) => {
  const eol = opts.eol ?? "\r\n";
  return [...(opts.prefix ?? []), ...(opts.headers ?? base.headers), "", ...(opts.body ?? base.body)].join(eol);
};

const key = (raw: string | Uint8Array, envelope = ENVELOPE) =>
  duplicateKey(envelope, splitMessage(typeof raw === "string" ? new TextEncoder().encode(raw) : raw));

const without = (name: string) => base.headers.filter((h) => !h.toLowerCase().startsWith(name.toLowerCase() + ":"));

describe("duplicate key: same message", () => {
  it("ignores trace, ARC, Authentication-Results, signatures and provider headers", async () => {
    const a = build({ prefix: ["Received: from a.test by mx1.test; Wed, 02 Dec 2026 01:00:01 +0000"] });
    const b = build({
      prefix: [
        "Return-Path: <bounce+abc@outside.test>",
        "Received: from b.test by mx2.test; Wed, 02 Dec 2026 01:07:12 +0000",
        "Received-SPF: pass",
        "Authentication-Results: mx.cloudflare.net; dkim=pass; spf=pass; dmarc=pass",
        "ARC-Seal: i=1; a=rsa-sha256; cv=none; d=outside.test; s=arc; b=AAAA",
        "ARC-Message-Signature: i=1; a=rsa-sha256; d=outside.test; s=arc; b=BBBB",
        "ARC-Authentication-Results: i=1; mx.outside.test; dkim=pass",
        "DKIM-Signature: v=1; a=rsa-sha256; d=outside.test; s=s1; b=CCCC",
        "X-Gm-Message-State: AOJu0Yx",
        "X-CF-SpamH-Score: 1",
        "Message-Instance: 2",
      ],
    });
    expect(await key(a)).toBe(await key(b));
  });

  it("treats LF-only and CRLF line endings alike, in headers and body", async () => {
    expect(await key(build({ eol: "\n" }))).toBe(await key(build({ eol: "\r\n" })));
  });

  it("ignores trailing empty lines at the end of the body", async () => {
    expect(await key(build({ body: [...base.body, "", "", ""] }))).toBe(await key(build()));
  });

  it("treats a refolded or re-spaced header as the same", async () => {
    const refolded = base.headers.map((h) => (h.startsWith("Subject:") ? "Subject:  Quarterly\r\n\tfigures " : h));
    expect(await key(build({ headers: refolded }))).toBe(await key(build()));
  });

  it("ignores header name case", async () => {
    const lower = base.headers.map((h) => h.replace(/^[^:]+/, (n) => n.toLowerCase()));
    expect(await key(build({ headers: lower }))).toBe(await key(build()));
  });

  it("matches without a Message-ID when everything else is identical", async () => {
    const h = without("Message-ID");
    expect(await key(build({ headers: h }))).toBe(await key(build({ headers: h })));
  });

  it("ignores envelope sender case and angle brackets", async () => {
    expect(await key(build(), "<Bounce+ABC@outside.test>")).toBe(await key(build()));
  });
});

describe("duplicate key: different messages", () => {
  const differs = async (raw: string, envelope = ENVELOPE) => expect(await key(raw, envelope)).not.toBe(await key(build()));

  it("a different body, even with the same Message-ID", () => differs(build({ body: ["Hello,", "", "different."] })));
  it("whitespace changed inside a body line", () => differs(build({ body: ["Hello,", "", "the  figures are attached.", ""] })));
  it("a missing Message-ID with a different body", async () => {
    const h = without("Message-ID");
    expect(await key(build({ headers: h }))).not.toBe(await key(build({ headers: h, body: ["other"] })));
  });
  it("a different envelope sender", () => differs(build(), "other@outside.test"));
  it("a Resent-* block (a deliberate resend)", () =>
    differs(build({ prefix: ["Resent-From: fwd@outside.test", "Resent-Date: Thu, 03 Dec 2026 09:00:00 +0000", "Resent-Message-ID: <r1@outside.test>"] })));
  it("a different In-Reply-To", () => differs(build({ headers: [...base.headers, "In-Reply-To: <x@outside.test>"] })));
  it("a different Reply-To", () => differs(build({ headers: [...base.headers, "Reply-To: other@outside.test"] })));
  it("a repeated To field is not merged with a single one", () =>
    differs(build({ headers: [...base.headers, "To: second@example.test"] })));
  it("an 8-bit body and its quoted-printable downgrade (accepted miss)", async () => {
    const eightBit = build({ headers: [...base.headers, "Content-Transfer-Encoding: 8bit"], body: ["Olá, até já", ""] });
    const qp = build({ headers: [...base.headers, "Content-Transfer-Encoding: quoted-printable"], body: ["Ol=C3=A1, at=C3=A9 j=C3=A1", ""] });
    expect(await key(eightBit)).not.toBe(await key(qp));
  });
});

describe("header/body split", () => {
  it("splits an LF-only message at its first empty line even when a later part contains CRLFCRLF", () => {
    const raw = new TextEncoder().encode("Subject: a\nX-Other: b\n\nbody line\r\n\r\nmore");
    const m = splitMessage(raw);
    expect(m.headers.map(([n]) => n)).toEqual(["Subject", "X-Other"]);
    expect(new TextDecoder().decode(m.body)).toBe("body line\r\n\r\nmore");
  });

  it("returns the body as a view, not a copy", () => {
    const raw = new TextEncoder().encode(build());
    expect(splitMessage(raw).body.buffer).toBe(raw.buffer);
  });
});

describe("body hash", () => {
  it("canonicalises CR, LF and CRLF the same way across chunk boundaries", async () => {
    const line = "x".repeat(1000);
    const crlf = new TextEncoder().encode(Array.from({ length: 3000 }, () => line).join("\r\n"));
    const lf = new TextEncoder().encode(Array.from({ length: 3000 }, () => line).join("\n"));
    const cr = new TextEncoder().encode(Array.from({ length: 3000 }, () => line).join("\r"));
    const h = await bodyHash(crlf);
    expect(await bodyHash(lf)).toBe(h);
    expect(await bodyHash(cr)).toBe(h);
  });

  it("hashes an empty body as a single CRLF (RFC 6376 simple)", async () => {
    expect(await bodyHash(new Uint8Array())).toBe(await bodyHash(new TextEncoder().encode("\r\n\r\n")));
  });
});
