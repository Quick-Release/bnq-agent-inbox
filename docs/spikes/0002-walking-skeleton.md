# Spike 0002 — Walking skeleton on the real stack

**Status:** done (2026-12-02); changes undone (see Teardown). Research order step 2 (features 14, 03, 04).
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

## Findings (2026-12-02, deployed 01:22–01:28 UTC)

Code: `alchemy.run.ts`, `src/`, `migrations/control/`, `test/`; stand-in caller in
`spikes/skeleton-caller/`; test sender `scripts/send-test-mail.mjs`.
Versions: `alchemy` and `@alchemy.run/cloudflare` 2.0.0-beta.87, `effect`,
`@effect/sql-d1`, `@effect/sql-sqlite-do` 4.1.7 (all pinned exactly; no
conflicts), `@cloudflare/vitest-plugin` 1.10.2, `vitest` 5.1.0.

| # | Question | Answer | Evidence |
| --- | --- | --- | --- |
| 1 | EU jurisdiction from Alchemy | **Yes for all three.** `D1.Database`, `R2.Bucket` and `Queues.Queue` take `jurisdiction: "eu"` in beta.87 (the Queue gap from the review is closed). D1 reports `jurisdiction: eu`, running in EEUR; the bucket exists only under `cf-r2-jurisdiction: eu`; both queues report `eu` | API reads after deploy |
| 2 | DO only through the EU namespace | **Yes.** All access goes through `inboxStub()` → `env.INBOX.jurisdiction("eu")`. Inside the object `ctx.id.jurisdiction` is `"eu"`, so `InboxDO` refuses every call when it is not (a default-namespace object would fail closed). Alchemy's Effect-native handle also has `.jurisdiction()` now | `whereAmI()` returned `{"jurisdiction":"eu"}` for each inbox |
| 3 | Secrets in Alchemy state | **Plaintext.** A `Config.Redacted` binding was written in clear to `.alchemy/state/<stack>/<stage>/<Worker>.json` twice (`props.env.X.__redacted__` and the binding's `text`), file mode 664. Removing the binding and redeploying deleted the Worker secret and removed the value from state. Production needs a different state store or secrets kept out of Alchemy (set with `wrangler secret put` / Secrets Store) | probe secret, grep of state |
| 4 | Destroy and zone routing | **Zone routing untouched** when Email Routing itself is outside the stack: after `alchemy destroy` the zone stayed `enabled: true`. `Email.CatchAll` restored the catch-all to its pre-Alchemy state (`catch-all`, disabled, drop). Alchemy's `Email.Routing` resource does call `disableEmailRouting` on delete (source), so keep it out of the stack. `R2.Bucket` destroy fails on a non-empty bucket (safe) | API reads after destroy |
| 5 | Versions | beta.87 needs `effect ^4.1.4`; 4.1.7 everywhere installs and typechecks cleanly | `npm ls` |
| 6 | DO SQLite with Effect | `SqliteMigrator.layer` + `SqliteClient.layer({ storage })` in a `ManagedRuntime`, built inside `blockConcurrencyWhile`, runs migrations before the first RPC. FTS5 virtual table works; message row and FTS row are written in one `withTransaction`. First call to a new inbox (migrations included): 108–131 ms wall, 10–14 ms CPU | `createInbox` timings, search hits |
| 7 | D1 via Effect | Alchemy applied `migrations/control` (bookkeeping in `__alchemy_migrations`). `batch` is atomic: a duplicate address left no orphan inbox row. **Every D1 error arrives as `UnknownError`**; Effect 4.1.7 defines a `UniqueViolation` reason, but `@effect/sql-d1` never produces it. The D1 message is at `error.reason.cause`, not `error.cause` (the first attempt missed it) | conflict test |
| 8 | Bundle and start | 208 KB uncompressed, 61 KB gzipped (Worker + Effect + both SQL clients). Deploy 16 s first time, 8–9 s after | Alchemy output |
| 9 | `email()` under Alchemy | Accepted mail: 450–600 ms wall, 2–15 ms CPU (D1 lookup, R2 put, enqueue; no `waitUntil`). Reject: 81 ms. Unknown address got `setReject` | Workers Logs |
| 10 | Consumer and DLQ | Batch size 1; store in the DO 230–340 ms wall per message. `fail-consumer@` was retried and reached the dead-letter queue **25 s** after receipt (4 attempts, `retry` with 5 s delay); the DLQ consumer recorded it in D1 | `dead_letters` row |
| 11 | Wrangler → Alchemy entrypoint | **Works.** The caller's `services` binding names the Alchemy Worker's script and `ProvisioningEntrypoint`; no `entrypoints` setting needed on the Alchemy side | caller deploy |
| 12 | `ctx.props` | Each binding's `props` arrived as configured (`skeleton-client-a` / `-b`); there is no per-call way to change them. Ownership checks held: client A got "inbox not found" for client B's inbox | `whoAmI`, `listMessages` |
| 13 | Local tests | **Works with a `wrangler.test.jsonc` next to the Alchemy stack** (as in `gq-poirot`) and `@cloudflare/vitest-plugin` 1.10.2 (1.4.8's workerd is too old for compatibility date 2026-11-25). Six tests cover provisioning with props via self service bindings, `email()` with a fake message, `queue()` via `createMessageBatch`, FTS, duplicate flagging, ownership and consumer retry. Local workerd has no DO jurisdictions, so `LOCAL_TEST=1` (test config only) uses the default namespace | `npm test` |

### Other findings

- **Throwing across RPC is logged as a runtime error.** An `Error` thrown from
  an entrypoint method reached the caller, but Workers Logs recorded "the
  Workers runtime canceled this request because … code had hung", and the
  test runner reported an uncaught rejection. Expected failures are now
  returned as values (`{ ok: false, error }`), which fixed both.
- **Email Sending rewrites `Message-ID`** and uses a per-message VERP envelope
  sender (`…@cf-bounce.send.quickcloud.dev`), so sending the same MIME twice
  produces two different messages; the duplicate key correctly did not flag
  them. Redelivery detection is covered by a local test instead (same message,
  different `Received`/`Received-SPF`, flagged).
- **Self-sent mail looks like outside mail:** `Authentication-Results:
  mx.cloudflare.net; dkim=pass header.d=send.quickcloud.dev …; dmarc=pass
  header.from=send.quickcloud.dev policy.dmarc=reject`, plus `Received-SPF`,
  ARC headers and `X-CF-SpamH-Score: 1`. A `DKIM2-Signature` and
  `Message-Instance` header also appear (new, from Cloudflare's sender).
- **Deleting a sending subdomain leaves its `_dmarc` record** (Cloudflare adds
  it unlocked); it had to be deleted by hand.
- A new `workers.dev` Worker returned `error code: 1042` for about 30 s after
  its first deploy; then it settled.
- The skeleton builds a D1 layer per call (`Effect.provide` inside each
  handler). Fine at this size; the real service should build it once per
  isolate.

## Conclusions

- **ADR 0002 accepted:** every store is in the EU from Alchemy, and the DO
  guard works.
- **ADR 0003 accepted with corrections:** the jurisdiction gaps are closed in
  beta.87; secrets in local state are confirmed plaintext; keep zone Email
  Routing out of the stack; `@effect/sql-d1` errors need the message at
  `reason.cause`; tests use `wrangler.test.jsonc`.
- **ADR 0004 confirmed:** a Wrangler Worker binds to the Alchemy entrypoint
  by script name, and `ctx.props` carries identity. Return expected failures
  as values.

## Teardown (2026-12-02, ~01:29 UTC)

- `alchemy destroy`: Worker, D1, Queues, consumers, catch-all (restored to
  disabled/drop) and sending subdomain removed; the bucket had to be emptied
  first (6 test messages), then deleted.
- Email Routing disabled; `MX 10 mail.quickcloud.dev` re-created; the leftover
  `_dmarc.send.quickcloud.dev` deleted. DNS compared with the pre-spike
  export: **24 records before, 24 after, identical**.
- Caller Worker deleted through the API. No `bnq-agent-inbox` Workers, D1
  databases or queues remain.
- Token revoked; `SKELETON_*` secrets deleted from Sigillo; local raw copies,
  logs and Alchemy state deleted.
