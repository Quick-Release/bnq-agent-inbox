# 0014 — A private OAuth connection for Dot

**Status** Accepted for the single-project pilot, 2026-12-16. Extends
[ADR 0006](0006-agent-identity-and-credentials.md).

Dot needs ongoing, read-only access to selected deliveries. The existing
agent bearer API has no consent flow. Forwarding mail would copy every
message and bypass the service's grant checks.

## Decision

Serve a separate OAuth resource at `/dot/mcp`. Keep `/mcp` and `/v1` on
the existing bearer gate. Register only inbox discovery, feed position,
new deliveries and message detail. Each call matches the approved
inbox digest against current grants for a dedicated live principal and its
organization. The digest comes from the stage's private inbox ID independently
of OAuth configuration. A change to the digest invalidates the session.
Every resulting scope is read-only. No inbox addresses or IDs in the package.
Any retained delivered message in that inbox can be read by ID. Starting
at the current feed position is a workflow choice, not a time-based permission.

Use one preconfigured confidential ChatGPT client, Basic client authentication,
authorization code with S256 PKCE, a pinned resource and redirect, and issuer
identification. The operator approves in a minimal form with an independent
random pairing code. It displays no mail. This is a shared-secret pilot for
one owner, without user accounts, dynamic registration or a provisioning UI.
Never distribute the pairing code with the plugin. Someone with the code
could replace the active connection. Rotate both secrets if compromised.

One D1 slot holds SHA-256 digests of opaque random credentials and the
configuration binding, plus PKCE challenge and deadlines. Approval replaces
the prior slot immediately. Code lifetime is two minutes. Access lasts up
to 15 minutes. Refresh rotates both tokens atomically, within the original
30-day deadline. Any configuration change invalidates the tokens while the
change remains in force. Rotate secrets when changing the allowlist so old
configuration cannot revive a session. The scheduled control retention job
deletes the single expired row. Grant removal takes effect on the next read.

Dot keeps polling state and editorial decisions outside BNQ. Mail read by
the plugin reaches OpenAI and is subject to that workspace's retention and
access settings. Confirm the approved workspace and content scope before
activation. No automatic sending, publishing, or private directory listing
is needed. See the [pilot runbook](../runbooks/private-dot.md).
