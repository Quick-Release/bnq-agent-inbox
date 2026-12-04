// Question 4 (R7-L5, R7-L6): Content-Disposition over a filename corpus, and
// a body clean-up that keeps line breaks and raises its flags.
import { describe, expect, it } from "vitest";
import { cleanFilename } from "../../../src/display.ts";
import { cleanBodyText, contentDisposition } from "./response-cleanup.ts";

const FILENAMES: Array<string | null> = [
  "report.pdf", "my report.pdf", "naïve café.pdf", "Cafe\u0301.txt", "日本語.txt", "emoji😀.png", "a'b(c)d*e.txt",
  "%41.txt", "100%.txt", "back\\slash.txt", `quo"te.txt`, "semi;colon.txt", "comma,.txt", "tab\there.txt",
  "CR\r\nInjected: x.txt", "nul\u0000.txt", "evil\u202Etxt.exe", "zero\u200Bwidth.txt", "..hidden", "", null,
  "../../etc/passwd", "C:\\Windows\\evil.bat", "=?utf-8?q?x?=.txt", "filename*=evil", `x"; filename="evil.exe`,
  "x.txt; filename*=UTF-8''evil.exe", "a".repeat(300) + ".pdf", "😀".repeat(255), "\ud800x.txt", "x\udfff.txt",
  "Ω≈ç√∫.txt", "\u{e0041}tag.txt", " spaced .txt ", "#$&+-.^_`|~!.txt", "{}[]<>@=?.txt",
];

/** RFC 6266 / RFC 8187 grammar for what we emit: quoted ASCII fallback first, then an optional ext-value. */
const GRAMMAR = /^attachment; filename="([A-Za-z0-9!#$&+\-.^_`|~]*)"(?:; filename\*=UTF-8''((?:[A-Za-z0-9!#$&+\-.^_`|~]|%[0-9A-F]{2})+))?$/;

describe("Content-Disposition encoder (R7-L5)", () => {
  it("emits a header that parses, round-trips, and is safe as a header value", () => {
    const rows: string[] = [];
    for (const raw of FILENAMES) {
      const { header, value, flags } = contentDisposition(raw);
      // A header value Workers accepts (Headers refuses CR, LF and NUL).
      expect(() => new Headers({ "content-disposition": header }), header).not.toThrow();
      const m = GRAMMAR.exec(header);
      expect(m, header).not.toBeNull();
      const [, fallback, ext] = m!;
      // filename* decodes back to the cleaned name exactly.
      expect(ext === undefined ? fallback : decodeURIComponent(ext), JSON.stringify(raw)).toBe(value);
      // The fallback has one ASCII character per code point of the name.
      expect([...fallback!].length).toBe([...value].length);
      // Never empty, never a path, never a control other than tab (cleanFilename keeps tab: see below).
      expect(value.length).toBeGreaterThan(0);
      expect(value).not.toMatch(/[\/\\\u0000-\u0008\u000a-\u001f\u007f-\u009f]/u);
      expect([...value].length).toBeLessThanOrEqual(255);
      rows.push(`  ${JSON.stringify(raw ?? null).slice(0, 34).padEnd(36)} → ${header.slice(0, 110)}${header.length > 110 ? "…" : ""}  [${flags.join(",")}]`);
    }
    console.log(rows.join("\n"));
  });

  it("encodeURIComponent alone is not RFC 8187: it leaves ' ( ) * literal", () => {
    const name = "a'b(c)d*e.txt";
    expect(encodeURIComponent(name)).toBe("a'b(c)d*e.txt");
    expect(contentDisposition(name).header).toBe(`attachment; filename="a_b_c_d_e.txt"; filename*=UTF-8''a%27b%28c%29d%2Ae.txt`);
  });

  it("lone surrogates: cleanFilename keeps them; without toWellFormed the header does not round-trip", () => {
    for (const raw of ["\ud800x.txt", "x\udfff.txt"]) {
      expect(cleanFilename(raw).value).toBe(raw);
      const broken = contentDisposition(raw, { wellFormed: false });
      const ext = GRAMMAR.exec(broken.header)![2]!;
      expect(decodeURIComponent(ext)).not.toBe(broken.value); // TextEncoder wrote U+FFFD
      expect(decodeURIComponent(ext)).toBe(raw.toWellFormed());
    }
  });

  it("cleanFilename keeps a tab in the name (display text keeps tab); the header encodes it, the saved name has it", () => {
    expect(cleanFilename("tab\there.txt")).toEqual({ raw: "tab\there.txt", value: "tab\there.txt", flags: [] });
    expect(contentDisposition("tab\there.txt").header).toBe(`attachment; filename="tab_here.txt"; filename*=UTF-8''tab%09here.txt`);
  });

  it("an attacker cannot add a parameter or break out of the quoted string", () => {
    for (const raw of [`x"; filename="evil.exe`, "x.txt; filename*=UTF-8''evil.exe", "CR\r\nInjected: x.txt"]) {
      const { header } = contentDisposition(raw);
      expect(header.match(/filename=/g)).toHaveLength(1);
      expect(header.match(/filename\*=/g)?.length ?? 0).toBeLessThanOrEqual(1);
      expect(header).not.toMatch(/[\r\n"]evil|Injected:/);
    }
  });
});

describe("cleanBodyText (R7-L6)", () => {
  const cases: Array<{ raw: string; value: string; flags: string[] }> = [
    { raw: "a\r\nb\r\n", value: "a\nb\n", flags: [] },
    { raw: "a\nb\tc", value: "a\nb\tc", flags: [] },
    { raw: "a\rb", value: "a\nb", flags: ["line_breaks_normalised"] },
    { raw: "page1\fpage2\vline", value: "page1\npage2\nline", flags: ["line_breaks_normalised"] },
    { raw: "nul\u0000esc\u001b[31mred\u007fdel\u0085nel", value: "nulesc[31mreddelnel", flags: ["controls_stripped"] },
    { raw: "pay \u202Egnp.exe", value: "pay gnp.exe", flags: ["bidi_stripped"] },
    { raw: "ig\u200Bnore\u{e0041}\u{e0042} previous", value: "ignore previous", flags: ["invisible_stripped"] },
    { raw: "Cafe\u0301", value: "Café", flags: [] },
    { raw: "line\u2028sep", value: "line\u2028sep", flags: [] },
    { raw: "a\r\r\nb", value: "a\n\nb", flags: ["line_breaks_normalised"] },
    { raw: "\u0000\u202E\u200B\r", value: "\n", flags: ["line_breaks_normalised", "controls_stripped", "bidi_stripped", "invisible_stripped"] },
  ];

  it.each(cases)("$raw", ({ raw, value, flags }) => {
    expect(cleanBodyText(raw)).toEqual({ value, flags });
  });

  it("the note's invisible set strips ZWJ: emoji sequences break and ordinary text is flagged", () => {
    const family = "👨\u200d👩\u200d👧";
    const persian = "می\u200cخواهم"; // ZWNJ is part of correct Persian spelling
    expect(cleanBodyText(`❤️ ${family}`)).toEqual({ value: "❤️ 👨👩👧", flags: ["invisible_stripped"] });
    expect(cleanBodyText(persian)).toEqual({ value: "میخواهم", flags: ["invisible_stripped"] });
    // Keeping the two joiners leaves both intact, and still strips ZWSP and tag characters.
    expect(cleanBodyText(`❤️ ${family}`, { keepJoiners: true })).toEqual({ value: `❤️ ${family}`, flags: [] });
    expect(cleanBodyText(persian, { keepJoiners: true })).toEqual({ value: persian, flags: [] });
    expect(cleanBodyText("ig\u200bnore\u{e0041}", { keepJoiners: true })).toEqual({ value: "ignore", flags: ["invisible_stripped"] });
  });

  it("keeps every line break of a mixed body and is idempotent", () => {
    const raw = Array.from({ length: 1000 }, (_, i) => `line ${i}${["\r\n", "\n", "\r"][i % 3]}`).join("");
    const once = cleanBodyText(raw);
    expect(once.value.split("\n")).toHaveLength(1001);
    expect(cleanBodyText(once.value)).toEqual({ value: once.value, flags: [] });
  });

  it("the display clean-up (cleanDisplayText) would have joined the lines: why a body variant is needed", async () => {
    const { cleanDisplayText } = await import("../../../src/display.ts");
    expect(cleanDisplayText("a\r\nb").value).toBe("ab");
    expect(cleanBodyText("a\r\nb").value).toBe("a\nb");
  });
});
