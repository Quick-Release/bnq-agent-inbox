# 11 — Mail security and prompt-injection safety

**Status:** not researched

## What it must do

Inbound mail is untrusted input that **agents act on**. That makes it a
prompt-injection channel: anyone can email an inbox and try to instruct the
agent reading it.

- record SPF/DKIM/DMARC results per message, and expose them to agents
- optional per-inbox sender allowlist or blocklist, enforced at ingestion
- spam handling
- clearly mark message content as untrusted data in API and MCP responses
- attachment safety: type and size limits; never execute or render

## Open questions

- Which authentication results does Email Routing give the Worker, and does
  Cloudflare drop failing mail before it reaches the Worker?
- Spam scoring: does Email Routing provide any? Otherwise what?
- Best current guidance on presenting untrusted content to LLM agents.
- Reject at SMTP time (`setReject`) vs accept and quarantine.

## Start from

- Email Routing security and postmaster docs: https://developers.cloudflare.com/email-routing/postmaster/
- Email Workers runtime API (`setReject`, headers): https://developers.cloudflare.com/email-routing/email-workers/runtime-api/
- OWASP Top 10 for LLM applications (prompt injection): https://genai.owasp.org/llm-top-10/
