# 02 — Per-inbox email routing

**Status:** not researched

## What it must do

Route mail for each inbox address on `bnq.pt` to the Worker, **without a
catch-all**. Each inbox gets its own Email Routing rule (custom address →
"Send to a Worker"). Addresses with no rule are not delivered.

## Open questions

- How many routing rules can a zone have? Is that limit high enough, and can
  it be raised?
- Can rules be created and deleted through the API with a scoped token? Which
  permissions does the token need?
- How fast does a new rule take effect?
- What does a sender see when mailing an address with no rule (bounce? silent
  drop?) once the catch-all is disabled?
- Subaddressing (`invoices+acme@bnq.pt`): supported? Does it match the base
  rule?
- Does `bnq.pt` already have MX records or other mail on it (client-c,
  bnq-start)? Must Email Routing own the apex, or should inboxes live on a
  subdomain such as `in.bnq.pt`?
- If the rule limit is too low: fall back to a subdomain per purpose, or a
  catch-all on a dedicated subdomain that the Worker filters? (Only as a
  documented fallback; the decision is no catch-all.)

## Start from

- Email Routing addresses and rules: https://developers.cloudflare.com/email-routing/setup/email-routing-addresses/
- Email Routing limits: https://developers.cloudflare.com/email-routing/limits/
- Email Routing subdomains: https://developers.cloudflare.com/email-routing/setup/subdomains/
- Rules API: https://developers.cloudflare.com/api/resources/email_routing/subresources/rules/
