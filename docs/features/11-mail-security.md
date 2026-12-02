# 11 — Mail security and prompt-injection safety

**Status:** research done (step 4, 2026-12-02). Policy and details in
[ADR 0007](../adr/0007-sender-policy-and-untrusted-content.md); threat model in
the [research note](../research/threat-model-mail-security.md); measured in
[spike 0004](../spikes/0004-mail-authentication-and-abuse.md). The parser,
policy rule and clean-up functions are on `main`, not yet wired into ingestion
or the API.

## What it must do

- Allowlist on by default; delivery requires DMARC pass on the header From
  domain; failures are quarantined, not shown to agents by default.
- Record authentication results per message (first `Authentication-Results`
  header from Cloudflare).
- Mark every attacker-controlled field as untrusted: body, subject, display
  name, attachment filenames, `+tag`.
- Prefer `text/plain`; flag HTML-derived text.
- Thread membership confers no trust.
- Inbox purpose is data, not instructions.
- Attachments: type and size limits, never executed or rendered; scanning
  decision (ClamAV in Banquinha's tickets Worker).
- DMARC on `bnq.pt`: `p=none` with reports first, then `p=reject` with an
  explicit subdomain policy (ADR 0001).

## Settled

- Threat model, attacker classes and scopes: research note §1; ADR 0006.
- Spam signal: none documented; `X-CF-SpamH-Score` is a label only.
- Untrusted-content guidance and response shapes: ADR 0007.
- Cloudflare keeps sender-forged authentication headers; only the first field
  counts (spike 0004).

## Settled in the Ingestion grilling (2026-12-02)

See ADR 0007: release only by widening the policy (retroactive allowlist or
`any_authenticated`), only for `not_allowlisted` mail; Banquinha sees
quarantine metadata through `listQuarantine`, agents never see quarantine;
budget full evicts non-releasable mail first, then stubs; 30-day expiry;
strict alignment computed for domains without DMARC (`aligned_no_dmarc`); no
attachment scanning in v1 (scan state kept for later).

## Open questions

- Untested (Email Sending cannot produce it): what reaches the Worker for
  DMARC failures under `p=quarantine`, DNS errors and several `From`
  addresses. Re-check on `bnq.pt` before go-live.

## Start from

- Postmaster (auth checks): https://developers.cloudflare.com/email-service/reference/postmaster/
- Email handler: https://developers.cloudflare.com/email-service/api/route-emails/email-handler/
- Spam filtering example: https://developers.cloudflare.com/email-service/examples/email-routing/spam-filtering/
- OWASP Top 10 for LLM applications: https://genai.owasp.org/llm-top-10/
