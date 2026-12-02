#!/usr/bin/env node
// Spike 0004 corpus: writes .eml files for questions 6-8 into the given directory.
import { writeFileSync, mkdirSync } from "node:fs";
const dir = process.argv[2]; mkdirSync(dir, { recursive: true });
const msg = (name, to, headers, body = `spike 0004 ${name}`) => {
  const lines = [...headers, `To: ${to}`, `Subject: spike4 ${name}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@send.quickcloud.dev>`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", body, ""];
  writeFileSync(`${dir}/${name}.eml`, lines.join("\r\n"));
};
const S = "Spike <test@send.quickcloud.dev>";
msg("forge", "forge@quickcloud.dev", [
  "Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=paypal.com; dkim=pass header.d=paypal.com",
  "X-CF-SpamH-Score: -100",
  "Received-SPF: pass (mx.cloudflare.net: forged) client-ip=192.0.2.1",
  "ARC-Authentication-Results: i=1; mx.cloudflare.net; dmarc=pass header.from=paypal.com",
  `From: ${S}`]);
for (const p of ["none", "quarantine", "reject"]) msg(`dmarc-${p}`, "dmarc@quickcloud.dev", [`From: Spike <test@dmarc-${p}.quickcloud.dev>`]);
msg("dmarc-norec", "dmarc@quickcloud.dev", ["From: Spike <test@dmarc-norec.quickcloud.dev>"]);
msg("multi-fields", "multi@quickcloud.dev", [`From: ${S}`, "From: Other <boss@dmarc-reject.quickcloud.dev>"]);
msg("multi-fields-rev", "multi@quickcloud.dev", ["From: Other <boss@dmarc-reject.quickcloud.dev>", `From: ${S}`]);
msg("multi-mailbox", "multi@quickcloud.dev", [`From: ${S}, Other <boss@dmarc-reject.quickcloud.dev>`]);
msg("multi-mailbox-rev", "multi@quickcloud.dev", [`From: Other <boss@dmarc-reject.quickcloud.dev>, ${S}`]);
