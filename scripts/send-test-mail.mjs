#!/usr/bin/env node
// Sends test mail through Cloudflare Email Sending (REST `send_raw`), so the
// mail arrives through MX and the catch-all like outside mail (spike 0002).
//
//   node scripts/send-test-mail.mjs --to a@quickcloud.dev [--subject s] [--body b]
//   node scripts/send-test-mail.mjs --to a@quickcloud.dev --mime-file message.eml
//
// Needs CLOUDFLARE_API_TOKEN (Email Sending Write) and CLOUDFLARE_ACCOUNT_ID,
// injected with `sigillo run`. Prints the API response.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    to: { type: "string", multiple: true },
    from: { type: "string", default: "test@send.quickcloud.dev" },
    subject: { type: "string", default: `skeleton test ${new Date().toISOString()}` },
    body: { type: "string", default: "Walking skeleton test message." },
    "mime-file": { type: "string" },
  },
});
const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
if (!token || !account) throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required");
if (!values.to?.length) throw new Error("--to is required");

const mime = values["mime-file"]
  ? readFileSync(values["mime-file"], "utf8")
  : [
      `From: Skeleton Test <${values.from}>`,
      `To: ${values.to.join(", ")}`,
      `Subject: ${values.subject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@send.quickcloud.dev>`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      values.body,
      "",
    ].join("\r\n");

const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send_raw`, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ from: values.from, recipients: values.to, mime_message: mime }),
});
console.log(res.status, JSON.stringify(await res.json()));
