# bnq-agent-inbox

Email inboxes for AI agents on `bnq.pt`, running on Cloudflare Workers and D1.

An inbox receives email. Agents read it and act on it. There is **no UI and no
human access**: every caller is an agent with credentials scoped to an inbox.
Inboxes are created and managed from the Banquinha portal
(`Quick-Release/banquinha`), which calls this service's provisioning API.

## Shape (proposed)

- **Ingress:** inboxes live on a dedicated mail subdomain (working name
  `agents.bnq.pt`) with one catch-all rule to the Worker's `email()` handler.
  Each inbox is still its own address with its own purpose. The Worker looks
  up the envelope recipient and rejects unknown, paused or deleted addresses
  with `message.setReject()`. See `docs/adr/0001-catch-all-on-dedicated-subdomain.md`.
- **Storage:** the raw MIME goes to R2 (D1 rows are capped at about 2 MB and
  attachments are bigger than that). Parsed metadata (from, to, subject, dates,
  thread headers, text body, attachment index, status) goes to D1.
- **Agent API:** an HTTP API that lists, reads and searches messages, gets
  attachments, and marks or labels messages. It may also offer an MCP server
  (via the Cloudflare `agents` SDK) so agents can use it as tools. Auth is a
  per-inbox bearer token, stored as a hash.
- **Provisioning API:** creates, rotates and disables inboxes. Only Banquinha
  can call it, using a service credential or Cloudflare Access service token.
- **Optional push:** a Queue or webhook notifies an agent when mail arrives, so
  agents don't have to poll.

## Language evaluation

| Option | Email Workers support | D1 / R2 / Queues bindings | MIME parsing | Fit |
| --- | --- | --- | --- | --- |
| **TypeScript** | First-class `email()` handler, `ForwardableEmailMessage`, reply/forward | First-class, typed | `postal-mime` (made for Workers) | **Recommended** |
| Rust (`workers-rs`) | Supported, but less mature and lags the JS runtime | Supported, fewer examples | `mail-parser` crate (excellent) | Only if parsing CPU becomes a bottleneck |
| Python Workers | Pyodide runtime; email handler and package support lag behind | Through the JS FFI | stdlib `email` | Slower cold starts; not worth it |
| Go (TinyGo/WASM) | Not native; needs JS shims | Through shims | Limited under TinyGo | Not viable |

**Decision: TypeScript, with Hono for HTTP routing.** The rest of the stack
(query layer, validation, infrastructure tooling) is still open; see
`docs/features/`. Reasons for TypeScript:

1. Email Workers, D1, R2, Queues and the `agents` / MCP SDK are all designed
   JS-first, and new features ship there first.
2. `postal-mime` parses MIME inside the Worker CPU budget, and if it doesn't,
   the parsing step can move behind a Queue.
3. Banquinha and the other services are TypeScript, so the provisioning
   contract types can be shared.
4. Agents get the most dependable tooling and examples for TypeScript Workers.

## Features

The main features, each with its open research questions, are listed in
[`docs/features/`](docs/features/README.md).

## Agent skills

Matt Pocock's skills (`mattpocock/skills`) are pinned in `skills-lock.json`.
To restore them locally:

```sh
npx skills experimental_install
```
