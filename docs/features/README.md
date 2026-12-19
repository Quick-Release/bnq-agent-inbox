# Features

The main features bnq-agent-inbox needs. Each file is a starting point for
research: what the feature must do, what is already decided, the open
questions, and the primary sources to start from. Research findings go in the
feature's file (or a linked note), with every claim cited.

## Decided so far

- **Addresses are `<name>@bnq.pt`**, routed by one catch-all on the `bnq.pt`
  apex; the Worker routes by envelope recipient and rejects unknown addresses.
  [ADR 0001](../adr/0001-catch-all-on-bnq-pt-apex.md).
- **Storage:** D1 control plane, one Durable Object per inbox, R2 for bytes,
  stored in the EU. [ADR 0002](../adr/0002-storage-split-d1-do-r2.md).
- **Stack:** TypeScript; Alchemy for infrastructure; Effect for HTTP
  (`HttpApi`), services, SQL (`@effect/sql-d1`, `@effect/sql-sqlite-do`) and
  schemas (Effect Schema). [ADR 0003](../adr/0003-alchemy-and-effect.md).
- **Banquinha provisions through a service binding** with caller identity from
  `ctx.props` and ownership checks. [ADR 0004](../adr/0004-banquinha-service-binding.md).
- **Ingestion:** gate in `email()`, hand off to R2 + Queue, flag duplicates,
  limits before writes. [ADR 0005](../adr/0005-ingestion-idempotency-and-limits.md)
  (memory limits pending the ingestion spike).
- **Agent principals with (inbox, scope) grants** and expiring opaque tokens.
  [ADR 0006](../adr/0006-agent-identity-and-credentials.md).
- **Sender allowlist on by default, quarantine, untrusted-field marking.**
  [ADR 0007](../adr/0007-sender-policy-and-untrusted-content.md).
- **Runtime secrets in Secrets Store, bound by reference;** never in Alchemy.
  [ADR 0008](../adr/0008-runtime-secrets-in-secrets-store.md).
- **Feed items are a second message source** (`source: "feed_item"`),
  trusted by a subscription only Banquinha adds; agents can only list
  subscriptions. [ADR 0016](../adr/0016-feed-items-as-a-second-message-source.md);
  inbox schema migrations on first use, [ADR 0017](../adr/0017-inbox-schema-migrations-on-first-use.md).
- **Agents may delete messages they finished with** under an opt-in
  `delete` scope (only with `read` and `act`); a deleted message is hidden
  at once, erased 24 hours later, and restorable by an owner or admin until
  it is erased (features 06 and 12; implemented, not deployed).
  [ADR 0018](../adr/0018-agent-deletion-scope.md).
- **Plans:** Workers Paid; `bnq.pt` zone on Pro.
- No UI and no human access. Agents use the API; Banquinha provisions inboxes.
- Use Cloudflare services wherever they make the inbox more robust, secure or
  fast.

## Features

| # | Feature | Depends on |
| --- | --- | --- |
| 01 | [Inbox provisioning and lifecycle](01-inbox-provisioning.md) | 02, 04, 05, 12 |
| 02 | [Email routing to inboxes](02-per-inbox-email-routing.md) | — |
| 03 | [Email ingestion and parsing](03-email-ingestion.md) | 02, 04, 11 |
| 04 | [Storage model (D1 + DO + R2)](04-storage-model.md) | — |
| 05 | [Authentication and authorization](05-auth.md) | — |
| 06 | [Agent read API](06-agent-read-api.md) | 04, 05, 11 |
| 07 | [Agent actions and decisions](07-agent-actions.md) | 06 |
| 08 | [New-mail notifications](08-notifications.md) (v1: cursor only) | 03 |
| 09 | [Outbound mail: reply and forward](09-outbound-mail.md) (deferred) | 02, 07, 11 |
| 10 | [MCP interface](10-mcp-interface.md) | 06, 07 |
| 11 | [Mail security and prompt-injection safety](11-mail-security.md) | 03 |
| 12 | [Retention, quotas, deletion and data protection](12-retention-and-quotas.md) | 04 |
| 13 | [Audit log and observability](13-audit-and-observability.md) | 04 |
| 14 | [Infrastructure, deployment and CI](14-infrastructure.md) | all |
| 15 | [Operator path](15-operator-path.md) (deferred) | 05, 13 |
| 16 | [Feed subscriptions](16-feed-subscriptions.md) (RSS, Atom, JSON Feed) | 01, 03, 06, 12 |

## Deferred (not in v1)

Documented so they are not forgotten; each has a GitHub issue labelled
`deferred` as the reminder.

| What | Feature | Reminder |
| --- | --- | --- |
| Outbound mail (reply and forward) | 09 | [#1](https://github.com/Quick-Release/bnq-agent-inbox/issues/1) |
| Webhook notifications (v1 has a polling cursor) | 08 | [#2](https://github.com/Quick-Release/bnq-agent-inbox/issues/2) |
| Claims and leases for multi-agent inboxes | 07 | [#3](https://github.com/Quick-Release/bnq-agent-inbox/issues/3) |
| Operator path (audited staff access) | 15 | [#4](https://github.com/Quick-Release/bnq-agent-inbox/issues/4) |
| Attachment malware scanning | 11 | [#16](https://github.com/Quick-Release/bnq-agent-inbox/issues/16) |

List them any time with `gh issue list --label deferred`.

## Research order and status

Kept in the [research index](../research/README.md): order, per-feature
status, what is next, and the session log.
