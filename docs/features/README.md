# Features

The main features bnq-agent-inbox needs. Each file is a starting point for
research: what the feature must do, what we have already decided, the open
questions, and the primary sources to start from. Research findings go in the
feature's file (or a linked note next to it), with every claim cited.

Decided so far:

- **TypeScript on Cloudflare Workers, with Hono for HTTP routing.**
- **One catch-all on a dedicated subdomain** (working name `agents.bnq.pt`);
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
| 04 | [Storage model (D1 + R2)](04-storage-model.md) | — |
| 05 | [Authentication and authorization](05-auth.md) | — |
| 06 | [Agent read API](06-agent-read-api.md) | 04, 05 |
| 07 | [Agent actions and decisions](07-agent-actions.md) | 06 |
| 08 | [New-mail notifications](08-notifications.md) | 03 |
| 09 | [Outbound mail: reply and forward](09-outbound-mail.md) | 02, 07 |
| 10 | [MCP interface](10-mcp-interface.md) | 06, 07 |
| 11 | [Mail security and prompt-injection safety](11-mail-security.md) | 03 |
| 12 | [Retention, quotas and deletion](12-retention-and-quotas.md) | 04 |
| 13 | [Audit log and observability](13-audit-and-observability.md) | — |
| 14 | [Infrastructure, deployment and CI](14-infrastructure.md) | all |

Suggested research order: 02, 03, 04, 05 first (they constrain everything
else), then 01, 06, 07, then the rest.
