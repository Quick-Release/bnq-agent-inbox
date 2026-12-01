# 02 — Email routing to inboxes

**Status:** decided in [ADR 0001](../adr/0001-catch-all-on-dedicated-subdomain.md); details not researched

## What it must do

A dedicated mail subdomain (working name `agents.bnq.pt`) has one Email
Routing catch-all rule that sends all its mail to the Worker. The Worker looks
up the **envelope recipient** (`message.to`) in the inbox registry and rejects
unknown, paused or deleted addresses with `message.setReject()`. Each inbox is
still a separate address with its own purpose.

Why not one rule per inbox: Email Routing allows 200 rules per domain, which
would cap us at about 200 inboxes
([limits](https://developers.cloudflare.com/email-service/platform/limits/)).

## Open questions

- Final subdomain name.
- Setting up Email Routing on a subdomain: MX/SPF records, and confirming the
  `bnq.pt` apex mail setup is untouched.
- Fast registry lookup on every message: D1 read, or a KV / cache in front?
- What does the sender see on `setReject()`, and is reject-spam to random
  addresses a cost or abuse risk?
- Subaddressing (`invoices+acme@agents.bnq.pt`): normalise to the base inbox?
- Is the same message ever delivered twice (retries)? Dedupe at ingestion (03).

## Start from

- Email Routing subdomains: https://developers.cloudflare.com/email-routing/setup/subdomains/
- Email Routing addresses and catch-all: https://developers.cloudflare.com/email-routing/setup/email-routing-addresses/
- Email Workers runtime API: https://developers.cloudflare.com/email-routing/email-workers/runtime-api/
- Limits: https://developers.cloudflare.com/email-service/platform/limits/
