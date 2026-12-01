# 08 — New-mail notifications

**Status:** **v1 is a polling cursor only** (in the read API, 06). **Webhooks
are deferred** ([#2](https://github.com/Quick-Release/bnq-agent-inbox/issues/2)).

## v1

Agents poll "messages since cursor". Cheap, needs nothing from the agent's
runtime, and is enough until latency or polling cost says otherwise.

## Deferred: webhooks

Push a signed webhook per inbox when mail arrives:

- signing (HMAC), retries, backoff, dead-letter queue (Queues as the retry
  engine)
- do the agents run somewhere that can receive webhooks at all?

## Start from

- Cloudflare Queues: https://developers.cloudflare.com/queues/
- Dead-letter queues: https://developers.cloudflare.com/queues/configuration/dead-letter-queues/
