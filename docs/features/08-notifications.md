# 08 — New-mail notifications

**Status:** **v1 is a polling cursor only** (in the read API, 06), researched
in step 7 ([agent-read-api.md](../research/agent-read-api.md) §3).
**Webhooks are deferred**
([#2](https://github.com/Quick-Release/bnq-agent-inbox/issues/2)).

## v1

Agents poll "messages since cursor". Cheap, needs nothing from the agent's
runtime, and is enough until latency or polling cost says otherwise.

What the research recommends (for the grilling):

- `GET /v1/inboxes/{id}/feed`: new deliveries only, oldest first, by
  **delivery sequence**. A released message is a new delivery.
- The cursor never expires: the sequence counter never reuses numbers. When
  retention has removed mail the cursor had not reached, the response says so
  (`expired_since_cursor`) instead of failing.
- The starting cursor comes from `GET /v1/inboxes/{id}`.
- No long-poll: a DO holding a request open is billed for the whole wait.
- Changes made by agents (state, labels, decisions) are not in this feed.
  Step 8 proposes a per-message `version` with a `changed_since` filter; the
  grilling decides whether that is in v1.

## Deferred: webhooks

Push a signed webhook per inbox when mail arrives:

- signing (HMAC), retries, backoff, dead-letter queue (Queues as the retry
  engine)
- do the agents run somewhere that can receive webhooks at all?

## Start from

- Cloudflare Queues: https://developers.cloudflare.com/queues/
- Dead-letter queues: https://developers.cloudflare.com/queues/configuration/dead-letter-queues/
