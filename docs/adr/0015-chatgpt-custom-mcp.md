# 0015 — Start client onboarding with Add custom MCP server

**Accepted 2026-12-16.** Extends [ADR 0014](0014-private-dot-oauth.md).

## Decision

Use [guided setup on ChatGPT web](../clients/chatgpt.md) as the first
onboarding path for eligible clients. An authorized creator registers the
hosted OAuth resource. The owner installs it, verifies the inbox and asks
Dot to save a recurring task. Keep the instructions and sample prompt in Git.
This path needs no file upload, marketplace import or public listing.

For personal accounts, check the actual creation menu. For managed accounts,
follow workspace policy and involve the admin. A workspace listing controls
discovery. The inbox service controls access. A personal subscription cannot
publish an organization catalog.

## Consequences

The [operator](../runbooks/private-dot.md) can test this today with the
single pilot owner. The current pairing code and one session slot make
shared installation unsafe. Keep workspace-wide sharing disabled. Before
adding another owner, implement account sign-in, explicit consent to an
organization and inbox, and independently revocable sessions. Test that
one customer's approval, reads, renewal and revocation cannot affect another.
Review what mail may reach OpenAI and prove unattended checks and private
notification delivery before offering monitoring.

Revisit managed GitHub sync for reusable skills and a reviewed public listing
for broader discovery after the [distribution review](../research/dot-distribution.md)
gates are met. Neither is required to trial the hosted connection.
