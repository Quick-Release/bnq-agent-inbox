# 09 — Outbound mail: reply and forward

**Status:** **deferred (2026-12-01)**, reminder
[#1](https://github.com/Quick-Release/bnq-agent-inbox/issues/1). Not being built
now; kept here so it gets researched and implemented later. When built it needs
recipient allowlists, approval and its own send scope (ADR 0006, ADR 0007). Some findings already exist in
`docs/research/cloudflare-agentic-inbox.md` and
`docs/research/cloudflare-skills-vs-agentic-inbox.md` (Email Sending via the
`send_email` binding; sending to any recipient needs Workers Paid, which we
have).

**Built for people only (2026-12-25):** a person's answer from an attended inbox
([ADR 0019](../adr/0019-attended-inboxes.md)). Agents still can't send; that
part stays deferred.

## What it must do (when built)

Let an agent reply to a message or forward it, from the inbox address.

## Open questions

- Email Workers `message.reply()` / `message.forward()` only work inside the
  `email()` handler. Can an agent reply later, outside it?
- Cloudflare's `send_email` binding: only to verified destination addresses?
  Is there a Cloudflare email sending service for arbitrary recipients?
- Otherwise, a third-party sender (SES, Postmark, Resend): SPF/DKIM setup on
  `bnq.pt`.
- Safety: an agent that can send email from `bnq.pt` is a phishing risk. Which
  approvals or allowlists are needed?

## Start from

- Send emails from Workers: https://developers.cloudflare.com/email-routing/email-workers/send-email-workers/
- Reply to emails from Workers: https://developers.cloudflare.com/email-routing/email-workers/reply-email-workers/
