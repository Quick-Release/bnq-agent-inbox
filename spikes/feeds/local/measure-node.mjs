#!/usr/bin/env node --expose-gc
// Spike 0009: peak memory and time of one feedsmith parse in a fresh Node
// process (same V8 family as workerd; workerd exposes no heap numbers).
//   node --expose-gc spikes/feeds/local/measure-node.mjs <fixture> [feedsmith|fxp]
import { readFileSync } from "node:fs";
import { XMLParser } from "fast-xml-parser";
import { parseFeed } from "feedsmith";

const [file, lib = "feedsmith"] = process.argv.slice(2);
const MiB = 1024 * 1024;
const text = readFileSync(file, "utf8");
globalThis.gc();
const before = process.memoryUsage();
const t = performance.now();
let ok = true;
let err;
let kept;
try {
  kept = lib === "fxp" ? new XMLParser({ processEntities: false, htmlEntities: false, ignoreAttributes: false }).parse(text) : parseFeed(text);
} catch (e) {
  ok = false;
  err = String(e?.message).slice(0, 100);
}
const ms = performance.now() - t;
const peak = process.resourceUsage().maxRSS * 1024;
globalThis.gc();
const after = process.memoryUsage();
console.log(
  JSON.stringify({
    file: file.split("/").pop(),
    lib,
    ok,
    err,
    inputMiB: +(Buffer.byteLength(text) / MiB).toFixed(2),
    rssBeforeMiB: +(before.rss / MiB).toFixed(1),
    peakOverBaselineMiB: +((peak - before.rss) / MiB).toFixed(1),
    resultHeapMiB: +((after.heapUsed - before.heapUsed) / MiB).toFixed(1),
    ms: Math.round(ms),
    keptType: typeof kept,
  }),
);
