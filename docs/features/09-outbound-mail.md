# 09 — Outbound mail: reply and forward

**Status:** not researched. **Scope to be confirmed:** the brief is receiving
and reading; replying or forwarding may be a decision outcome.

## What it must do (if in scope)

Let an agent reply to a message or forward it, from the inbox address.

## Open questions

- Is sending in scope for v1?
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
