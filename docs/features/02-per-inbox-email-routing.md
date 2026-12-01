# 02 — Email routing to inboxes

**Status:** proposed in [ADR 0001](../adr/0001-catch-all-on-bnq-pt-apex.md);
first in the research order (mail-domain spike).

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

## Open questions (for the spike)

- What exactly does a sender see on `setReject()`, and how do senders retry?
- Are raw bytes identical across redeliveries (beyond transit headers)?
- Which authentication headers arrive, and in what order?
- Staging: literal rules on a staging subdomain. Does enabling a subdomain add
  records on the apex?
- DMARC rollout (ADR 0001): `p=none` with `rua` reports first; which
  `*.bnq.pt` client sites send mail, and what `sp=` keeps them working?
- Does reject-spam to random addresses cost anything or need rate limiting?

## Start from

- Subdomains: https://developers.cloudflare.com/email-service/configuration/subdomains/
- Routing rules and catch-all: https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/
- Email handler (reject, redelivery): https://developers.cloudflare.com/email-service/api/route-emails/email-handler/
- Limits: https://developers.cloudflare.com/email-service/platform/limits/
