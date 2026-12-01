# 0001 — One catch-all on the `bnq.pt` apex; the Worker routes to inboxes

**Status:** proposed — pending the mail-domain spike (research step 1). Revised
2026-12-01 after review: the first version put the catch-all on
`agent-inbox.bnq.pt`, which Cloudflare does not support.

## Context

Each inbox is its own address with its own purpose. Email Routing allows at
most **200 routing rules per domain** and **30 domains per zone**
([limits](https://developers.cloudflare.com/email-service/platform/limits/)),
so one rule per inbox caps a domain at about 200 inboxes and makes every
provisioning call depend on the Rules API.

**Catch-all rules exist only on a zone's apex domain.** On subdomains only
literal address rules are possible: "Catch-all rules are only available for the
apex domain" ([subdomains](https://developers.cloudflare.com/email-service/configuration/subdomains/)).
Making a subdomain its own zone needs the Enterprise plan
([subdomain setup](https://developers.cloudflare.com/dns/zone-setups/subdomain-setup/)).

Options considered: a separately registered domain as its own zone; the
`bnq.pt` apex; literal rules on `agent-inbox.bnq.pt`. As of 2026-12-01 `bnq.pt`
has no MX, SPF or DMARC records (`dig`), and Banquinha sends its mail from
`banquinha.pt`, so no existing mail depends on the apex.

## Decision

- Inbox addresses are **`<name>@bnq.pt`**.
- The `bnq.pt` zone has Email Routing enabled with **one catch-all rule** that
  sends all mail to the Worker. Named (literal) rules take precedence over the
  catch-all, so a few reserved addresses can still go elsewhere.
- The Worker looks up the **envelope recipient** (`message.to`), never the
  `To:` header, in the inbox registry, after normalising case and stripping any
  `+tag` (the tag is preserved in `message.to`). Unknown, paused and deleted
  addresses all get the **same generic** `setReject()` reason, so senders
  cannot probe which addresses exist (ADR 0005).
- **Reserved addresses** (at least `postmaster@` and `abuse@`, which mail
  standards expect to reach a human) get literal rules forwarding to a staff
  mailbox, and can never be provisioned as inboxes.
- Publish **DMARC `p=reject`** (with SPF/DKIM for anything that will send) on
  `bnq.pt`, so mail forged as `@bnq.pt` is refused upstream.
- **Staging** uses literal rules on a staging subdomain (one rule per test
  inbox), since the zone has only one catch-all.

## Consequences

- No inbox limit from routing rules, and creating an inbox is a registry write
  only: no Cloudflare API call, no rule drift.
- All `bnq.pt` mail belongs to Email Routing and this Worker. Human mailboxes
  on `bnq.pt` would need literal forwarding rules; a separate mail provider on
  the apex is no longer possible without revisiting this ADR.
- The Worker is the only gate, so the reject path must be correct and fast,
  and rejects must be counted (spam to random addresses will hit it).
- Alchemy's `Email.Routing` resource disables Email Routing for the whole zone
  when destroyed; guard it against accidental teardown (ADR 0003).
