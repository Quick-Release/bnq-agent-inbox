# bnq-agent-inbox

Email inboxes for AI agents on `bnq.pt`, running on Cloudflare Workers, D1,
Durable Objects and R2.

An inbox receives email. Agents read it and act on it. There is **no UI and no
human access**: every caller is an agent with credentials scoped to an inbox.
Inboxes are created and managed from the Banquinha portal
(`Quick-Release/banquinha`), which calls this service's provisioning API.

## Shape (proposed)

- **Ingress:** inboxes live on the dedicated mail subdomain
  `agent-inbox.bnq.pt` with one catch-all rule to the Worker's `email()` handler.
  Each inbox is still its own address with its own purpose. The Worker looks
  up the envelope recipient and rejects unknown, paused or deleted addresses
  with `message.setReject()`. See `docs/adr/0001-catch-all-on-dedicated-subdomain.md`.
- **Ingestion:** the `email()` handler only gates and hands off: it writes the
  raw MIME to R2 under a deterministic key and enqueues it, then returns. A
  Queue consumer parses and stores it, so retries are safe.
- **Storage:** D1 for the registry, credentials, audit and quotas; one SQLite
  Durable Object per inbox for messages, state and claims; R2 for raw mail and
  attachments. All in the EU. See `docs/adr/0002-storage-split-d1-do-r2.md`.
- **Agent API:** an HTTP API that lists, reads and searches messages, gets
  attachments, and marks or labels messages. It may also offer an MCP server
  (stateless `createMcpHandler` from the `agents` SDK) so agents can use it as
  tools. Auth is a
  per-inbox bearer token, stored as a hash.
- **Provisioning API:** creates, rotates and disables inboxes. Only Banquinha
  can call it, through a Workers service binding to an RPC entrypoint; there
  is no public provisioning route. See `docs/adr/0004-banquinha-service-binding.md`.
- **Optional push:** a Queue or webhook notifies an agent when mail arrives, so
  agents don't have to poll.

## Language evaluation

| Option | Email Workers support | D1 / R2 / Queues bindings | MIME parsing | Fit |
| --- | --- | --- | --- | --- |
| **TypeScript** | First-class `email()` handler, `ForwardableEmailMessage`, reply/forward | First-class, typed | `postal-mime` (made for Workers) | **Recommended** |
| Rust (`workers-rs`) | Supported, but less mature and lags the JS runtime | Supported, fewer examples | `mail-parser` crate (excellent) | Only if parsing CPU becomes a bottleneck |
| Python Workers | Pyodide runtime; email handler and package support lag behind | Through the JS FFI | stdlib `email` | Slower cold starts; not worth it |
| Go (TinyGo/WASM) | Not native; needs JS shims | Through shims | Limited under TinyGo | Not viable |

**Decision: TypeScript, with Hono for HTTP routing, Effect for services and
Alchemy for infrastructure, and Effect's own SQL clients for D1 and Durable
Object SQLite** (`docs/adr/0003-alchemy-effect-hono.md`). The validation
library is still open. Reasons for TypeScript:

1. Email Workers, D1, R2, Queues and the `agents` / MCP SDK are all designed
   JS-first, and new features ship there first.
2. `postal-mime` parses MIME inside the Worker CPU budget, and if it doesn't,
   the parsing step can move behind a Queue.
3. Banquinha and the other services are TypeScript, so the provisioning
   contract types can be shared.
4. Agents get the most dependable tooling and examples for TypeScript Workers.

## Platform

- Cloudflare **Workers Paid** plan; the `bnq.pt` zone is on the **Pro** plan.
- Outbound mail (replies and forwards) is **not being built now**; it stays
  documented in `docs/features/09-outbound-mail.md` for later.

## Features

The main features, each with its open research questions, are listed in
[`docs/features/`](docs/features/README.md).

## Agent skills

Matt Pocock's skills (`mattpocock/skills`) are pinned in `skills-lock.json`.
To restore them locally:

```sh
npx skills experimental_install
```
