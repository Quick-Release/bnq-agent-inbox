# 01 — Inbox provisioning API

**Status:** not researched

## What it must do

Banquinha (the only caller) creates, updates, disables and deletes inboxes.
Each inbox has:

- an address on `bnq.pt` (for example `invoices@bnq.pt`)
- a **purpose** (free text, plus maybe a type), so agents know what the mail
  is for
- an owner (the Banquinha client or project it belongs to)
- the agent credentials that can read it (see 05)
- a state: active, paused (reject new mail), or deleted

Creating an inbox must also create its Email Routing rule (see 02), and
deleting it must remove that rule. The two steps can fail separately, so the
API must handle partial failure.

## Open questions

- Is creation synchronous, or do we need a pending state while the routing rule
  is created?
- How do we reconcile D1 with the actual Email Routing rules if they drift?
- Which address names are reserved (`postmaster`, `abuse`, `admin`, ...)?
- Does an inbox have one address, or can it have aliases?
- Rename an address, or only create a new one and delete the old?
- What contract (OpenAPI? shared TypeScript types?) does Banquinha consume?

## Start from

- Cloudflare API, Email Routing rules: https://developers.cloudflare.com/api/resources/email_routing/subresources/rules/
- Banquinha repo (`Quick-Release/banquinha`): how it calls other services today
- Hono: https://hono.dev/docs/
