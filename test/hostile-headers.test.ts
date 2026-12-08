// Spike 0004, question 1: what postal-mime (as src/parse.ts calls it) returns
// for encoded words that decode to control, bidi and tag characters, and the
// clean-up applied to display fields.
import { describe, expect, it } from "vitest";
import { cleanDisplayName, cleanDisplayText, cleanFilename } from "../src/display.ts";
import { parseMessage } from "../src/parse.ts";

const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

const parsed = async (raw: string) => {
  const r = await parseMessage(enc(raw));
  if (!r.ok) throw new Error(`unparsed: ${r.unparsed}`);
  return r.email;
};

/** An RFC 2047 B-encoded UTF-8 word for any string, so astral characters survive. */
const bWord = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  return `=?utf-8?b?${btoa(String.fromCharCode(...bytes))}?=`;
};

const RLO = "\u202e";
const LRI = "\u2066";
const PDI = "\u2069";
const TAG_A = String.fromCodePoint(0xe0041);
const TAG_CANCEL = String.fromCodePoint(0xe007f);

/** One message carrying the same hostile string in every display field. */
const hostile = (word: string) =>
  [
    `From: ${word} <sender@example.test>`,
    "To: inbox@bnq.pt",
    `Subject: ${word}`,
    'Content-Type: multipart/mixed; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "body",
    "--b",
    "Content-Type: application/octet-stream",
    `Content-Description: ${word}`,
    `Content-Disposition: attachment; filename="${word}"`,
    "",
    "data",
    "--b--",
    "",
  ].join("\r\n");

const fields = async (word: string) => {
  const e = await parsed(hostile(word));
  const a = e.attachments[0]!;
  return { subject: e.subject, name: e.from?.name, address: e.from?.address, description: a.description, filename: a.filename };
};

describe("postal-mime on hostile encoded words (characterisation)", () => {
  it("folds an encoded CR LF into one space in every field", async () => {
    // Q-encoding: `=?utf-8?q?a=0D=0Ab?=`.
    expect(await fields("=?utf-8?q?a=0D=0Ab?=")).toEqual({
      subject: "a b",
      name: "a b",
      address: "sender@example.test",
      description: "a b",
      filename: "a b",
    });
  });

  it("folds a lone encoded LF or CR into a space as well", async () => {
    expect((await fields("=?utf-8?q?a=0Ab?=")).subject).toBe("a b");
    expect((await fields("=?utf-8?q?a=0Db?=")).subject).toBe("a b");
  });

  it("keeps NUL, ESC, DEL and C1 controls in every field", async () => {
    // \u009b is the C1 CSI, a terminal escape introducer on its own.
    const f = await fields(bWord("a\u0000b\u001b[31mc\u007fd\u009be"));
    const expected = "a\u0000b\u001b[31mc\u007fd\u009be";
    expect(f).toEqual({ subject: expected, name: expected, address: "sender@example.test", description: expected, filename: expected });
  });

  it("keeps a decoded tab", async () => {
    expect((await fields("=?utf-8?q?a=09b?=")).subject).toBe("a\tb");
  });

  it("keeps bidi overrides and isolates (U+202A–U+202E, U+2066–U+2069)", async () => {
    const s = `invoice${RLO}fdp.exe${LRI}x${PDI}\u202a\u202b\u202c\u202d\u2067\u2068`;
    const f = await fields(bWord(s));
    expect(f).toEqual({ subject: s, name: s, address: "sender@example.test", description: s, filename: s });
  });

  it("keeps tag characters (U+E0000 block), an invisible text channel", async () => {
    const s = `hi${TAG_A}${String.fromCodePoint(0xe0069)}${TAG_CANCEL}`;
    const f = await fields(bWord(s));
    expect(f).toEqual({ subject: s, name: s, address: "sender@example.test", description: s, filename: s });
  });

  it("keeps path separators and leading dots in filenames", async () => {
    const e = await parsed(hostile(bWord("../../etc/passwd")));
    expect(e.attachments[0]!.filename).toBe("../../etc/passwd");
    const w = await parsed(hostile(bWord("..\\..\\boot.ini")));
    expect(w.attachments[0]!.filename).toBe("..\\..\\boot.ini");
  });

  it("returns an encoded word that decodes to an address as a name only", async () => {
    const e = await parsed(`From: ${bWord("CEO <ceo@victim.example>")}\r\n\r\nx`);
    expect(e.from?.address ?? "").toBe("");
    expect(e.from?.name).toBe("CEO <ceo@victim.example>");
  });

  it("keeps a display name that looks like an address beside the real one", async () => {
    const e = await parsed(`From: "ceo@bank.example" <x@evil.example>\r\n\r\nx`);
    expect(e.from).toEqual({ name: "ceo@bank.example", address: "x@evil.example" });
  });
});

describe("cleanDisplayText", () => {
  it("leaves ordinary text alone and reports no flags", () => {
    expect(cleanDisplayText("Olá, fatura nº 12\tok")).toEqual({ raw: "Olá, fatura nº 12\tok", value: "Olá, fatura nº 12\tok", flags: [] });
  });

  it("strips C0 controls except tab, DEL and C1 controls", () => {
    const r = cleanDisplayText("a\u0000b\u001b[31mc\u007fd\u009be\r\nf\tg");
    expect(r.value).toBe("ab[31mcdef\tg");
    expect(r.raw).toBe("a\u0000b\u001b[31mc\u007fd\u009be\r\nf\tg");
    expect(r.flags).toEqual(["controls_stripped"]);
  });

  it("strips every bidi control", () => {
    const r = cleanDisplayText(`a\u061c\u200e\u200f\u202a\u202b\u202c\u202d${RLO}\u2066\u2067\u2068\u2069b`);
    expect(r.value).toBe("ab");
    expect(r.flags).toEqual(["bidi_stripped"]);
  });

  it("strips tag characters and other invisible characters", () => {
    const r = cleanDisplayText(`a${TAG_A}${TAG_CANCEL}\u200b\u200c\u200d\u2060\ufeff\u00adb`);
    expect(r.value).toBe("ab");
    expect(r.flags).toEqual(["invisible_stripped"]);
  });

  it("reports every kind it stripped, in a fixed order", () => {
    expect(cleanDisplayText(`${TAG_A}${RLO}\u0007x`).flags).toEqual(["controls_stripped", "bidi_stripped", "invisible_stripped"]);
  });

  it("NFC-normalises (RFC 6532)", () => {
    const r = cleanDisplayText("Ola\u0301");
    expect(r.value).toBe("Olá");
    expect(r.flags).toEqual([]);
  });

  it("cleans what postal-mime returned for a hostile subject", async () => {
    const e = await parsed(hostile(bWord(`pay${RLO}now\u0000${TAG_A}`)));
    expect(cleanDisplayText(e.subject!).value).toBe("paynow");
  });
});

describe("cleanDisplayName", () => {
  it("flags an @ in a display name", () => {
    expect(cleanDisplayName("ceo@bank.example")).toEqual({ raw: "ceo@bank.example", value: "ceo@bank.example", flags: ["at_sign"] });
  });

  it("flags a fullwidth or small @ that NFKC would map to @", () => {
    expect(cleanDisplayName("ceo\uff20bank.example").flags).toContain("at_sign");
    expect(cleanDisplayName("ceo\ufe6bbank.example").flags).toContain("at_sign");
  });

  it("flags an @ hidden behind stripped characters", () => {
    expect(cleanDisplayName(`ceo${RLO}@bank.example`).flags).toEqual(["bidi_stripped", "at_sign"]);
  });

  it("does not flag a plain name", () => {
    expect(cleanDisplayName("Alice Example").flags).toEqual([]);
  });
});

describe("cleanFilename", () => {
  it("keeps an ordinary name", () => {
    expect(cleanFilename("fatura 12.pdf")).toEqual({ raw: "fatura 12.pdf", value: "fatura 12.pdf", flags: [] });
  });

  it("keeps only the last path segment, for / and \\", () => {
    expect(cleanFilename("../../etc/passwd")).toMatchObject({ value: "passwd", flags: ["path_stripped"] });
    expect(cleanFilename("..\\..\\boot.ini")).toMatchObject({ value: "boot.ini", flags: ["path_stripped"] });
    expect(cleanFilename("C:\\Users\\a\\x.exe").value).toBe("x.exe");
  });

  it("strips leading dots, so the name is never hidden or relative", () => {
    expect(cleanFilename(".bashrc")).toMatchObject({ value: "bashrc", flags: ["path_stripped"] });
    expect(cleanFilename("..")).toMatchObject({ value: "attachment", flags: ["path_stripped"] });
    expect(cleanFilename("a/..")).toMatchObject({ value: "attachment" });
  });

  it("falls back to `attachment` for an empty or all-invisible name", () => {
    expect(cleanFilename("").value).toBe("attachment");
    expect(cleanFilename(`${RLO}\u0000`).value).toBe("attachment");
    expect(cleanFilename("dir/").value).toBe("attachment");
  });

  it("strips bidi overrides that disguise the extension", () => {
    // Displays as "invoiceexe.pdf" with the override, really ends in .exe.
    expect(cleanFilename(`invoice${RLO}fdp.exe`)).toMatchObject({ value: "invoicefdp.exe", flags: ["bidi_stripped"] });
  });

  it("strips tabs, which display clean-up keeps but a saved name must not contain", () => {
    expect(cleanFilename("a\tb.pdf")).toEqual({ raw: "a\tb.pdf", value: "ab.pdf", flags: ["controls_stripped"] });
  });

  it("repairs malformed UTF-16 (lone surrogates) so the name encodes and round-trips", () => {
    expect(cleanFilename("a\ud800b.pdf").value).toBe("a�b.pdf");
    expect(cleanFilename("x\udc00.txt").value).toBe("x�.txt");
  });

  it("flags a lone-surrogate repair, which changes the name without changing its length", () => {
    expect(cleanFilename("a\ud800b.pdf").flags).toContain("controls_stripped");
  });

  it("cannot be turned into a separator by a stripped control (a/\\u0000/b)", () => {
    expect(cleanFilename("a/\u0000./b").value).toBe("b");
  });

  it("trims surrounding whitespace and caps the length at 255 code points, keeping the extension", () => {
    expect(cleanFilename("  x.pdf  ").value).toBe("x.pdf");
    const long = cleanFilename(`${"a".repeat(400)}.pdf`);
    expect([...long.value]).toHaveLength(255);
    expect(long.value.endsWith(".pdf")).toBe(true);
    expect(long.flags).toContain("truncated");
  });

  it("cleans what postal-mime returned for a traversal filename", async () => {
    const e = await parsed(hostile(bWord(`../${RLO}x\u0000.sh`)));
    expect(cleanFilename(e.attachments[0]!.filename!).value).toBe("x.sh");
  });
});

describe("cleanDisplayText keeps visible Unicode", () => {
  it("keeps emoji with a variation selector and ZWJ-free text in other scripts", () => {
    expect(cleanDisplayText("Obrigado ❤️ 日本 مرحبا").flags).toEqual([]);
  });
});
