# 07 — Agent actions and decisions

**Status:** not researched. **Claims and leases are deferred**
([#3](https://github.com/Quick-Release/bnq-agent-inbox/issues/3)).

## What it must do (v1)

Agents with the **act** scope record what they decided:

- set message state: new → processed / ignored / needs-human
- add and remove labels
- record a decision (what, why, which principal, when), stored once in the
  inbox's DO (ADR 0002)
- archive or soft-delete a message (no hard delete by agents)

Every action takes an **idempotency key**, since agents retry tool calls.

## Deferred: claims and leases

When an inbox gets more than one acting agent: claim a message with a lease
(expiry via DO alarm) and a **fencing token**, so an agent whose lease expired
cannot still write.

## Open questions

- Decision log shape: free text, structured JSON, or both?
- `needs-human` leads nowhere while there is no human access: does Banquinha
  surface it, or does it wait for the operator path (15)?

## Start from

- Durable Objects SQLite and alarms: https://developers.cloudflare.com/durable-objects/api/alarms/
