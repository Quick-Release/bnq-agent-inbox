# Features

The main features bnq-agent-inbox needs. Each file is a starting point for
research: what the feature must do, what we have already decided, the open
questions, and the primary sources to start from. Research findings go in the
feature's file (or a linked note next to it), with every claim cited.

Decided so far:

- **TypeScript on Cloudflare Workers: Hono for HTTP, Effect for services,
  Alchemy for infrastructure, Effect's own SQL clients (`@effect/sql-d1`,
  `@effect/sql-sqlite-do`), Effect Schema for validation.** See [ADR 0003](../adr/0003-alchemy-effect-hono.md).
- **Storage:** D1 control plane, one Durable Object per inbox, R2 for bytes,
  all in the EU. See [ADR 0002](../adr/0002-storage-split-d1-do-r2.md).
- **Banquinha provisions through a service binding** to an RPC entrypoint, not
  a public route. See [ADR 0004](../adr/0004-banquinha-service-binding.md).
- **Plans:** Workers Paid; `bnq.pt` zone on Pro.
- **Outbound mail (09) is deferred:** documented, not built.
- **One catch-all on the dedicated subdomain `agent-inbox.bnq.pt`;**
  the Worker routes by envelope recipient to the inbox, each with its own
  purpose, and rejects unknown addresses. See
  [ADR 0001](../adr/0001-catch-all-on-dedicated-subdomain.md).
- Aim to use Cloudflare services wherever they make the inbox more robust,
  secure or fast.
- No UI and no human access. Agents use the API; Banquinha provisions inboxes.

| # | Feature | Depends on |
| --- | --- | --- |
| 01 | [Inbox provisioning API](01-inbox-provisioning.md) | 05 |
| 02 | [Email routing to inboxes](02-per-inbox-email-routing.md) | — |
| 03 | [Email ingestion and parsing](03-email-ingestion.md) | 02, 04 |
| 04 | [Storage model (D1 + DO + R2)](04-storage-model.md) | — |
| 05 | [Authentication and authorization](05-auth.md) | — |
| 06 | [Agent read API](06-agent-read-api.md) | 04, 05 |
| 07 | [Agent actions and decisions](07-agent-actions.md) | 06 |
| 08 | [New-mail notifications](08-notifications.md) | 03 |
| 09 | [Outbound mail: reply and forward](09-outbound-mail.md) (deferred) | 02, 07 |
| 10 | [MCP interface](10-mcp-interface.md) | 06, 07 |
| 11 | [Mail security and prompt-injection safety](11-mail-security.md) | 03 |
| 12 | [Retention, quotas and deletion](12-retention-and-quotas.md) | 04 |
| 13 | [Audit log and observability](13-audit-and-observability.md) | — |
| 14 | [Infrastructure, deployment and CI](14-infrastructure.md) | all |

Suggested research order: 02, 03, 04, 05 first (they constrain everything
else), then 01, 06, 07, then the rest.
