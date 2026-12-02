// Spike 0004, question 3: `textSource` says whether any of `text` was derived
// from HTML, decided from what postal-mime did for each text node.
import { describe, expect, it } from "vitest";
import { parseMessage } from "../src/parse.ts";

const parse = async (lines: string[]) => {
  const r = await parseMessage(new TextEncoder().encode(lines.join("\r\n")).buffer as ArrayBuffer);
  if (!r.ok) throw new Error(r.unparsed);
  return r;
};

const PLAIN = ["Content-Type: text/plain", "", "plain body"];
const HTML = ["Content-Type: text/html", "", "<body><p>html body</p><div style=display:none>hidden</div></body>"];
const part = (boundary: string, ...parts: string[][]) => [
  ...parts.flatMap((p) => [`--${boundary}`, ...p]),
  `--${boundary}--`,
  "",
];

describe("what postal-mime itself does (characterisation)", () => {
  it("leaves `text` undefined for an HTML-only message", async () => {
    const r = await parse(HTML);
    expect(r.email.text).toBeUndefined();
    expect(r.email.html).toContain("html body");
  });
});

describe("textSource", () => {
  it("text/plain only: text/plain", async () => {
    const r = await parse(PLAIN);
    expect(r.textSource).toBe("text/plain");
    expect(r.text?.trim()).toBe("plain body");
  });

  it("HTML only: html_derived, and we derive the text postal-mime leaves out", async () => {
    const r = await parse(HTML);
    expect(r.textSource).toBe("html_derived");
    expect(r.text).toContain("html body");
    expect(r.text).toContain("hidden");
    expect(r.text).not.toContain("<p>");
  });

  it("HTML only, base64 in a legacy charset: derived text is decoded", async () => {
    const r = await parse([
      "Content-Type: text/html; charset=iso-8859-1",
      "Content-Transfer-Encoding: base64",
      "",
      btoa("<body>Ol\xe1 &amp; adeus</body>"),
    ]);
    expect(r.textSource).toBe("html_derived");
    expect(r.text?.trim()).toBe("Olá & adeus");
  });

  it("HTML only, holding a line that looks like a MIME boundary: derived whole", async () => {
    const r = await parse(["Content-Type: text/html", "", "<body>a", "--b", "Content-Type: text/plain", "", "b</body>"]);
    expect(r.text).toContain("a");
    expect(r.text).toContain("Content-Type: text/plain");
  });

  it("multipart/alternative with text/plain and HTML: text/plain, and text is the plain part only", async () => {
    const r = await parse(['Content-Type: multipart/alternative; boundary="a"', "", ...part("a", PLAIN, HTML)]);
    expect(r.textSource).toBe("text/plain");
    expect(r.text?.trim()).toBe("plain body");
  });

  it("multipart/alternative with only HTML: html_derived", async () => {
    const r = await parse(['Content-Type: multipart/alternative; boundary="a"', "", ...part("a", HTML)]);
    expect(r.textSource).toBe("html_derived");
    expect(r.text).toContain("html body");
  });

  it("multipart/mixed with text/plain and an inline HTML part: html_derived, text holds both", async () => {
    const r = await parse(['Content-Type: multipart/mixed; boundary="m"', "", ...part("m", PLAIN, HTML)]);
    expect(r.textSource).toBe("html_derived");
    expect(r.text).toContain("plain body");
    expect(r.text).toContain("hidden");
  });

  it("multipart/mixed with an alternative and a further inline HTML part: html_derived", async () => {
    const alt = ['Content-Type: multipart/alternative; boundary="a"', "", ...part("a", PLAIN, HTML)];
    const r = await parse(['Content-Type: multipart/mixed; boundary="m"', "", ...part("m", alt, HTML)]);
    expect(r.textSource).toBe("html_derived");
  });

  it("multipart/mixed with text/plain and an HTML attachment: text/plain", async () => {
    const att = ["Content-Type: text/html", "Content-Disposition: attachment; filename=a.html", "", "<b>attached</b>"];
    const r = await parse(['Content-Type: multipart/mixed; boundary="m"', "", ...part("m", PLAIN, att)]);
    expect(r.textSource).toBe("text/plain");
    expect(r.text).not.toContain("attached");
  });

  it("a forwarded message that is HTML only, inside a text/plain message: html_derived", async () => {
    const fwd = ["Content-Type: message/rfc822", "", "Subject: inner", ...HTML];
    const r = await parse(['Content-Type: multipart/mixed; boundary="m"', "", ...part("m", PLAIN, fwd)]);
    expect(r.textSource).toBe("html_derived");
    expect(r.text).toContain("html body");
  });

  it("a forwarded text/plain message inside a text/plain message: text/plain", async () => {
    const fwd = ["Content-Type: message/rfc822", "", "Subject: inner", ...PLAIN];
    const r = await parse(['Content-Type: multipart/mixed; boundary="m"', "", ...part("m", PLAIN, fwd)]);
    expect(r.textSource).toBe("text/plain");
  });

  it("no text part at all: none", async () => {
    const att = ["Content-Type: application/pdf", "Content-Disposition: attachment; filename=a.pdf", "", "PDF"];
    const r = await parse(['Content-Type: multipart/mixed; boundary="m"', "", ...part("m", att)]);
    expect(r.textSource).toBe("none");
    expect(r.text).toBeUndefined();
  });
});
