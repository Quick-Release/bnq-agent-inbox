# Features

The main features bnq-agent-inbox needs. Each file is a starting point for
research: what the feature must do, what is already decided, the open
questions, and the primary sources to start from. Research findings go in the
feature's file (or a linked note), with every claim cited.

## Decided so far

- **Addresses are `<name>@bnq.pt`**, routed by one catch-all on the `bnq.pt`
  apex; the Worker routes by envelope recipient and rejects unknown addresses.
  [ADR 0001](../adr/0001-catch-all-on-bnq-pt-apex.md) (proposed until the
  mail-domain spike).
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

## Deferred (not in v1)

Documented so they are not forgotten; each has a GitHub issue labelled
`deferred` as the reminder.

| What | Feature | Reminder |
| --- | --- | --- |
| Outbound mail (reply and forward) | 09 | [#1](https://github.com/Quick-Release/bnq-agent-inbox/issues/1) |
| Webhook notifications (v1 has a polling cursor) | 08 | [#2](https://github.com/Quick-Release/bnq-agent-inbox/issues/2) |
| Claims and leases for multi-agent inboxes | 07 | [#3](https://github.com/Quick-Release/bnq-agent-inbox/issues/3) |
| Operator path (audited staff access) | 15 | [#4](https://github.com/Quick-Release/bnq-agent-inbox/issues/4) |

List them any time with `gh issue list --label deferred`.

## Research order

From the 2026-12-01 design review:

1. ~~**Mail domain spike (02)**~~ — **done**, see [spike 0001](../spikes/0001-mail-domain.md)
   (ADRs 0001 and 0005 accepted). Was: reject text
   senders see, retries and duplicates, raw bytes across attempts, auth
   headers, apex catch-all with literal reserved rules.
2. ~~**Walking skeleton on the real stack (14, 03, 04)**~~ — **done**, see
   [spike 0002](../spikes/0002-walking-skeleton.md) (ADRs 0002 and 0003
   accepted, 0004 confirmed). Was: Alchemy Worker with `email()`, EU Queue,
   R2, D1 and a SQLite DO with Effect inside, plus a Wrangler Worker calling
   the provisioning entrypoint, deployed to staging.
3. **Ingestion idempotency and memory (03):** canonical duplicate key, corpus
   including 25 MiB messages.
4. **Threat model (11),** before API design.
5. **Identity and the provisioning contract (05, 01).**
6. **Data-protection decision (12),** before any real mail is stored.

Then 06 and 07, then the MCP interface (10), then 13.
