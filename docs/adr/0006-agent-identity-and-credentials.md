# 0006 — Agent identity and credentials

**Status:** accepted (2026-12-01).

## Context

Earlier documents disagreed: the README said one bearer token per inbox,
features 05 and 06 allowed one credential for several inboxes. Claims, the
decision log and the audit log all need a stable agent identity that the agent
cannot simply assert.

## Decision

- An **agent principal** is a first-class entity, owned by a Banquinha client
  and created through the provisioning entrypoint (ADR 0004).
- A principal holds **grants**: (inbox, scope) pairs. Scopes separate at least
  **read** from **act** (state changes, labels, decisions). Sending, when built
  (09), will be its own scope.
- Credentials are **opaque random tokens** (at least 256 bits) with a key-id
  prefix for lookup; only a SHA-256 hash is stored. Every credential **must
  expire**. Rotation issues a new token while the old one stays valid for an
  overlap window.
- The principal behind a request comes from the credential, never from a
  request field. Claims, decisions and audit entries record that principal.

## Consequences

- Revoking a principal revokes all its access at once.
- Rate limits apply per credential.
