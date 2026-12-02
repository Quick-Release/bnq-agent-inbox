#!/usr/bin/env node
// Generates the spike 0003 corpus into spikes/ingestion/corpus/ (gitignored).
//   node spikes/ingestion/gen-corpus.mjs [--to addr] [--from addr]
// Shapes (all under 25 MiB raw, base64 growth included):
//   att-18m       one ~17.5 MiB attachment (~24 MiB base64)
//   many-small    400 attachments of ~45 KiB
//   html-24m      one large text/html part
//   qp-24m        quoted-printable text with many escapes
//   rfc822-deep   attachment inside three nested message/rfc822 levels
//   tiny, 1m, 10m plain text of those sizes; 8bit (raw UTF-8 body); lf-only (LF line endings)
import { mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { to: { type: "string", default: "probe@quickcloud.dev" }, from: { type: "string", default: "test@send.quickcloud.dev" } },
});
const dir = new URL("./corpus/", import.meta.url);
mkdirSync(dir, { recursive: true });
const MiB = 1024 * 1024;

const head = (name, extra = []) => [
  `From: Spike Corpus <${values.from}>`,
  `To: ${values.to}`,
  `Subject: spike0003 ${name}`,
  `Date: ${new Date().toUTCString()}`,
  `Message-ID: <${crypto.randomUUID()}@send.quickcloud.dev>`,
  "MIME-Version: 1.0",
  ...extra,
];
const b64 = (buf) => buf.toString("base64").replace(/.{76}/g, "$&\r\n");
const attachment = (name, bytes) =>
  [`Content-Type: application/octet-stream; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", b64(randomBytes(bytes))].join("\r\n");
const multipart = (name, parts, extra = []) =>
  [...head(name, [...extra, 'Content-Type: multipart/mixed; boundary="spikeb"']), "", ...parts.flatMap((p) => ["--spikeb", p]), "--spikeb--", ""].join("\r\n");
const text = (n) => {
  const line = "The quick brown fox jumps over the lazy dog 0123456789 abcdefghij.";
  return Array.from({ length: Math.ceil(n / (line.length + 2)) }, () => line).join("\r\n");
};

const shapes = {
  "att-18m": () => multipart("att-18m", ["Content-Type: text/plain\r\n\r\nSee attachment.", attachment("big.bin", 17.5 * MiB)]),
  "many-small": () =>
    multipart("many-small", ["Content-Type: text/plain\r\n\r\nMany attachments.", ...Array.from({ length: 400 }, (_, i) => attachment(`f${i}.bin`, 45 * 1024))]),
  "html-24m": () => {
    const row = "<tr><td>cell</td><td>another cell with text</td><td>0123456789</td></tr>";
    const body = "<html><body><table>" + Array.from({ length: Math.floor((24 * MiB) / (row.length + 2)) }, () => row).join("\r\n") + "</table></body></html>";
    return [...head("html-24m", ["Content-Type: text/html; charset=utf-8"]), "", body, ""].join("\r\n");
  },
  "qp-24m": () => {
    const line = "Ol=C3=A1, at=C3=A9 j=C3=A1 =E2=82=AC =E2=82=AC =E2=82=AC caf=C3=A9 na=C3=AFve r=C3=A9sum=C3=A9 =3D=";
    const body = Array.from({ length: Math.floor((24 * MiB) / (line.length + 2)) }, () => line).join("\r\n");
    return [...head("qp-24m", ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable"]), "", body, ""].join("\r\n");
  },
  "rfc822-deep": () => {
    let inner = [
      "Subject: innermost",
      'Content-Type: multipart/mixed; boundary="inner"',
      "",
      "--inner",
      "Content-Type: text/plain\r\n\r\ninnermost text",
      "--inner",
      attachment("deep.bin", 17 * MiB),
      "--inner--",
      "",
    ].join("\r\n");
    for (let i = 0; i < 2; i++) inner = `Subject: level ${i}\r\nContent-Type: message/rfc822\r\n\r\n${inner}`;
    return [...head("rfc822-deep", ["Content-Type: message/rfc822"]), "", inner].join("\r\n");
  },
  tiny: () => [...head("tiny", ["Content-Type: text/plain; charset=utf-8"]), "", "tiny", ""].join("\r\n"),
  "1m": () => [...head("1m", ["Content-Type: text/plain; charset=utf-8"]), "", text(MiB), ""].join("\r\n"),
  "10m": () => [...head("10m", ["Content-Type: text/plain; charset=utf-8"]), "", text(10 * MiB), ""].join("\r\n"),
  "8bit": () =>
    [...head("8bit", ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: 8bit"]), "", "Olá, até já. Ação, coração, €.", ""].join("\r\n"),
  "lf-only": () => [...head("lf-only", ["Content-Type: text/plain; charset=utf-8"]), "", "line one", "line two", ""].join("\n"),
};

for (const [name, make] of Object.entries(shapes)) {
  const raw = Buffer.from(make(), "utf8");
  writeFileSync(new URL(`${name}.eml`, dir), raw);
  console.log(`${name.padEnd(12)} ${(raw.length / MiB).toFixed(2)} MiB`);
}
