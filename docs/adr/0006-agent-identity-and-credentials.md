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
- **No agent scope can change sender policy, allowlists, quarantine release
  rules or the inbox purpose** (amended 2026-12-02, threat model). Those are
  written only through the provisioning RPC (ADR 0004). Otherwise one injected
  email could make an agent allowlist its sender.
- Scopes per action (details in step 5 and the API specs):

  | Action | Scope |
  | --- | --- |
  | List, search, read messages and attachments; read the cursor | read |
  | Change message state, labels; write decisions | act |
  | Read quarantined mail or its metadata | never an agent scope |
  | Release quarantined mail | never an agent scope |
  | Sender policy, allowlists, purpose | never an agent scope |
  | Send mail (09, deferred) | its own scope |

Quarantine decided in the Ingestion grilling (2026-12-02): agents never see
quarantined mail or its metadata, and never release it. Banquinha sees
metadata through a provisioning RPC, and releases by changing the allowlist
(ADR 0007). Letting an agent read quarantine would reopen the injection channel
the quarantine closes; letting it release would let an injected agent release
mail to itself.

## Consequences

- Revoking a principal revokes all its access at once.
- Rate limits apply per credential.
- Inbox and message lookups answer the same `404` for "does not exist" and "no
  grant", so a tenant cannot probe another tenant's IDs.
