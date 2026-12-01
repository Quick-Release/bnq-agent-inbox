# 11 — Mail security and prompt-injection safety

**Status:** policy decided in
[ADR 0007](../adr/0007-sender-policy-and-untrusted-content.md); threat model is
step 4 of the research order, **before API design**.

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

## Open questions

- Threat model: attacker capabilities, assets, and which agent actions need
  which scope.
- Spam scoring: does Email Routing provide any signal to the Worker?
- Current guidance on presenting untrusted content to LLM agents (primary
  sources).
- Quarantine review: who releases quarantined mail, given no human access
  (Banquinha? operator path 15?).

## Start from

- Postmaster (auth checks): https://developers.cloudflare.com/email-service/reference/postmaster/
- Email handler: https://developers.cloudflare.com/email-service/api/route-emails/email-handler/
- Spam filtering example: https://developers.cloudflare.com/email-service/examples/email-routing/spam-filtering/
- OWASP Top 10 for LLM applications: https://genai.owasp.org/llm-top-10/
