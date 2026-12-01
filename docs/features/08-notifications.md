# 08 — New-mail notifications

**Status:** not researched

## What it must do

Let agents know mail arrived without polling constantly. Options: a webhook
per inbox, a Cloudflare Queue, or a long-poll/cursor endpoint.

## Open questions

- Webhook delivery: signing (HMAC), retries, backoff, dead letters.
- Do the agents run somewhere that can receive webhooks at all?
- Queues as the retry engine for webhook delivery.
- Is a polling cursor (06) enough for a first version?

## Start from

- Cloudflare Queues: https://developers.cloudflare.com/queues/
- Queues retries and dead-letter queues: https://developers.cloudflare.com/queues/configuration/dead-letter-queues/
