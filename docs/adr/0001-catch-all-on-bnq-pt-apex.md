# 0001 — One catch-all on the `bnq.pt` apex; the Worker routes to inboxes

**Status:** accepted (2026-12-01) — confirmed by
[spike 0001](../spikes/0001-mail-domain.md) on `quickcloud.dev`; re-check on
`bnq.pt` before go-live. Revised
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

**Role of `bnq.pt`:** a helper domain for the main product, `banquinha.pt`.
Human mail lives on `banquinha.pt`; **`bnq.pt` will never have normal
mailboxes**. The `bnq.pt` zone also hosts client sites and admin panels on
subdomains (for example `client-a-cms.bnq.pt`, `client-b-cms.bnq.pt`, `admin.bnq.pt`).

## Decision

- Inbox addresses are **`<name>@bnq.pt`**.
- The `bnq.pt` zone has Email Routing enabled with **one catch-all rule** that
  sends all mail to the Worker. Named (literal) rules take precedence over the
  catch-all, so a few reserved addresses can still go elsewhere.
- The Worker looks up the **envelope recipient** (`message.to`), never the
  `To:` header, in the inbox registry, after lower-casing the local part and
  stripping any `+tag`. The spike showed `message.to` keeps both the `+tag` and
  the local part's case (the domain arrives lower-cased). Unknown, paused and deleted
  addresses all get the **same generic** `setReject()` reason, which hides
  *which* of those states applies. It does not hide that an address exists:
  a known address is accepted, an unknown one rejected, and hiding that would
  mean silently dropping mail (amended 2026-12-02, spike 0004). Address names
  are therefore not secrets. Senders see a permanent
  `555 5.7.1 <reason>. <id>`, where `<id>` is Cloudflare's delivery id.
- **Reserved addresses** can never be provisioned as inboxes:
  - `postmaster@` and `abuse@`, which mail standards expect to reach a human,
    get literal rules forwarding to a staff mailbox on `banquinha.pt`;
  - role and brand names that would let a customer impersonate Banquinha
    (`admin`, `support`, `billing`, `security`, `noreply`, `privacidade`,
    `banquinha`, and similar);
  - names of `bnq.pt` client-site subdomains.
  The full list is designed in 01.
  (Amended in the Provisioning and identity grilling, 2026-12-03.) The list
  lives in code and adds `administrator`, `webmaster` and `hostmaster`:
  certificate authorities accept mail to those (and to `admin` and
  `postmaster`) as proof of domain control (CA/B Forum Baseline Requirements
  §3.2.2.4.4), so with a catch-all such an inbox could obtain a certificate
  for `bnq.pt`. Names are compared on a skeleton (dots and hyphens removed,
  `0`→`o`, `1` and `i`→`l`, `rn`→`m`, `vv`→`w`; `i` was added when building
  it, so that `adm1n` meets `admin`), against reserved names only.
  Names of **hosts** on `bnq.pt` are caught by a lookup of the zone's DNS
  records when an inbox is created, since client sites exist only as DNS
  records today; a failed lookup fails the create (closed: an address can
  never be taken back). `isAddressAvailable` runs the same checks for
  Banquinha.
  (Amended after #49, 2026-12-08.) The first check asked DNS-over-HTTPS for
  A, AAAA and CNAME answers at `<name>.bnq.pt`. On a zone with a wildcard
  record every name answers, so every create was refused (found on
  `quickcloud.dev`, which has a proxied `*.quickcloud.dev`). Public DNS cannot
  tell a proxied explicit record from a proxied wildcard: both answer with
  Cloudflare anycast addresses. So the check now asks the **Cloudflare DNS
  records API** of the mail zone (`GET /zones/{zone_id}/dns_records`): a name
  is a host when the zone has a record of **any type** at `<name>.bnq.pt`
  (`name.exact`) or at any name below it (`name.endswith=.<name>.bnq.pt`).
  Wildcard records are stored under the name `*.bnq.pt`, so they never
  match, and a name that resolves only through a wildcard is not a host
  (GLOSSARY.md). Each question asks for one record, so an empty answer does
  not depend on paging. An API error, non-2xx answer (rate limiting
  included) or timeout fails closed, as before. The Worker reads the zone id
  from `MAIL_ZONE_ID`, a plain variable, and a DNS-read token from Secrets
  Store (ADR 0008, the named exception for this token).

  A table that Banquinha feeds through an RPC waits until
  Banquinha creates sites in code. Local parts are 3 to 40 characters of
  `a-z`, `0-9`, `.` and `-`, with no leading, trailing or double dot; one
  address per inbox, no rename, no aliases (changing the address means a new
  inbox).
- **DMARC, rolled out in steps.** A policy on the apex also applies to every
  subdomain unless `sp=` says otherwise, and the client sites on `*.bnq.pt`
  (WordPress defaults to `wordpress@<site-domain>`) may send mail today:
  1. publish `p=none` with aggregate reports (`rua`) and watch who sends as
     `bnq.pt` and `*.bnq.pt` for a few weeks;
  2. then `p=quarantine` for a similar period, as RFC 9989 §7.4 recommends
     (RFC 9989 replaced RFC 7489 in May 2026);
  3. then set the apex to `p=reject` with an explicit subdomain policy (`sp=`)
     that does not break legitimate subdomain senders. Consider strict
     alignment (`adkim=s; aspf=s`) so client subdomains cannot pass for
     `@bnq.pt` (research note, threat model §2).
- **Least-privilege deploy token.** The zone also holds client-site DNS, so the
  token Alchemy deploys with gets only Email Routing and Workers permissions,
  never zone-wide DNS edit, and the `Email.Routing` resource is protected
  against teardown (destroying it disables routing for the whole zone).
- **Staging** uses literal rules on a staging subdomain (one rule per test
  inbox), since the zone has only one catch-all.

## Consequences

- No inbox limit from routing rules, and creating an inbox is a registry write
  only: no Cloudflare API call, no rule drift.
- All `bnq.pt` mail belongs to Email Routing and this Worker. That is
  intended: `bnq.pt` never has human mailboxes (those are on `banquinha.pt`).
- Customers share the domain's reputation. Harmless while we only receive;
  when outbound mail is built (09, #1), send from a dedicated subdomain so one
  agent's sending cannot hurt the rest.
- Customer-owned domains for inboxes would be a separate design.
- The Worker is the only gate, so the reject path must be correct and fast,
  and rejects must be counted (spam to random addresses will hit it).
- Alchemy's `Email.Routing` resource disables Email Routing for the whole zone
  when destroyed; guard it against accidental teardown (ADR 0003).
