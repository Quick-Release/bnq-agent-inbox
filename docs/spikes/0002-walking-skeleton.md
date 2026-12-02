# Spike 0002 — Walking skeleton on the real stack

**Status:** planned (2026-12-02). Research order step 2 (features 14, 03, 04).
Confirms or corrects [ADR 0002](../adr/0002-storage-split-d1-do-r2.md),
[ADR 0003](../adr/0003-alchemy-and-effect.md) and
[ADR 0004](../adr/0004-banquinha-service-binding.md).

## Goal

One message travels the whole path on the real stack, deployed to a staging
stage:

```
sender ─SMTP─▶ Email Routing (quickcloud.dev catch-all)
        ─▶ email(): normalise to, look up inbox in D1, R2 put, Queue send
        ─▶ Queue consumer (batch 1): read R2, InboxDO.ingest() via RPC
        ─▶ InboxDO (EU, SQLite + FTS5): store message, index it

caller Worker (Wrangler, stands in for Banquinha)
        ─service binding─▶ ProvisioningEntrypoint.createInbox() ─▶ D1
```

The skeleton does the least work at each step (no parsing beyond headers, no
sender policy, no agent API). It is the start of the product, not throwaway:
the code lives at the repository root and grows from here. The caller Worker is
throwaway and lives in `spikes/skeleton-caller/`.

## Questions to answer

**Alchemy (ADR 0003 friction list)**

1. Can Alchemy create D1, R2 and the Queue **in the EU jurisdiction**? If not,
   what is the least-bad workaround (create with the API and reference it,
   patch, or upstream issue)?
2. Can the Worker reach the DO **only** through the EU namespace
   (`env.INBOX.jurisdiction("eu")`), given that Alchemy's Effect-native DO handle
   does not expose `jurisdiction`? Confirm the object really is EU (the id
   carries its jurisdiction) and that a default-namespace access is impossible
   or caught by a lint or type.
3. Where does Alchemy write secrets in its state, and in what form? Which state
   store and encryption (`ALCHEMY_PASSWORD`) make a non-dev deploy safe?
4. Does destroying the stack disable Email Routing for the **whole zone**? How
   do we keep the zone's routing (and its DNS) out of the stack's lifecycle?
5. Do current versions fit together: `alchemy` 2.0.0-beta.87 needs
   `effect ^4.1.4`; `effect`, `@effect/sql-d1` and `@effect/sql-sqlite-do` are
   at 4.1.7. Pin all of them exactly.

**Effect inside Workers and the DO**

6. `@effect/sql-sqlite-do` with `SqliteMigrator` in the DO: migrations run once
   per object, before the first RPC; an FTS5 table and trigger work; a
   multi-statement write runs in `withTransaction`.
7. `@effect/sql-d1`: Alchemy applies migrations; a unique-constraint violation
   on address creation can be told apart from other errors (it arrives as
   `UnknownError`); `batch` covers the multi-row writes.
8. How large is the bundle and the cold start with Effect, `HttpApi` and both
   SQL clients? (Measure only; the HTTP API itself comes later.)

**Mail path (ADR 0005)**

9. `email()` deployed through Alchemy receives mail from the catch-all, writes
   to EU R2 and enqueues with no `waitUntil`, and the SMTP reply comes back
   promptly.
10. The consumer with batch size 1 reads R2 and calls the DO; a thrown error
    retries and then lands in the dead-letter queue.

**Provisioning (ADR 0004)**

11. A Wrangler Worker can bind to an Alchemy-deployed Worker's named
    `WorkerEntrypoint` by script name.
12. `ctx.props` set in the caller's binding reaches the entrypoint, and the
    caller cannot change it per call.

**Testing**

13. Can `@cloudflare/vitest-pool-workers` run the email handler, the consumer
    and the DO locally? `gq-poirot` keeps a `wrangler.test.jsonc` next to its
    Alchemy stack for this; check whether the same works here, including a
    local inbound-mail test.

Not in this spike: the deletion Workflow, sender policy, the agent API and
MCP, parsing attachments, and the 25 MiB memory corpus (step 3).

## What it changes

| Where | Change | Undo |
| --- | --- | --- |
| Workers | Alchemy stack `bnq-agent-inbox`, stage `skeleton`: Worker `bnq-agent-inbox-skeleton` (email, queue, RPC entrypoint; no routes, `workers.dev` off) | `alchemy destroy` (checked by hand) |
| D1 | `bnq-agent-inbox-skeleton-control` (EU) | Destroy with the stack |
| R2 | `bnq-agent-inbox-skeleton-mail` (EU) | Empty and destroy |
| Queues | `bnq-agent-inbox-skeleton-ingest` and its dead-letter queue (EU) | Destroy |
| Durable Objects | `InboxDO` namespace on the Worker (SQLite) | Goes with the Worker |
| Workers | Caller Worker `bnq-agent-inbox-skeleton-caller` (Wrangler, service binding only) | Delete through the API |
| `quickcloud.dev` | Same routing change as spike 0001: remove `MX 10 mail.quickcloud.dev`, enable Email Routing, catch-all → skeleton Worker | Same undo as spike 0001, then compare DNS with a fresh export |
| `send.quickcloud.dev` | Onboard as an **Email Sending** domain (API: create sending subdomain). Cloudflare adds `cf-bounce` MX, SPF and DKIM records and a `_dmarc` record **under `send.quickcloud.dev` only**; the apex has no DMARC record today and gets none | Delete the sending subdomain; confirm its records are gone |

Nothing on `bnq.pt` or `banquinha.pt`, and nothing in the Banquinha repository.
Cost: within Workers Paid allowances.

The routing change is made **outside** the Alchemy stack (API, as in spike
0001) unless question 4 shows it is safe inside it; the stack only points the
catch-all at its Worker.

## Credentials

Mint one token per `docs/agents/cloudflare-credentials.md`, 48 h expiry,
stored in Sigillo `dev` as `SKELETON_CLOUDFLARE_API_TOKEN`:

- Zone `quickcloud.dev`: Zone Read, DNS Read/Write, Email Routing Rules
  Read/Write, Zone Settings Read/Write.
- Account: Email Sending Read/Write, Workers Scripts Read/Write, D1 Read/Write, Workers R2 Storage
  Read/Write, Queues Read/Write, Workers Tail Read, Workers Observability Read,
  Email Routing Addresses Read.

Alchemy state stays local (as in `gq-poirot`) and out of git; if it holds a
secret, that is recorded under question 3 and the file is deleted at teardown.
Revoke the token at the end.

## Test sends

I send the test mail myself, so the spike runs without waiting on anyone.
A script in `spikes/skeleton-caller/` uses the Email Sending REST API
(`send` and `send_raw`) from `test@send.quickcloud.dev` to addresses on
`quickcloud.dev`, which arrive through MX and the catch-all like any other
mail. Workers Paid with a sending domain can send to any recipient; a handful
of messages is far below the daily quota. `send_raw` takes our own MIME, so the
same message can be sent twice with different transit headers, and step 3 can
reuse the script for its corpus (up to 25 MiB per message, including base64
growth).

| To | Expect |
| --- | --- |
| an address provisioned through the caller Worker | stored in its InboxDO, findable by FTS |
| the same address with `+tag` and different case | stored in the same inbox |
| an unknown address | `555 5.7.1` reject (seen as a bounce to `cf-bounce`, or in Email Sending events) |
| an address whose consumer is set to fail | retries, then dead-letter queue |
| a second provisioned inbox | lands only there |
| the same raw MIME sent twice | two deliveries, same duplicate key |

What self-sending does not cover: other providers' retry behaviour (Google's
was measured in spike 0001) and DMARC-failing senders (threat model, step 4).
Whether Cloudflare-to-Cloudflare mail carries the same `Authentication-Results`
and `Received` headers as outside mail is recorded as a finding. If one check
needs a real outside sender, I will ask for one email.

## Done when

Every question has an answer with evidence in a **Findings** section here;
ADRs 0002 and 0003 are updated (accepted or corrected) and ADR 0004 gets its
evidence; the testing setup is recorded; every change in the table is undone
and DNS matches the pre-spike export.

## Needs from you

- **Go-ahead** for the changes above (the `quickcloud.dev` routing change is the
  same as spike 0001, plus the `send.quickcloud.dev` sending domain).
