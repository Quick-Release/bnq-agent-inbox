#!/usr/bin/env node --expose-gc
// Peak memory of one postal-mime parse, in a fresh Node process (same V8 as workerd).
//   node --expose-gc spikes/ingestion/measure-parse.mjs <file.eml> [arraybuffer|uint8array|stream]
// Prints JSON: raw size, RSS before the parse, peak RSS (maxRSS) and their difference, in MiB.
import { readFileSync } from "node:fs";
import PostalMime from "postal-mime";

const [file, input = "arraybuffer"] = process.argv.slice(2);
const MiB = 1024 * 1024;
const buf = readFileSync(file);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const arg =
  input === "arraybuffer" ? ab : input === "uint8array" ? new Uint8Array(ab) : new Blob([ab]).stream();
globalThis.gc();
const before = process.memoryUsage();
const rssBefore = before.rss;
const maxBefore = process.resourceUsage().maxRSS * 1024;
const t = performance.now();
const email = await PostalMime.parse(arg, { maxNestingDepth: 50, maxHeadersSize: 512 * 1024, maxPartCount: 500, maxRfc822NestingDepth: 3 });
const ms = performance.now() - t;
globalThis.gc();
const after = process.memoryUsage();
const peak = process.resourceUsage().maxRSS * 1024;
console.log(
  JSON.stringify({
    file: file.split("/").pop(),
    input,
    rawMiB: +(buf.length / MiB).toFixed(1),
    attachments: email.attachments.length,
    attMiB: +(email.attachments.reduce((n, a) => n + a.content.byteLength, 0) / MiB).toFixed(1),
    textMiB: +(((email.text ?? "").length + (email.html ?? "").length) / MiB).toFixed(1),
    rssBeforeMiB: +(rssBefore / MiB).toFixed(1),
    peakRssMiB: +(Math.max(peak, maxBefore) / MiB).toFixed(1),
    peakOverBaselineMiB: +((peak - rssBefore) / MiB).toFixed(1),
    liveAfterGcMiB: +((after.heapUsed + after.arrayBuffers - before.heapUsed - before.arrayBuffers) / MiB).toFixed(1),
    ms: Math.round(ms),
  }),
);
