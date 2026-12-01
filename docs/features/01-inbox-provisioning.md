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

Creating an inbox is a registry write only: the subdomain's catch-all already
routes its mail to the Worker (ADR 0001), so no Cloudflare API call is needed.

## Open questions

- Which address names are reserved (`postmaster`, `abuse`, `admin`, ...)?
- Does an inbox have one address, or can it have aliases?
- Rename an address, or only create a new one and delete the old?
- Banquinha calls an RPC entrypoint over a service binding (ADR 0004). How
  are the method types shared with Banquinha?

## Start from

- Cloudflare API, Email Routing rules: https://developers.cloudflare.com/api/resources/email_routing/subresources/rules/
- Banquinha repo (`Quick-Release/banquinha`): how it calls other services today
- Hono: https://hono.dev/docs/
