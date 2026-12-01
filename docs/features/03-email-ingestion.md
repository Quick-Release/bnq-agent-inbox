# 03 — Email ingestion and parsing

**Status:** not researched

## What it must do

The Worker's `email()` handler receives a message for a routed address, looks
up the inbox, and either rejects it (inbox paused or deleted, too large,
policy) or stores it: the raw MIME in R2, the parsed fields in D1.

Parsed fields: envelope from/to, header From/To/Cc/Reply-To, subject, date,
Message-ID, In-Reply-To/References (for threads), text and HTML body,
attachment list (name, type, size, R2 key), and authentication results
(SPF/DKIM/DMARC; see 11).

## Open questions

- Maximum message size Email Workers accepts, and the Worker CPU/memory limits
  while parsing.
- Is `postal-mime` the right parser? How does it handle broken MIME, charsets,
  and large attachments?
- Should parsing happen inline, or should we store raw MIME first and parse
  from a Queue, so a parser failure never loses mail?
- Is the same message ever delivered twice? Deduplicate on Message-ID plus
  inbox?
- Which headers carry Cloudflare's authentication verdicts?
- Store HTML at all, or only a text rendering for agents?

## Start from

- Email Workers runtime API: https://developers.cloudflare.com/email-routing/email-workers/runtime-api/
- Email Workers overview: https://developers.cloudflare.com/email-routing/email-workers/
- postal-mime: https://github.com/postalsys/postal-mime
- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
