# 09 — Outbound mail: reply and forward

**Status:** **deferred (2026-12-01).** Not being built now; kept here so it
gets researched and implemented later. Some findings already exist in
`docs/research/cloudflare-agentic-inbox.md` and
`docs/research/cloudflare-skills-vs-agentic-inbox.md` (Email Sending via the
`send_email` binding; sending to any recipient needs Workers Paid, which we
have).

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
