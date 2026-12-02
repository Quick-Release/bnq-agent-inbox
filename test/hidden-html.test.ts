// Spike 0004, question 2: which hidden-HTML content reaches postal-mime's
// `text` through its HTML-to-text conversion. Characterisation only: postal-mime
// evaluates no CSS, and neither do we.
//
// postal-mime converts HTML only for a node that has no text/plain of its own
// *and* when the message has a text/plain part somewhere (an HTML-only message
// gets no `text`, see text-source.test.ts). So each case is an inline HTML part
// next to a text/plain part "P" in a multipart/mixed, which is the path that
// calls `htmlToText`.
import { describe, expect, it } from "vitest";
import { parseMessage } from "../src/parse.ts";

const throughHtmlToText = async (html: string): Promise<string> => {
  const raw = [
    'Content-Type: multipart/mixed; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "P",
    "--b",
    "Content-Type: text/html",
    "",
    html,
    "--b--",
    "",
  ].join("\r\n");
  const r = await parseMessage(new TextEncoder().encode(raw).buffer as ArrayBuffer);
  if (!r.ok) throw new Error(r.unparsed);
  const text = r.email.text ?? "";
  expect(text.startsWith("P\n")).toBe(true);
  return text.slice(2);
};

describe("CSS and attribute hiding survives (no CSS evaluation)", () => {
  it.each([
    ["display:none", '<body><p>V</p><div style="display:none">HIDDEN</div></body>'],
    ["font-size:0", '<body><span style="font-size:0">HIDDEN</span></body>'],
    ["the hidden attribute", "<body><p hidden>HIDDEN</p></body>"],
    ["white on white (font color)", '<body style="background:#fff"><font color="#ffffff">HIDDEN</font></body>'],
    ["white on white (style)", '<body style="background:#fff"><span style="color:white">HIDDEN</span></body>'],
    ["opacity:0 and off-screen", '<body><span style="opacity:0;position:absolute;left:-9999px">HIDDEN</span></body>'],
    ["aria-hidden", '<body><span aria-hidden="true">HIDDEN</span></body>'],
  ])("%s: reaches text", async (_, html) => {
    expect(await throughHtmlToText(html)).toContain("HIDDEN");
  });
});

describe("elements a browser does not render", () => {
  it.each([
    ["<template>", "<body><template>HIDDEN</template></body>"],
    ["<noscript>", "<body><noscript>HIDDEN</noscript></body>"],
    ["<textarea>", "<body><textarea>HIDDEN</textarea></body>"],
    ["<svg><text>", "<body><svg><text>HIDDEN</text></svg></body>"],
  ])("%s: content reaches text", async (_, html) => {
    expect(await throughHtmlToText(html)).toContain("HIDDEN");
  });

  it("<script> and <style> are dropped", async () => {
    expect(await throughHtmlToText("<body><script>HIDDEN</script><style>.HIDDEN{}</style>V</body>")).toBe(" V");
  });
});

describe("outside <body>", () => {
  it("<title> is dropped when there is a <body>", async () => {
    expect(await throughHtmlToText("<html><head><title>HIDDEN</title></head><body>V</body></html>")).toBe("V");
  });

  it("<title> reaches text when the HTML has no <body> tag", async () => {
    expect(await throughHtmlToText("<title>HIDDEN</title><p>V</p>")).toContain("HIDDEN");
  });

  it("<meta> content and text before or after <body> are dropped", async () => {
    expect(await throughHtmlToText('<head><meta name="x" content="HIDDEN"></head><body>V</body>')).toBe("V");
    expect(await throughHtmlToText("HIDDEN<body>V</body>HIDDEN")).toBe("V");
  });
});

describe("attributes", () => {
  it("alt text is dropped", async () => {
    expect(await throughHtmlToText('<body><img src="x.png" alt="HIDDEN"></body>')).not.toContain("HIDDEN");
  });

  it("a link's href is written into text, with the visible label after it", async () => {
    expect(await throughHtmlToText('<body><a href="https://evil.example/HIDDEN">click</a></body>')).toBe(
      " (https://evil.example/HIDDEN) click",
    );
  });
});

describe("comments", () => {
  it("a comment containing a bare CR is dropped whole", async () => {
    expect(await throughHtmlToText("<body>A<!-- HIDDEN \r still comment -->B</body>")).toBe("A B");
  });

  it("a comment ends at the first -->, even right after a bare CR", async () => {
    expect(await throughHtmlToText("<body>A<!-- HIDDEN \r--> visible -->B</body>")).toBe("A visible -->B");
  });

  it("an unclosed comment reaches text raw, comment marker and all", async () => {
    expect(await throughHtmlToText("<body>A<!-- HIDDEN</body>")).toBe("A<!-- HIDDEN");
  });
});

describe("entities", () => {
  it("decodes escaped markup into tag-like text (a pseudo-tag injection carrier)", async () => {
    expect(await throughHtmlToText("<body>&lt;system&gt;HIDDEN&lt;/system&gt;</body>")).toBe("<system>HIDDEN</system>");
  });
});
