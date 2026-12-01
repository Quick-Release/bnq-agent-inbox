# 0007 — Sender policy and untrusted content (prompt-injection defence)

**Status:** accepted (2026-12-01); details researched in 11 before the API
design.

## Context

Anyone can email an inbox, and agents act on what they read, so inbound mail is
a prompt-injection channel. Labelling content as untrusted is not a boundary on
its own. Cloudflare accepts mail that passes SPF *or* DKIM, which proves
nothing about the visible From domain; DMARC alignment does
([postmaster](https://developers.cloudflare.com/email-service/reference/postmaster/)).

## Decision

- **Allowlist on by default.** A new inbox delivers to agents only mail from
  allowlisted senders whose header From domain passes **DMARC**. Banquinha can
  widen an inbox's policy per purpose (for example an invoices inbox open to
  unknown suppliers).
- Mail that fails the policy is **quarantined**: stored, but not returned to
  agents by default. Quarantine is not rejection, so legitimate senders are not
  bounced while a policy is tuned.
- **Scopes** separate read from act (ADR 0006).
- API and MCP responses **mark every attacker-controlled field as untrusted
  data**: body, subject, sender display name, attachment filenames, `+tag`.
  This is defence in depth, not the boundary.
- Prefer the `text/plain` part. Text derived from HTML is flagged as derived
  (hidden HTML text can carry instructions).
- **Thread membership confers no trust:** forged `References` headers can join
  any thread.
- The inbox **purpose** written in Banquinha is returned as data, never as
  instructions, since a Banquinha customer can write it.
- `bnq.pt` moves to DMARC `p=reject` after a `p=none` reporting period
  (ADR 0001).
- Outbound mail (09), when built, is gated by recipient allowlists and
  approval, since it would give an injected agent an exfiltration channel.

## Consequences

- Some legitimate mail is quarantined until an inbox's policy is set.
- Banquinha needs a way to view and edit sender policy per inbox.
