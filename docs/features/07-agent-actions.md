# 07 — Agent actions and decisions

**Status:** not researched

## What it must do

Agents read mail and **decide** what to do. The service records those
decisions:

- set message state: new → claimed → processed / ignored / needs-human
- add and remove labels
- record a decision (what the agent decided, why, which agent, when)
- archive or delete a message

## Open questions

- Several agents on one inbox: how does an agent **claim** a message so two
  agents don't handle it (lease with expiry)?
- Is the decision log free text, structured JSON, or both?
- Does "needs-human" route anywhere, given there is no human UI here? Does
  Banquinha show it?
- Are state changes idempotent and safe to retry?

## Start from

- D1 transactions and batch: https://developers.cloudflare.com/d1/worker-api/d1-database/
- Durable Objects (if leases need strong coordination): https://developers.cloudflare.com/durable-objects/
