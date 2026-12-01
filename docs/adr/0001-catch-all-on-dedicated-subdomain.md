# 0001 — One catch-all on a dedicated subdomain; the Worker routes to inboxes

**Status:** accepted (2026-12-01)

## Context

Each inbox is its own address with its own purpose. The first plan was one
Cloudflare Email Routing rule per inbox, with no catch-all. Email Routing allows
at most **200 routing rules per domain** and **30 domains per zone**
([limits](https://developers.cloudflare.com/email-service/platform/limits/)),
so per-inbox rules would cap `bnq.pt` at about 200 inboxes, and every
provisioning call would depend on the Cloudflare Rules API. See
`docs/research/cloudflare-agentic-inbox.md`.

## Decision

- Inboxes live on a **dedicated mail subdomain** (working name
  `agents.bnq.pt`), not on the `bnq.pt` apex.
- That subdomain has **one catch-all rule** that sends all its mail to the
  Worker.
- The Worker looks up the **envelope recipient** (`message.to`), never the
  `To:` header, in the inbox registry. Unknown, paused or deleted addresses are
  rejected with `message.setReject()`.
- Each inbox is still a distinct address with its own purpose, credentials and
  data. The catch-all is a transport detail, not a shared inbox.

## Consequences

- No inbox limit from routing rules, and creating an inbox is a database write
  only: no Cloudflare API call, no rule drift to reconcile.
- The Worker is the only gate, so the reject path must be correct and fast, and
  every reject must be logged (spam to random addresses will hit it).
- The `bnq.pt` apex keeps its own mail setup untouched.
- The exact subdomain name is still open.
