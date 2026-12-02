#!/usr/bin/env node
// Spike 0004 question 11: one message with a base64 attachment, total raw size about N MiB.
//   node gen-size.mjs <MiB> <out.eml> <to>
import { writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
const [mib, out, to] = process.argv.slice(2);
const raw = randomBytes(Math.floor((Number(mib) * 1024 * 1024 * 3) / 4) - 4096).toString("base64").replace(/.{76}/g, "$&\r\n");
const b = "b" + crypto.randomUUID();
writeFileSync(out, [
  "From: Spike <test@send.quickcloud.dev>", `To: ${to}`, `Subject: spike4 size ${mib}m`, `Date: ${new Date().toUTCString()}`,
  `Message-ID: <${crypto.randomUUID()}@send.quickcloud.dev>`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${b}"`, "",
  `--${b}`, "Content-Type: text/plain; charset=utf-8", "", "size probe", `--${b}`,
  "Content-Type: application/octet-stream", 'Content-Disposition: attachment; filename="blob.bin"', "Content-Transfer-Encoding: base64", "",
  raw, `--${b}--`, ""].join("\r\n"));
