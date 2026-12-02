# 02 — Email routing to inboxes

**Status:** done — [ADR 0001](../adr/0001-catch-all-on-bnq-pt-apex.md)
accepted after [spike 0001](../spikes/0001-mail-domain.md). Left: DMARC
rollout and a re-check on `bnq.pt` before go-live.

## What it must do

The `bnq.pt` apex has one Email Routing catch-all rule that sends all mail to
the Worker. The Worker normalises the **envelope recipient** (`message.to`):
lower-case, strip `+tag`. It looks it up in the registry and rejects unknown,
paused and deleted addresses with one generic `setReject()` reason. Reserved
addresses (`postmaster@`, `abuse@`) have literal rules to a staff mailbox.

Why not a subdomain: catch-all rules exist only on the apex
([subdomains](https://developers.cloudflare.com/email-service/configuration/subdomains/)).
Why not one rule per inbox: 200 rules per domain
([limits](https://developers.cloudflare.com/email-service/platform/limits/)).

## Open questions

Answered by spike 0001: what senders see on `setReject()` (`555 5.7.1`),
retries (~8 then ~18 min), raw bytes across redeliveries (only transit headers
differ), authentication headers. Staging used a separate zone
(`quickcloud.dev`) instead of a subdomain.

- DMARC rollout (ADR 0001): `p=none` with `rua` reports first; which
  `*.bnq.pt` client sites send mail, and what `sp=` keeps them working?
- Does reject-spam to random addresses cost anything or need rate limiting?

## Start from

- Subdomains: https://developers.cloudflare.com/email-service/configuration/subdomains/
- Routing rules and catch-all: https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/
- Email handler (reject, redelivery): https://developers.cloudflare.com/email-service/api/route-emails/email-handler/
- Limits: https://developers.cloudflare.com/email-service/platform/limits/
