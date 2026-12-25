# Research index

The single place to see where the work stands, from research to shipped, and
what to do next. Start every session here; update it at the end (statuses,
**Next up**, and a line in the session log).

Work follows the main flow of the skills: **research → `/grill-with-docs` →
`/to-spec` → `/to-tickets` → `/implement`**. Research (and spikes, our version
of the prototype detour) happens per step below; building happens per **spec
unit** in the build pipeline.

Status legend: **done** · **in progress** · **next** · **not started** ·
**deferred**.

## Next up

**Attended inboxes (2026-12-25)**: [ADR 0019](../adr/0019-attended-inboxes.md)
is in production, and Banquinha's own `suporte@`, `privacidade@` and `pedidos@`
are open and read in its mail screen; the owner's test from an outside mailbox
worked. The **assistant** that sorts `suporte@` and `pedidos@` and drafts
answers ([ADR 0020](../adr/0020-assistant-for-attended-inboxes.md)) is on in
production since 2026-12-25; the [runbook](../runbooks/attended-inbox.md)
switches it off. Its facts are in code: change them when Banquinha opens or
announces prices, then run the quality test again.

**Agent deletion (2026-12-19)**: the owner decided agents may delete
messages they finished with, for agent-owned inboxes such as the internal
project's `newsroom@`. [ADR 0018](../adr/0018-agent-deletion-scope.md)
(opt-in `delete` scope with `read` and `act`, only `processed`/`ignored`
messages, hidden at once and erased after 24 hours, restorable by an owner or
admin). Spec [#211](https://github.com/Quick-Release/bnq-agent-inbox/issues/211)
is **built, not deployed**: #213 (scope), #214 (tracer bullet), #215
(erasure after 24 hours), #216 (restore) and #217 (docs and records) are on
the integration branch `feat/agent-deletion` (draft PR #218). Next: the
owner adds the `contract-change` label (#213, #214 and #216 change the
contract; hash `b4cf4570…`), reviews and merges #218, deploys, and Banquinha
copies the contract. Granting `delete` on the production `newsroom@` inbox is
an operator step after the deploy.

**Dot pilot (2026-12-16)** — [ADR 0014](../adr/0014-private-dot-oauth.md)
and [runbook](../runbooks/private-dot.md). Provisioned one dedicated read-only principal
per stage. The synthetic OAuth rehearsal passed on skeleton. Production
deployed from CI-passed main at `a706c24`. Next, the owner connects the
private client on ChatGPT web and verifies scheduled checkpoint persistence.
[Distribution research](dot-distribution.md) covers GitHub sync and external
onboarding. The private catalog v0.1.0 passed a clean Codex install from GitHub.
Follow [Add custom MCP server](../clients/chatgpt.md) first, per
[ADR 0015](../adr/0015-chatgpt-custom-mcp.md). Catalog import is optional.
Before wider sharing, verify that a cloud Dot can use the workspace connection
with the desktop offline. Design separate consent,
sessions and revocation per customer, and assess restricted data in email.

**One Monitor per project (2026-12-16)**: `health` is on `main` (#205) but
not in production. The next production deploy must follow
[#207](https://github.com/Quick-Release/bnq-agent-inbox/issues/207): delete
`auth-failures` first, or the deploy fails at the account's limit of five
Monitors. Then prove `health` live and remove the other four.

Either a research step or a spec unit that is ready to grill. Now:

**Custom mail domains (implementation in progress):** the owner authorized
moving an internal project's incoming mail from its current provider and
confirmed one recipient, with no other aliases or catch-all deliveries to
preserve. [ADR 0013](../adr/0013-operator-verified-custom-mail-domains.md) and the
[cutover runbook](../runbooks/custom-mail-domain.md) define immutable domain
ownership, explicit recipient approvals and full-address tombstones. The
implementation preserves existing stage-domain inboxes and the one-zone runtime
DNS-read token. **Rehearsed on `skeleton` on 2026-12-13** with the spare zone `cutuc.app`
(details in the session log). **Cut over in production on 2026-12-13** with the
owner's authorization: three approved recipients, one inbox each, MX moved to
Email Routing, and synthetic mail checked end to end (session log). On
2026-12-14 the owner chose `any_authenticated` for all three inboxes, the old
provider's DNS records were removed and DMARC Management was turned on for the
domain. The project's identity and migration
evidence remain private in Banquinha. Cloudflare zone/account access must be
resolved before cutover; old archives and outbound SMTP remain available.

**Feed subscriptions (step 11) are implemented, not deployed:** spec
[#195](https://github.com/Quick-Release/bnq-agent-inbox/issues/195) and
tickets #196–#204 are built on `research/rss-feeds-as-inbox-messages`
([feature 16](../features/16-feed-subscriptions.md)). Next: one PR to `main`
(it changes the provisioning contract, so it needs the `contract-change`
label), then the usual operator deploy to `skeleton` and the handover's feed
acceptance check through Banquinha.

The owner-authorized primary-domain rollout below has been deployed; it does
not establish completion of this separate custom-domain migration. The original
external-customer launch checklist below remains a record of its prerequisites.

**Where `bnq.pt` actually stands (read-only check, 2026-12-13):** the first
production deploy ran (#151). Email Routing is on, and the `bnq.pt` catch-all
sends all mail to `bnq-agent-inbox-production`. Exactly one mail has reached the
zone: our own, to `golive-check@bnq.pt` from `send.quickcloud.dev` on
2026-12-11. It passed SPF, DKIM and DMARC, reached the Worker and was rejected.
The rest of the spike 0001 subset (#152) is not recorded as run. The
internal pilot's inbox is active with a `read` grant and holds no messages, so
no mail has been stored on `bnq.pt` yet (#154). `_dmarc.bnq.pt` is `p=none`
but has no `rua`, so no DMARC reports are collected (#146). The production
Worker was last changed 21 minutes after PR #186 merged; whether production
runs the custom-domain code and has migration 0012 is not verified.

**Go-live on `bnq.pt`**: the first mail from a real client organization,
provisioned through Banquinha, delivered to and stored in an agent inbox.
Every research step is done and all four units are shipped. The
[go-live map](https://github.com/Quick-Release/bnq-agent-inbox/issues/84)
reached its destination: [spec #129](https://github.com/Quick-Release/bnq-agent-inbox/issues/129).
Its original agent tickets #130–#145 are closed. The data-protection
decisions (#112–#114, #119), the DPA (#115) and the Art. 30 records (#116)
are complete; counsel reviews after launch.

**Documentation follow-ups implemented ([PR #181](https://github.com/Quick-Release/bnq-agent-inbox/pull/181)):**
[#179](https://github.com/Quick-Release/bnq-agent-inbox/issues/179) brings
the processor record's termination paragraph in line with DPA S6(e) and
S6(f), and [#180](https://github.com/Quick-Release/bnq-agent-inbox/issues/180)
records the Provider's unresolved Art. 13/14 information question in the
counsel brief, linked from the balancing test. No new legal position is
decided.

**CI follow-up [#182](https://github.com/Quick-Release/bnq-agent-inbox/issues/182) implemented:**
the daily act-budget Retry-After test uses a fixed clock and exact values,
with response observation across both a second boundary and UTC midnight.
Production code is unchanged.

**Next are the person-only launch steps** (#146–#155): DMARC reporting on
`bnq.pt`, Cloudflare and contact prerequisites, the Provider's DPA details,
Banquinha's integration accepted on `skeleton`, and the breach tabletop
rehearsal. Then the first production deploy with catch-all off, the cutover
and own-mail smoke test, the pilot's signed DPA **before its first inbox**,
the first real mail, and a seven-day watch. The sub-processor watch's first
`baseline` run is still the user's; acceptance of the Portuguese DPF notice
is [#171](https://github.com/Quick-Release/bnq-agent-inbox/issues/171).
Every step on `bnq.pt`, production or in Banquinha's repository is person-only
and goes to `/wizard`; agents never touch `bnq.pt`.

The Operations unit (features 12, 13, 14) is **shipped**: grilled
2026-12-08 ([ADR 0010](../adr/0010-data-protection-retention-and-erasure.md),
[ADR 0011](../adr/0011-observability-logs-and-alerts.md),
[ADR 0012](../adr/0012-operator-deploys-and-remote-state.md)), spec
[#60](https://github.com/Quick-Release/bnq-agent-inbox/issues/60) and tickets
#61–#73 merged in PR #75 (first-deploy fixes in PR #76), deployed to
`skeleton` on 2026-12-09 with its live proofs: state in the Cloudflare State
Store (#64), DNS-read token rotated (#65; next rotation
[#78](https://github.com/Quick-Release/bnq-agent-inbox/issues/78) by
2027-11-09), deletion check passed (#70), and heartbeat, dead-letter and auth-failure
alerts reached the alert address (#72); `email-failures` fired later in #98.
Spike 0008 is superseded.

The Agent API unit (features 06, 07, 08, 10) is **shipped**: spec
[#36](https://github.com/Quick-Release/bnq-agent-inbox/issues/36) and tickets
#37–#47 merged in PR #48, deployed to test in PR #50. Banquinha does not call
this service yet; what it must adopt before its first client inbox is in the
[Banquinha integration handover](../handover/banquinha-integration.md) (#96).
Follow-up
[#49](https://github.com/Quick-Release/bnq-agent-inbox/issues/49) (DNS
wildcards and the address check) fixed in PR #54 and deployed to test.

**Test stack running** (2026-12-08): stage `skeleton` on `quickcloud.dev`,
agent API on `https://agent-inbox.quickcloud.dev`, smoke-tested over HTTP and
both MCP lanes ([feature 14](../features/14-infrastructure.md#test-deploy-skeleton-stage-quickclouddev)).
Inbox creation works there with the zone's DNS wildcard in place (#49, below).

Known open items, not blocking: claude.ai custom connectors in practice, the
Messages API connector, and latency outside Europe.

The Provisioning and identity unit is shipped (PRs #31 and #32, deployed to
test 2026-12-08). Its contract changes for Banquinha are part of the
handover above.

## Build pipeline

One row per **spec unit**: the features grilled, specified and ticketed
together. A unit is **ready to grill** when every research step it needs is
done. Ticket status lives on GitHub (the spec issue's sub-issues and blocking
links); this table only links the spec.

Stages: research → **ready to grill** → grilled → spec → tickets →
implemented (built on a branch, not merged or deployed) → shipped.

| Unit | Features | Needs research steps | Stage | Grilled | Spec issue | Shipped |
| --- | --- | --- | --- | --- | --- | --- |
| Ingestion | 02, 03, 11 | 1 ✓, 2 ✓, 3 ✓, 4 ✓ | **shipped** | 2026-12-02 | [#5](https://github.com/Quick-Release/bnq-agent-inbox/issues/5) | 2026-12-02 (archive PR #17; deployed to test 2026-12-08) |
| Provisioning and identity | 01, 05 | 5 ✓ | **shipped** | 2026-12-03 | [#19](https://github.com/Quick-Release/bnq-agent-inbox/issues/19) | 2026-12-04 (PRs #31, #32; deployed to test 2026-12-08) |
| Agent API | 06, 07, 08, 10 | 4 ✓, 5 ✓, 7 ✓, 8 ✓, 9 ✓ | **shipped** | 2026-12-08 | [#36](https://github.com/Quick-Release/bnq-agent-inbox/issues/36) | 2026-12-08 (PR #48; deployed to test in PR #50) |
| Operations | 12, 13, 14 | 6 ✓, 10 ✓ | **shipped** | 2026-12-08 | [#60](https://github.com/Quick-Release/bnq-agent-inbox/issues/60) | 2026-12-09 (PR #75, fixes in #76; deployed to `skeleton`; state store #64, DNS-read rotation #65, deletion check #70, alerts proof #72) |
| Feed subscriptions | 16 (with 01, 03, 06, 12) | 11 ✓ | **implemented** (on `research/rss-feeds-as-inbox-messages`; not merged or deployed) | 2026-12-16 | [#195](https://github.com/Quick-Release/bnq-agent-inbox/issues/195) | — |
| Agent deletion | 06, 12 | — (decided in chat) ✓ | **deployed** (#213–#217, PR #218, review fixes PR #219; production 2026-12-19 14:25 UTC) | 2026-12-19 ([ADR 0018](../adr/0018-agent-deletion-scope.md)) | [#211](https://github.com/Quick-Release/bnq-agent-inbox/issues/211) | — |
| Mail-domain listing | 01 | [mail-domain-listing.md](mail-domain-listing.md) ✓ | **deployed** (both stages, 2026-12-16) | — (owner's open questions taken as defaults, listed in the PR) | [#191](https://github.com/Quick-Release/bnq-agent-inbox/issues/191) | — (not deployed; Banquinha syncs the contract after the deploy) |

The skeleton code on `main` (spike 0002) is the starting point for every unit;
specs build on it rather than starting over.

## Research order

| Step | What | Features | Status | Result |
| --- | --- | --- | --- | --- |
| 1 | Mail domain behaviour (apex catch-all, rejects, retries, headers) | 02 | **done** 2026-12-01 | [Spike 0001](../spikes/0001-mail-domain.md); ADRs 0001, 0005 accepted |
| 2 | Walking skeleton on the real stack | 14, 03, 04 | **done** 2026-12-02 | [Spike 0002](../spikes/0002-walking-skeleton.md); ADRs 0002, 0003 accepted, 0004 confirmed |
| — | Runtime secrets (follow-up to step 2) | 14 | **done** 2026-12-02 | [ADR 0008](../adr/0008-runtime-secrets-in-secrets-store.md), verified by probe |
| 3 | Ingestion idempotency and memory: canonical duplicate key, 25 MiB corpus, parser limits, 4xx vs 5xx | 03 | **done** 2026-12-02 | [Research note](ingestion-idempotency-and-memory.md); [spike 0003](../spikes/0003-ingestion-memory-and-idempotency.md); ADR 0005 amended |
| 4 | Threat model, before API design | 11 | **done** 2026-12-02 | [Research note](threat-model-mail-security.md); [spike 0004](../spikes/0004-mail-authentication-and-abuse.md); ADRs 0001, 0005, 0006, 0007 amended |
| 5 | Identity and the provisioning contract | 05, 01 | **done** 2026-12-03 | [Research note](identity-and-provisioning-contract.md); [spike 0005](../spikes/0005-identity-and-inbox-lifecycle.md); ADRs 0002, 0004 updated, 0004 identity open for the grilling |
| 6 | Data-protection decision, before any real mail is stored | 12 | **done** 2026-12-08 | [Research note](data-protection.md); grilled into [ADR 0010](../adr/0010-data-protection-retention-and-erasure.md); [spike 0008](../spikes/0008-data-protection-checks.md) superseded |
| 7 | Agent read API | 06, 08 | **done** 2026-12-04 | [Research note](agent-read-api.md); [spike 0006](../spikes/0006-agent-api-on-the-platform.md); ADRs 0002, 0007 updated |
| 8 | Agent actions and decisions | 07 | **done** 2026-12-04 | [Research note](agent-actions-and-decisions.md); spike 0006; ADR 0006 updated |
| 9 | MCP interface | 10 | **done** 2026-12-04 | [Research note](mcp-interface.md); spike 0006; ADRs 0003, 0006 updated |
| 10 | Audit log and observability | 13 | **done** 2026-12-08 | [Research note](audit-and-observability.md); [spike 0007](../spikes/0007-observability-on-the-platform.md) |
| 11 | RSS, Atom and JSON Feed subscriptions as inbox messages | new (03, 06, 11) | **done** 2026-12-16; grilled the same day (ADRs 0016, 0017); spike 0009 done the same day | [Research note](rss-feed-subscriptions.md); [spike 0009](../spikes/0009-feed-parsing-and-private-fetch.md) (feedsmith in workerd, entry cap needed, platform refuses private targets); spec [#195](https://github.com/Quick-Release/bnq-agent-inbox/issues/195), tickets #196–#204 **built** 2026-12-16 (not deployed) |

## Features

| # | Feature | Status | Where things stand |
| --- | --- | --- | --- |
| 01 | [Inbox provisioning and lifecycle](../features/01-inbox-provisioning.md) | shipped (#19; deployed to test 2026-12-08) | Grilled 2026-12-03, shipped 2026-12-04: organization in a context argument, lifecycle (pause intake only, resume catch-up, deletion Workflow, provisioned marker), addresses 3–40 with reserved skeleton and Cloudflare DNS records check (#49, PR #54); tickets #20–#29 |
| 02 | [Email routing to inboxes](../features/02-per-inbox-email-routing.md) | **done** (except DMARC rollout) | ADR 0001 accepted; production catch-all on since 2026-12-11, one own mail reached the Worker; the full spike 0001 re-check on `bnq.pt` is still open (#152) |
| 03 | [Email ingestion and parsing](../features/03-email-ingestion.md) | **shipped** (archive PR #17; deployed to test 2026-12-08) | Size cap, rate limit, quota, attachments, sweep; null sender is a go-live check |
| 04 | [Storage model](../features/04-storage-model.md) | in progress | Ingestion schema built (archive PR #17): ids, R2 layout, text, FTS, attachments; message state, labels, decisions, act tables implemented with the Agent API (PR #48); threads open |
| 05 | [Authentication and authorization](../features/05-auth.md) | shipped (#19; deployed to test 2026-12-08) | Grilled 2026-12-03, shipped 2026-12-04: roles enforced, no impersonated writes, tokens 90/365 days, no credential cache, rate limits by principal, plain bearer; `GET /v1/inboxes` in this unit, MCP in the Agent API unit |
| 06 | [Agent read API](../features/06-agent-read-api.md) | **shipped** (#36, PR #48; deployed to test 2026-12-08) | Endpoints under `/v1/inboxes/:inboxId`, unsigned cursors, field allowlist, FTS query builder, streamed attachments; spike 0006 for latency. Agent deletion (`delete` scope, ADR 0018) deployed to production 2026-12-19 (PRs #218, #219; #211) |
| 07 | [Agent actions and decisions](../features/07-agent-actions.md) | **shipped** (#36, PR #48; deployed to test 2026-12-08) | State, agent labels, append-only decisions, idempotency keys, optional `expected_version`, daily act budget in the DO; claims deferred (#3) |
| 08 | [New-mail notifications](../features/08-notifications.md) | **shipped** (#36, PR #48; deployed to test 2026-12-08) | Feed by delivery sequence, a cursor that never expires, no long-poll; webhooks deferred (#2) |
| 09 | [Outbound mail](../features/09-outbound-mail.md) | **deferred** (#1) | — |
| 10 | [MCP interface](../features/10-mcp-interface.md) | **shipped** (#36, PR #48; deployed to test 2026-12-08) | Separate read-only OAuth pilot at `/dot/mcp` for ChatGPT. Bearer `/mcp` uses stateless `createMcpHandler` behind a shared gate; per-principal tools |
| 11 | [Mail security](../features/11-mail-security.md) | **shipped** (archive PR #17; deployed to test 2026-12-08) | Sender policy, quarantine, release, budget and expiry; DMARC rollout and scanning (#16) open |
| 12 | [Retention, quotas, deletion, data protection](../features/12-retention-and-quotas.md) | **shipped** (#60, PR #75; deployed to `skeleton` 2026-12-09) | Retention periods and the per-inbox maintenance pass, R2 lifecycle backstop, erasure and lookup RPCs, erasure ledger, purge of dead letters and purpose, `purgedAt`, overdue-purge alert, processing facts sheet and runbooks; the live deletion check (#70) passed 2026-12-09; both runbooks rehearsed on `skeleton` (#90, #91; their fixes are in, #137); lawyer/DPO review open (#87). Erasure of agent deletions after 24 hours and `restoreMessages` (ADR 0018) implemented on `feat/agent-deletion` (#211; not merged or deployed) |
| 13 | [Audit log and observability](../features/13-audit-and-observability.md) | **shipped** (#60, PR #75; deployed to `skeleton` 2026-12-09) | Closed log events with levels; audit readers over provisioning RPCs; Issues plus five Monitors on Workers Logs, proven on `skeleton` (#72); the `email()` Monitor is a failure count since Cloudflare refused `slo` alerts (2026-12-09), and it fires (#98); log position for go-live decided (#86); production gets all five Monitors, `skeleton` Issues only (#82) |
| 14 | [Infrastructure, deployment and CI](../features/14-infrastructure.md) | **shipped** (#60, PR #75; deployed to `skeleton` 2026-12-09) | CI on every push; stage table with `production` on `bnq.pt` and its release guard; per-deploy tokens; encrypted remote state, `skeleton` moved there 2026-12-09 (#64); DNS-read token rotated on `skeleton` 2026-12-09 (#65; reminder #78); first production deploy ran 2026-12-11 with catch-all off (#94, #151, PR #184), then catch-all on |
| 15 | [Operator path](../features/15-operator-path.md) | **deferred** (#4) | — |
| 16 | [Feed subscriptions](../features/16-feed-subscriptions.md) | **implemented** (#195; not merged or deployed) | Subscriptions through Banquinha only, polled via the `feed-fetch` queue, feed items as `source: "feed_item"`, agents list only; handover, facts sheet and Art. 30 records updated (#203) |

## Decisions (ADRs)

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](../adr/0001-catch-all-on-bnq-pt-apex.md) | Apex catch-all on `bnq.pt` to one Worker | accepted, confirmed by spike 0001; reserved names amended in the Provisioning and identity grilling |
| [0002](../adr/0002-storage-split-d1-do-r2.md) | D1 control plane, a Durable Object per inbox, R2; EU storage | accepted, confirmed by spike 0002; EU DO placement measured in spike 0006 |
| [0003](../adr/0003-alchemy-and-effect.md) | Alchemy for infrastructure; Effect for HTTP, SQL, schemas | accepted, friction list checked in spike 0002; Effect Schema → MCP adapters checked in step 9 |
| [0004](../adr/0004-banquinha-service-binding.md) | Banquinha provisions through a service binding | accepted, confirmed by spike 0002; amended in the Provisioning and identity grilling (organization as a context argument) |
| [0005](../adr/0005-ingestion-idempotency-and-limits.md) | Ingestion hand-off, duplicate flagging, limits | accepted; amended by spikes 0003, 0004, the Ingestion and the Provisioning and identity grillings |
| [0006](../adr/0006-agent-identity-and-credentials.md) | Agent principals, grants, opaque expiring tokens | accepted; details settled in the Provisioning and identity grilling; claude.ai static bearer confirmed in step 9 |
| [0007](../adr/0007-sender-policy-and-untrusted-content.md) | Sender allowlist by default; untrusted content; quarantine and release | accepted; amended by spike 0004, the Ingestion and the Provisioning and identity grillings; nested-message flag gap noted in step 7 |
| [0008](../adr/0008-runtime-secrets-in-secrets-store.md) | Runtime secrets in Secrets Store, bound by reference | accepted, verified by probe |
| [0009](../adr/0009-shared-message-state-and-decision-history.md) | Shared message state and append-only decision history | accepted (Agent API unit, #45) |
| [0010](../adr/0010-data-protection-retention-and-erasure.md) | Data protection: roles, retention, erasure, residency | accepted as design basis (Operations unit); lawyer/DPO points open |
| [0011](../adr/0011-observability-logs-and-alerts.md) | Closed log events, platform datasets, alerts as code | accepted (Operations unit) |
| [0012](../adr/0012-operator-deploys-and-remote-state.md) | Operator deploys with per-deploy tokens; Alchemy state in our account | accepted (Operations unit) |
| [0013](../adr/0013-operator-verified-custom-mail-domains.md) | Organization-owned custom mail domains | accepted |
| [0014](../adr/0014-private-dot-oauth.md) | Private Dot OAuth | accepted for one owner |
| [0015](../adr/0015-chatgpt-custom-mcp.md) | ChatGPT web custom MCP onboarding | accepted |
| [0016](../adr/0016-feed-items-as-a-second-message-source.md) | Feed items are a second message source, trusted by subscription | accepted (step 11 grilling) |
| [0017](../adr/0017-inbox-schema-migrations-on-first-use.md) | Inbox DOs run pending schema migrations on first use (changes ADR 0005) | accepted (step 11 grilling) |
| [0019](../adr/0019-attended-inboxes.md) | Attended inboxes: people read and answer in Banquinha; waiting mail is never deleted; proof of privacy requests in a locked bucket | accepted (owner, in chat) |
| [0020](../adr/0020-assistant-for-attended-inboxes.md) | An assistant sorts the Provider's own attended mail and drafts answers with Workers AI; a person sends every one; off until switched on (changes ADR 0010, 0019) | accepted (owner, in chat) |
| [0018](../adr/0018-agent-deletion-scope.md) | Agents may delete finished messages under an opt-in `delete` scope; erased after 24 hours, restorable until then (changes ADR 0006, 0010) | accepted (owner, in chat); amended with what the build settled (#217) |

## Spikes and research notes

| Doc | Topic | Status |
| --- | --- | --- |
| [Dot distribution](dot-distribution.md) | GitHub sync, workspace policy, public listing, guided setup and event delivery | custom MCP selected, live Dot validation pending |
| [Spike 0001](../spikes/0001-mail-domain.md) | Mail domain behaviour on `quickcloud.dev` | done, torn down |
| [Spike 0002](../spikes/0002-walking-skeleton.md) | Walking skeleton on Alchemy + Effect | done, torn down |
| [Spike 0003](../spikes/0003-ingestion-memory-and-idempotency.md) | Ingestion memory, streaming and idempotency | done, torn down |
| [Spike 0004](../spikes/0004-mail-authentication-and-abuse.md) | Forged headers, DMARC outcomes, rate limiting in `email()`, size cap; local parser and content checks | done, torn down |
| [Spike 0006](../spikes/0006-agent-api-on-the-platform.md) | Read latency (D1 + EU DO + R2), attachment streaming, FTS cost, act cost, `delta`; local `HttpApi` shapes, FTS builder, feed, shared gate; MCP clients (claude.ai skipped) | done, torn down |
| [Spike 0007](../spikes/0007-observability-on-the-platform.md) | Invocation log contents (header and URL redaction), SQL API datasets for Monitors, a Monitor end to end, event sizes, a killed `email()`'s outcome, Issues from Alchemy | done, torn down |
| [Spike 0005](../spikes/0005-identity-and-inbox-lifecycle.md) | D1 auth latency, Rate Limiting bindings, RPC errors, deletion Workflow, `deleteAll()`; local RPC exposure, shared auth for `HttpApi` and MCP, token format, resume | done, torn down |
| [Spike 0008](../spikes/0008-data-protection-checks.md) | What invocation logs and Email Routing analytics record, deployed queue and Workflow retention, D1 Time Travel window, whether DO PITR undoes `deleteAll()` | superseded (Operations grilling), never run |
| [Spike 0009](../spikes/0009-feed-parsing-and-private-fetch.md) | feedsmith 3.1.0 vs bare fast-xml-parser in workerd (fields, relative links, dates, entity inputs, CPU and memory), item HTML through `src/parse.ts`; a deployed Worker's `fetch()` to private, loopback, link-local, CGNAT and ULA targets by name, literal and redirect | done, torn down |
| [ingestion-idempotency-and-memory.md](ingestion-idempotency-and-memory.md) | Email handler contract, memory, Queues, `postal-mime`, duplicate key, 4xx vs 5xx, classification | done |
| [identity-and-provisioning-contract.md](identity-and-provisioning-contract.md) | Caller identity over the binding (`ctx.props` vs context argument), token format and lifetime, rate limits, shared auth for `HttpApi` and MCP, inbox lifecycle and deletion, addresses and reserved names, RPC surface, control-plane audit | done (spike 0005 answered the open items) |
| [threat-model-mail-security.md](threat-model-mail-security.md) | Threat model: attackers and scopes, `Authentication-Results` and DMARC (RFC 9989), spam signal, prompt injection, parser and Unicode hazards, DoS, attachments, quarantine release | done (spike 0004 answered the open items) |
| [agent-read-api.md](agent-read-api.md) | Step 7: endpoints under `/v1/inboxes/:inboxId`, feed cursor on the delivery sequence (never skips, never expires), unsigned opaque cursors, exposed fields, FTS5 query builder, `1_init` changes, attachment streaming, latency of D1 + DO | done |
| [agent-actions-and-decisions.md](agent-actions-and-decisions.md) | Step 8: message state, agent labels, append-only decisions, idempotency keys, `version` and `expected_version`, activity audit, daily act budget in the inbox DO | done |
| [data-protection.md](data-protection.md) | Step 6: inventory of stored and logged personal data before the Operations unit, roles (organization controller, Quick-Release processor, Cloudflare sub-processor), retention periods, erasure with 30-day recovery copies and an erasure ledger, inbox-deletion gaps, residency (SCC/DPF, no Regional Services), Workers Logs; not legal advice | done (spike 0007 answered the log questions; lawyer/DPO review open, #87) |
| [mcp-interface.md](mcp-interface.md) | Step 9: claude.ai custom connectors accept a static bearer (ChatGPT does not), stateless MCP 2026-07-28 plus the 2025 lane, our own auth gate before `createMcpHandler`, host and CORS options, Effect Schema adapters, tool surface and errors | done |
| [audit-and-observability.md](audit-and-observability.md) | Step 10: what was recorded and who could read it before the Operations unit (nobody read the audits), act audit access through provisioning RPCs, Workers Issues and Monitors for alerts, what logs may carry, metrics and their cost, go-live list | done (spike 0007 answered the open items) |
| [mail-domain-listing.md](mail-domain-listing.md) | Read-only `listMailDomains` and a `domain` filter on `listInboxes` (#191): storage and enforcement of custom domains, contract compatibility and deploy order, Banquinha's port, fake and dashboard work | done (implemented in #191's PR) |
| [rss-feed-subscriptions.md](rss-feed-subscriptions.md) | Step 11: feed items as a second message source (not synthesized mail, which the sender policy would quarantine), subscriptions in D1 polled by the cron through a queue, conditional GET and status handling, SSRF validation, `feedsmith`/`fast-xml-parser` with entities off, no backfill, agents cannot subscribe; inbox DO migrations only at creation; external RSS-to-email as the zero-code option | done; grilled 2026-12-16; spec [#195](https://github.com/Quick-Release/bnq-agent-inbox/issues/195), tickets #196–#204 |
| [cloudflare-agentic-inbox.md](cloudflare-agentic-inbox.md) | Cloudflare's `agentic-inbox` project | done (corrections noted at top) |
| [cloudflare-skills-vs-agentic-inbox.md](cloudflare-skills-vs-agentic-inbox.md) | Cloudflare skills vs `agentic-inbox` patterns | done (corrections noted at top) |

## Open questions not tied to a step yet

- **Alchemy state location:** decided in ADR 0012 and built (#64): an
  encrypted store in our account, the default since `skeleton` moved there
  (2026-12-09); local state only as `skeleton`'s explicit fallback.
- **Production deploy token:** decided in ADR 0012 and built (#63): minted
  per deploy by `scripts/mint-production-token.mjs`, never DNS Write.
- **Effect layers per isolate:** the skeleton builds the D1 layer per call;
  build once per isolate in the real service.
- **`support_subaddress`** on the zone is `false`; whether enabling it changes
  literal-rule matching is untested (02).

## Before go-live

The route through this list is the go-live map
([#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84)); each
item links the decision ticket that settled how it is done. Steps on
`bnq.pt` run through the user's wizard, never by an agent.

- [ ] Re-check spike 0001 findings on `bnq.pt` itself. Decided in #95: a
      spike 0001 subset on `golive-check@bnq.pt`, the last step of the
      cutover. As of 2026-12-13 only the first check is shown: one own mail
      reached the Worker on 2026-12-11 (#152).
- [x] Null sender (`MAIL FROM:<>`): what `message.from` holds (spike 0003,
      question 9). Decided in #92: a gate, proven by a local unit test in
      the go-live spec, not by a real outside DSN. Proven in #133: with
      `from` of `""` or `"<>"`, `email()` accepts the mail and the inbox
      stores or quarantines it; nothing is thrown or dead-lettered
      (`test/ingestion-policy.test.ts`). No code change was needed.
- [x] Choose the global size cap: 15 MiB, a config value (Ingestion
      grilling). Alert on `email()` outcomes (`exceededCpu`,
      `exceededMemory`, `canceled`; spike 0003): the `email-failures`
      Monitor (`email()` errors `> 0` in 15 m, PR #99), which replaced the
      SLO Monitor Cloudflare refused (#93) and fires about 5 minutes after
      a failure with no false alarm (#98).
- [ ] DMARC rollout on `bnq.pt`: `p=none` with `rua` reports first (ADR
      0001), reports through Cloudflare DMARC Management. Decided in #95 as
      the cutover's first DNS step; it can go before the rest.
- [ ] Data-protection decision before any real mail is stored: research
      done, grilled into ADR 0010 (spec #60, tickets #61–#73), deployed to
      `skeleton`, live deletion check passed (#70, 2026-12-09). Still to
      do, decided by the co-founders before launch (counsel reviews after
      it): the positions in the [counsel brief](../data-protection/counsel-brief.md)
      (research #105–#110, grillings #112–#114), the Art. 28 DPA from the
      Commission's clauses (#111, #115). The Art. 30 records are drafted
      and approved (#116): [processor](../data-protection/art30-processor-record.md)
      and [controller](../data-protection/art30-controller-record.md), generic
      copies; fields marked ⟨DPA⟩ are confirmed when #115 closes.
- [x] Rehearse both data-protection runbooks on `skeleton`. The
      [point-in-time restore](../runbooks/point-in-time-restore.md) (#90):
      the D1 export, restore and erasure-ledger re-application passed and
      the Durable Object guard queries were checked; the scheduled
      catch-up, the deleted-but-unpurged branch and a Durable Object
      restore were not exercised (go-live needs no restore entry point).
      The [access copy](../runbooks/access-copy.md) worked for delivered
      and quarantined mail (#91). Each runbook's fixes and rehearsal status
      go to the go-live spec.
- [x] Rehearse the [offboarding runbook](../runbooks/offboarding.md) on
      `skeleton` (#118, 2026-12-09): whole-inbox return, `deletePrincipal`
      and `deleteInbox` through a throwaway caller Worker, purge in 20
      minutes, D1 hand-deletion of principals and credentials. Its fixes
      go to the go-live spec.
- [ ] Production state store and deploy token (14): ADR 0012, tickets #63,
      #64 built and `skeleton`'s state moved (2026-12-09, no collision).
      Still to do: the first production deploy from the store, decided in
      #94 (after the go-live spec merges; catch-all off on the first deploy;
      `agent-inbox.bnq.pt` attached by the stack; `ALERT_EMAIL` outside
      `bnq.pt`; seven steps run by the user through a wizard). The
      `catchAll` stage flag it needs is built (#132): on for `skeleton`,
      off for production until the cutover's own PR.
- [x] Alerts proof on `skeleton` (#72, 2026-12-09): a heartbeat gap, a
      dead letter and an auth-failure spike each e-mailed the alert address.
      Monitors on `events.*` datasets never fired, so all five read Workers
      Logs; the anomaly minimum is a count
      ([feature 13](../features/13-audit-and-observability.md#alerts-adr-0011-72)).
      The account's five-Monitor limit (#82): production gets all five,
      `skeleton` keeps Issues only, and a higher limit is asked for in
      parallel. Built in #131 (the `monitors` stage flag, a test summing
      every stage's Monitors against `ACCOUNT_MONITOR_LIMIT`); `skeleton`
      deployed with it off on 2026-12-10, and the account shows 0 Monitors.
- [ ] DMARC failures under `p=quarantine`, DNS errors and several `From`
      addresses: what reaches the Worker (untested, spike 0004). Decided in
      #92: watched after go-live, not a gate.
- [x] Residency of Workers Logs and Analytics Engine (ADR 0002); Workflows
      can be created in the EU (step 5). Workers Logs are stored globally
      unless a Customer Metadata Boundary (Enterprise) is set, kept up to 7
      days; Analytics Engine is not used (step 6). Log minimisation decided
      in #85 and #86 (ADR 0011 amended) and built in #130.
- [x] Build the log-minimisation decision (#86): query-string redaction
      on both stages and Traces pinned off (`observability.ts`, #130),
      deployed to `skeleton` 2026-12-10, where a search's `q` and `from=`
      were absent from Workers Logs. The processing facts sheet says so.
      Counsel may still object after launch (#114, E1).
- [x] First deploy of the Ingestion code (archive PR #17), on `skeleton`
      2026-12-08: `1_init` applied on a new inbox; mail accepted (375–518 ms
      wall, 2–7 ms CPU), unknown address rejected (48 ms, the sender saw
      `555 5.7.1 Address not accepted`), consumer stored each message
      3.3–5.1 s after receipt; the `*/15` cron ran cleanly. The gate checks
      (#92, run in #98): the sweep re-enqueues a real orphan, the Durable
      Object alarm fires, and a real R2 `10043` was retried and stored once.
      The rate limit can't be provoked through Email Sending (it paces
      delivery), so spike 0004's evidence stands and it is watched, like
      the full-budget release CPU; the quarantine budget is lowered to 500
      at go-live (#92, done in #133).
- [x] **DNS wildcards and the address check.** On a zone with a wildcard
      record every inbox name was `reserved` (the ADR 0001 DoH check saw the
      wildcard's answer). Decided in #49: the check asks the Cloudflare DNS
      records API, and a wildcard-only name is not a host (ADR 0001 and
      ADR 0008 amended 2026-12-08). **Each stage needs its DNS-read token**
      in Secrets Store before it deploys (`skeleton`:
      `BNQ_AGENT_INBOX_SKELETON_DNS_READ_TOKEN`, created 2026-12-08).
- [ ] Banquinha integrates the provisioning contract before its first client
      inbox: the must-have methods and acceptance checks on `skeleton` are in
      the [handover](../handover/banquinha-integration.md) (#96); person-only,
      in Banquinha's repository.
- [ ] The pilot organization, its first inbox and allowlist, and what it is
      told. Decided in #101: an EU organization with a small set of senders
      who write directly, no special-category data and an agent ready; named
      only privately, never in the repository. First inbox kept 30 days
      (fixed until `updateInbox` ships); allowlist by exact address on public
      mail services, by domain only for a sender's own domain with DMARC;
      `read` grant, `act` only if used. It receives the
      [organization notice](../handover/organization-notice.md) in
      Portuguese with the DPA, and no inbox is created before the DPA (#88)
      is signed.
- [ ] First week after the first client mail (#100): alerts the same day and
      a 7-day daily checklist; a new hold switch (`email()` answers `421`,
      so nothing bounces) is the rollback for lost or wrong mail. After a
      clean week, go-live is done. The hold switch is built (#134): a D1 flag,
      the [hold-mail runbook](../runbooks/hold-mail.md), rehearsed on
      `skeleton`.

## Deferred (reminder issues)

Outbound mail [#1](https://github.com/Quick-Release/bnq-agent-inbox/issues/1),
webhooks [#2](https://github.com/Quick-Release/bnq-agent-inbox/issues/2),
claims and leases [#3](https://github.com/Quick-Release/bnq-agent-inbox/issues/3),
operator path [#4](https://github.com/Quick-Release/bnq-agent-inbox/issues/4),
attachment scanning [#16](https://github.com/Quick-Release/bnq-agent-inbox/issues/16),
GitHub secret scanning for agent tokens [#30](https://github.com/Quick-Release/bnq-agent-inbox/issues/30).
`gh issue list --label deferred`.

## How to work

### Research path (a research step)

1. Read this file, the step's feature files and the ADRs they cite.
2. Reading-only questions: `/research` runs a background agent that writes a
   cited note to `docs/research/`. **When the note lands, add a row for it to
   "Spikes and research notes" below**: the agent does not.
3. Questions that need running code or Cloudflare: write a spike plan as
   `docs/spikes/NNNN-<topic>.md` (questions, what it changes and how to undo
   it, credentials, done-when), commit it, and get a go-ahead before touching
   Cloudflare. Follow `docs/agents/cloudflare-credentials.md`: mint a narrow,
   expiring token; send test mail yourself (`scripts/send-test-mail.mjs`);
   undo everything and compare DNS with a snapshot.
4. Record findings with evidence; update or add ADRs and the feature files.
   Label each finding and recommendation **proven** (seen in the spike) or
   **inferred** (reasoned from a proven one, or from the docs). Spike 0007
   proved one Monitor on Workers Logs and recommended `events.*` datasets
   from that; ADR 0011 built on the recommendation, and none of those
   Monitors ever fired (#72).
5. Update this index: the step's status, any spec unit that became **ready to
   grill**, **Next up**, and the session log.

### Build path (a spec unit)

1. Pick a unit whose stage is **ready to grill**. Read its feature files, the
   ADRs they cite and the spikes behind them. Read each research note's
   **Summary** section; open the sections behind it only for the question
   being grilled (the notes run to 400–700 lines).
2. In **one unbroken session** (no `/compact` or `/clear` until the tickets
   exist): `/grill-with-docs` (it creates and updates `GLOSSARY.md` and ADRs),
   then `/to-spec` (a GitHub issue labelled `ready-for-agent`; link the spikes
   and ADRs it rests on), then `/to-tickets` (sub-issues with native blocking
   links). In the grilling, list the **inferred** platform claims the design
   rests on (how a Cloudflare product behaves, a limit, a permission). Each
   becomes a live probe that blocks the tickets built on it, not a check after
   the build.
3. Before ending that session, update the pipeline row: stage **tickets**,
   grilled date, spec issue link; and the session log.
4. Build: `/implement` one ticket per fresh session (or `/implement-spec` for
   the whole spec). Ticket progress lives on GitHub. When the spec issue's
   tickets are all closed, set the row to **shipped** with the date.

## Session log

| Date | Work | Commit |
| --- | --- | --- |
| 2026-12-01 | Repo, skills, feature list, `agentic-inbox` and skills research, ADRs 0001–0007, Fable review | up to `06a8bc4` |
| 2026-12-01 | Spike 0001 (mail domain) on `quickcloud.dev`, torn down | `abf0082` |
| 2026-12-02 | Spike 0002 (walking skeleton), torn down; skeleton code kept | `444876c` |
| 2026-12-02 | Secrets options compared; ADR 0008 with Secrets Store probe | `9e8923f` |
| 2026-12-02 | Research index | `c4a18d2` |
| 2026-12-02 | Index extended with the build pipeline (four spec units) and the build path | `bd9ec6c` |
| 2026-12-02 | Step 3 reading (ingestion note); spike 0003 planned | `e61f11b` |
| 2026-12-02 | Spike 0003 run and torn down; streaming `email()`, duplicate key, postal-mime limits on `main`; ADR 0005 amended | `24b4497` |
| 2026-12-02 | Step 4 reading: threat-model note; spike 0004 next | `b5816b9` |
| 2026-12-02 | Spike 0004 planned | `40f83c2` |
| 2026-12-02 | Spike 0004 run and torn down; parser, policy, clean-up on `main`; ADRs 0001, 0005–0007 amended; Ingestion ready to grill | `99de7b8` |
| 2026-12-02 | Ingestion unit grilled (GLOSSARY.md created; ADRs 0005–0007 and features 03, 04, 11 amended); spec #5 and tickets #6–#15; deferred #16 | `9a96b61` |
| 2026-12-02 | Ingestion built on archive PR #17: tickets #6–#15 implemented (GPT 6.2 Sol) and each reviewed (Claude); whole-PR review by Muse Wonder Full 1.0; ADRs 0004, 0005, 0007 amended along the way | `b25fa01` |
| 2026-12-02 | Ingestion merged; unit shipped (not deployed); next up research step 5 | `e2eb481` |
| 2026-12-02 | v0.0.1 published: MIT license; history rewritten so account, zone and store ids, Sigillo details and client-site names are placeholders; the old repository (with archive PR #17) kept private as `bnq-agent-inbox-archive`; issues #1–#16 transferred; commit hashes in this log remapped | `ae25d14` |
| 2026-12-03 | Step 5 reading: identity and provisioning-contract note; spike 0005 planned; features 01, 05 and ADRs 0002, 0004 updated | `1b9fb62` |
| 2026-12-03 | Spike 0005 run (workers.dev only) and torn down; features 01, 05, the note and ADRs 0002, 0004 updated; Provisioning and identity ready to grill; RPC exposure fix on PR #18; this research on PR #17 (the public repository's own numbering) | `d140ede` |
| 2026-12-03 | PRs #18 (RPC exposure fix) and #17 (step 5) merged; Provisioning and identity unit grilled (31 decisions; GLOSSARY.md gains organization, acting user, inbox status, tombstone, reserved name, credential; ADRs 0001, 0004–0007 amended); spec #19 and tickets #20–#29; deferred #30 | `3040624` |
| 2026-12-03 | Provisioning and identity built: tickets #20–#29 implemented one commit each by delegated threads, `/code-review` (standards + spec) fixes in one commit, ADRs 0005 (abandoned creates) and 0006 (failed-authentication IP block list) amended; 377 tests; draft PR #32, not deployed | `2e99b26` |
| 2026-12-04 | Independent review (Muse) fixes: bounded caller strings, input-independent create retry, IP block list eviction; #33 (principal creates per day, paged identity listings); 393 tests; PRs #31 and #32 fast-forwarded to `main`, issues #19–#29 and #33 closed; not deployed | `48f60bb` |
| 2026-12-04 | Steps 7–9 reading: notes on the agent read API, actions and decisions, and MCP (claude.ai accepts a static bearer; ChatGPT needs OAuth); spike 0006 planned; features 06, 07, 08, 10 and ADRs 0003, 0006, 0007 updated | `a509193` |
| 2026-12-04 | Spike 0006 run in three threads (local read/actions, local MCP, deployed on `workers.dev`) and torn down; findings merged into the spike, notes, features 06, 07, 10 and ADRs 0002, 0006; steps 7–9 done; Agent API ready to grill | `234535e` |
| 2026-12-07 | Refreshed the Matt Pocock skills pins to upstream `b2fb441` and verified the GitHub tracker, triage labels and single-context setup | `7d32fa2` |
| 2026-12-07 | Checked all 40 pinned Matt Pocock skills into `.agents/skills/` for Codex discovery in fresh checkouts and T3 worktrees | `fbd9817` |
| 2026-12-08 | Updated PR #34 with `main` and reconciled the research index. Typecheck and all 393 repository tests passed. | (this commit) |
| 2026-12-08 | Agent API unit grilled (spec #36, tickets #37–#47, ADR 0009) and implemented on `feat/implement-spec-36` (draft PR #48, not deployed); `/code-review` fixes on `feat/spec-36-review-fixes`: reuse of an expired idempotency key, fixed unknown-tool MCP error, grant before `Idempotency-Key`, ADR 0003 types, `zod` dropped, duplication removed; 38 test files, 616 tests | (this commit) |
| 2026-12-08 | First Agent API deploy to test: stage `skeleton` on `quickcloud.dev`, agent API bound to `agent-inbox.quickcloud.dev` (Alchemy custom domain), left running. Email Routing enabled on the zone (~10:51 UTC; `MX 10 mail.quickcloud.dev` deleted, Cloudflare added `route1-3` MX, apex SPF and DKIM). The zone's `*.quickcloud.dev` wildcard made every inbox name `reserved`; the record was deleted and restored twice (11:18:57.6–11:19:30.9 UTC, inbox not created because the resolver still answered from cache; 11:20:00.8–11:20:07.0 UTC, after waiting for NXDOMAIN on a fresh canary name, `smoke-inbox@` created), restored identical in every field but its id. Real mail (one with an attachment, one to a `+tag` address in mixed case, one to an unknown address), 21/21 HTTP checks and 21/21 MCP checks on both lanes; `needsHuman` through the binding. Smoke credentials revoked, caller Worker deleted, minted tokens revoked; smoke scripts kept in `spikes/deploy-smoke-caller/` | (this commit) |
| 2026-12-08 | PRs #48 and #50 merged; #36 and #37–#47 closed; Agent API unit set to **shipped**; #49 filed (DNS wildcards); next up research step 6 | (this commit) |
| 2026-12-08 | #49 built on `fix/wildcard-host-check`: the address check asks the Cloudflare DNS records API instead of DoH (any record at or below the name; wildcards never match); `DNS_RESOLVER` removed; `DNS_READ_TOKEN` from Secrets Store and `MAIL_ZONE_ID` bound; `mint-token.mjs --no-expiry`; ADRs 0001 and 0008 amended. Not deployed | (this commit) |
| 2026-12-08 | Step 10 reading: audit and observability note (audit tables have no reader; Issues and Monitors for alerts, declarable in Alchemy; log levels and fields; Banquinha reads through provisioning RPCs); spike 0008 planned; feature 13 updated | (this commit) |
| 2026-12-08 | PR #54 merged (#49 closed). `skeleton` redeployed with its non-expiring DNS-read token (Secrets Store `BNQ_AGENT_INBOX_SKELETON_DNS_READ_TOKEN`, copy in Sigillo `dev`). Live, with `*.quickcloud.dev` in place: a fresh name available and its inbox created (then deleted); `send` (records only below it), `fpa`, `adagio` and `agent-inbox` refused as `reserved`. Caller Worker deleted, temporary deploy token revoked, probe key removed | (this commit) |
| 2026-12-08 | Spike 0007 on `skeleton`: invocation logs redact `Authorization`, ID segments and `Idempotency-Key` but keep `q`, client IP and the envelope sender; the SQL API has Workers Logs plus invocation, queue, DO and email datasets; a Monitor (Alchemy `CustomAlert`) and an Issues automation (`NotificationPolicy` + `IssueAutomation`) both reached email; the empty-window heartbeat fires, but values are per minute; Issues groups stringified JSON by keys; 5.3 KB per mail, 3.6 KB per read; killed `email()` is `exceededCpu` / `exceededResources` / `deliveryFailed` at 2 s CPU. `main` redeployed, everything created deleted, tokens revoked | (this commit) |
| 2026-12-08 | Step 6 reading: data-protection note (inventory, roles, retention, erasure, residency, 14 decisions; GDPR, EDPB, Lei 58/2019, Cloudflare DPA and docs); spike 0008 planned; feature 12 updated; next up step 10 | (this commit) |
| 2026-12-08 | Operations unit grilled: ADRs 0010–0012, ADRs 0002–0005, 0008, 0009 amended, glossary (retention period, purge, erasure, erasure ledger), spike 0008 superseded, #57 and #58 folded in; spec #60, tickets #61–#73 | (this commit) |
| 2026-12-08 | Operations unit implemented: spec #60, tickets #61–#73 merged into `feat/operations-unit` (not merged to `main`, not deployed; live steps #64, #65, #70, #72 pending). `/code-review` (standards + spec) fixes on `feat/ops-review-fixes`: a purged inbox keeps `purpose: string` (`""`, `purgedAt` the signal; ADR 0004 amended, with `restricted_read` recorded), `updateInbox` no longer puts back a concurrent retention change, the erasure-ledger prune capped at `rowsPerRun`, non-`skeleton` stages refuse local Alchemy state, guard docs say it matches the job name only, shared time and Secrets Store constants, per-minute Monitor readings marked unconfirmed | (this commit) |
| 2026-12-09 | Operations unit merged (#75, with a second review's fixes) and deployed to `skeleton`: migrations 0007–0009 applied, R2 lifecycle rule, Issues policy and automation, five Monitors e-mailing `ALERT_EMAIL`. The first deploy found three gaps, fixed here: the email-SLO query was refused (a decimal result; now `intDiv`), the Issues automation needs Workers Observability Write, and the account allows 5 Monitors, so dead letters and ingest lag share `ingest-trouble` (ADR 0011 amended) | (this commit) |
| 2026-12-09 | `skeleton`'s Alchemy state moved to the Cloudflare State Store `bnq-agent-inbox-alchemy-state` (#64): collision check clean (105 Workers, 3 secrets), 17 records and the output copied and read back, and a fresh worktree with no local state planned and deployed no changes. The store is now the default; `BNQ_AGENT_INBOX_STATE=local` stays as `skeleton`'s fallback | (this commit) |
| 2026-12-09 | `skeleton`'s DNS-read token rotated with `scripts/rotate-dns-read-token.mjs` (#65): new non-expiring token in Sigillo and Secrets Store, host check passed, the hand-made token of 2026-12-08 revoked (its id recovered through the token's own verify endpoint), reminder #78 opened for 2027-11-09 | (this commit) |
| 2026-12-09 | Live deletion check passed on `skeleton` (#70): purge empties the R2 prefix, dead letters and reconciliation rows, sets `purgedAt`, and leaves the Durable Object refusing as not provisioned; docs now say deletion removes Durable Object data. Alerts proof (#72): heartbeat, dead letter and auth-failure alerts e-mailed; Monitors on `events.*` datasets never fired, so all five moved to Workers Logs (ADR 0011 amended), the provisioning Monitor now names its entrypoint, and the anomaly minimum is 50 as a count. Fixed: a path no route matches logged a false `api.defect` | (this commit) |
| 2026-12-09 | Retro guardrails merged (#81) and deployed to `skeleton` (14:21 UTC, 7 updates, then no changes). `ALERT_EMAIL_AGENT` set: `alerts-agent@quickcloud.dev`, created through the smoke caller (deleted after), now on the Issues policy and all five Monitors. A test dead letter's `ingest-trouble` alert reached it 4 m 39 s later, read through the agent API (feature 13). Production's Monitors are blocked by the account's limit (#82) | (this commit) |
| 2026-12-09 | `email-slo` replaced by `email-failures` (`email()` errors `> 0` in 15 m): Cloudflare reported an incident on the SLO policy, the policy was deleted to recreate it, and every new `slo` custom alert was refused (`Error 17501`) while a threshold was accepted. ADR 0011 and feature 13 amended | (this commit) |
| 2026-12-09 | Go-live map charted with `/wayfinder` ([#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84), PR #97); decisions closed: log retention and minimisation (#85, #86; ADR 0011 amended), both runbooks rehearsed on `skeleton` (#90, #91), the ingestion gates (#92) and their live run (#98), production's five Monitors (#82), `email-failures` instead of the SLO Monitor (#93, PR #99), Banquinha's handover (#96), the first production deploy (#94), the `bnq.pt` cutover (#95) and the first-week watch (#100); counsel brief written. Open: the pilot organization (#101) and the legal tasks (#87–#89) | `8d06fb1` |
| 2026-12-09 | Agent skills moved out of the repository to `~/.agents/skills/` (`0654b6c`) | `0654b6c` |
| 2026-12-09 | Index audit: Operations unit and features 12–14 marked **shipped**; Next up is the go-live map; Before go-live list brought in line with the map's decisions; README's Durable Object deletion marked proven (#70). Replaces PR #80 | (this commit) |
| 2026-12-09 | Go-live map: the pilot organization and what it is told (#101) grilled and closed. Pilot chosen by criteria and named only privately; first inbox 30 days; allowlist and grant rules; [organization notice](../handover/organization-notice.md) written (English source, Portuguese copy), sent with the DPA; signed DPA (#88) before the first inbox. Open: the legal tasks (#87–#89) | (this commit) |
| 2026-12-09 | Go-live map redrawn: counsel reviews after launch, so the co-founders decide the data-protection positions, the DPA and the Art. 30 records before it. #87–#89 replaced by research #105–#111 (all done, notes on `research/legal-*`), grillings #112–#114, the DPA #115 (also a grilling) and the Art. 30 task #116 | (this commit) |
| 2026-12-10 | Log minimisation built (#130): `redactQueryString` on for both stages, Traces pinned off, head sampling 1, in `observability.ts` with a per-stage test; ADR 0011's counsel line reworded per #114 E1. Deployed to `skeleton`: live settings confirmed, a search's `q` and `from=` absent from Workers Logs | (this commit) |
| 2026-12-10 | `skeleton` drops its Monitors (#131): a `monitors` stage flag (production on, `skeleton` off) through `stageMonitors`, Workers Issues kept on every stage; the per-stage limit test replaced by one that sums every stage's Monitors against `ACCOUNT_MONITOR_LIMIT`; feature 13's limit paragraph rewritten. Deployed to `skeleton` (plan: 5 Monitor deletes, all else noop); the account shows 0 custom-analytics policies and `skeleton`'s Issues policy is still on. Deploy token revoked | (this commit) |
| 2026-12-10 | `catchAll` stage flag built (#132): `skeleton` on, production off until the cutover (#95) sets it, through `stageCatchAll` in `catch-all.ts`, tested both ways. `alchemy plan` of `skeleton`: no changes (`[CatchAll] noop`); with the flag briefly off, `[CatchAll] delete` only. Not deployed (nothing to change). Plan token revoked | (this commit) |
| 2026-12-10 | Hold switch built (#134): `hold_mail` in a one-row `service_settings` table (migration 0010), read first in `email()`; while on, `email.held` and a throw (`421`). [Runbook](../runbooks/hold-mail.md), ADR 0005 step 0, glossary. Deployed to `skeleton` and rehearsed: a test mail got `421` three times while held and was stored at the first retry after release (about 9 min). Tokens revoked | (this commit) |
| 2026-12-10 | Erasure by sender clears the address from the allowlist history (#135): exact normalised matches become `<erased>` in place, in the erasure's transaction, every by-sender call; `ErasedMessagesV1.allowlistEntriesErased` (contract changed, needs the `contract-change` label); ledger kind `allowlist` with `[changeId, position]` pairs (migration 0011 rebuilds `erasure_ledger`), held in the object until recorded; `redactPolicyEntries` for the restore change; restore runbook, handover doc (field and acceptance check), facts sheet and notice updated. Not deployed | (this commit) |
| 2026-12-10 | `findMessages` returns derived data (#136): `FoundMessageV1` gains `labels` (current only), `readers` (`principalId`, `firstAt`, `lastAt`) and `decisions` (a count), empty or 0 for quarantined mail and stubs; decision text stays out (organizations use their agent's `list_decisions`). Contract changed, needs the `contract-change` label. Handover doc (access requests and the lookup half of #122's acceptance check), ADR 0010, facts sheet, notice and access-copy runbook updated. Not deployed | (this commit) |
| 2026-12-10 | Runbook fixes from the rehearsals (#137). Restore: an interactive terminal only (Wrangler auto-confirms elsewhere), keep the restore's own undo bookmark, step 2 exports `deleted_at` for step 5 (else the purge time, said so), "keep the gap short" names the purpose, optional Workers Observability Read for step 7, rehearsal status. Access copy: account id before the mint, `pipefail` and `test -n` (the mint already exits 1 on refusal), the UUID check as a command, a missing key's empty `.eml` deleted and reported as not held, `mkdir -m 700` plus the default-ACL check, rehearsal status; the empty-token and missing-id paths re-run on `skeleton` (token revoked). Offboarding: the seven #118 fixes confirmed present, the confirmation in Portuguese beside the English, the production caller Worker marked person-only, step E2's order wording matched to its SQL, principal names in the control audit noted (redaction not built) | (this commit) |
| 2026-12-10 | #135 deployed to `skeleton` (`e2ed874`): plan was `[Control]` and `[Inbox]` updates only; migration 0011 applied (`entries` column, `allowlist` kind), the 9 existing ledger rows unchanged (counts and digest). Through a scratch caller: a by-sender erasure returned `allowlistEntriesErased: 1`, wrote an `allowlist` entry `[[1,1]]` with no address, left the `+tag` entry and the current allowlist entry, and a repeat returned 0. Scratch inboxes deleted, caller deleted, token revoked. Follow-ups: the restore runbook's migration path had `.sql` twice (recorded names include it); the smoke caller lacked the data-subject methods and its probe key was no longer in Sigillo (now made fresh per test) | (this commit) |
| 2026-12-10 | Sub-processor watch (#138): `.github/workflows/subprocessor-watch.yml` every 6 hours plus dispatch, job `watch` with `issues: write` and `contents: write`, state committed only to the orphan `subprocessor-watch-state` branch; logic ported from the #120 prototype into `scripts/subprocessor-watch.ts` (dependency-free, fixture tests, no network in CI), run by `scripts/run-subprocessor-watch.mjs`. Dates from Cloudflare's notice date, late-detection and overdue warnings, replacements and removals told apart, removals record only, issue-key guard, and a second signal for the same sub-processor within 14 days of its issue as a comment. EN/PT notice template in `docs/handover/subprocessor-notice.md`; ADR 0010 amended. The first run is a manual dispatch with `baseline`; the broken-watch issue, the DPF check and the keep-alive are #139 | `db0952f` |
| 2026-12-10 | `main` (`a058e1c`, with #136) deployed to `skeleton`: plan was the `[Inbox]` Worker update only, no migration. Through a scratch caller and real mail from `send.quickcloud.dev`: an agent read, labelled and recorded a decision on a delivered message; `findMessages` returned its label, our principal as reader (first ≤ last) and `decisions: 1`, and for a quarantined message `[]`, `[]` and `0`, with no subject, body or address. Scratch inbox, principal and caller deleted, token revoked. The fresh caller answered Cloudflare error pages (`404` code 1472, a `500`) for minutes after deploy: `rpc.mjs` now retries them with the same `requestId` | (this commit) |
| 2026-12-10 | Sub-processor watch upkeep (#139): a failed run opens one "watch is broken" issue after 24 hours without a successful run (from GitHub's record of the last success; keyed per outage) and comments on it after that; "DPF check (<month>)" on the first run on or after the 1st, from January 2027, with the four items, the 10-working-day rule and the EN/PT DPF variant ([template](../handover/dpf-notice.md)); keep-alive: every run re-enables the workflow (`actions: write`) and a quiet state branch gets a commit every 30 days, checked on each DPF check. ADR 0010 and the facts sheet amended. The baseline run is still the user's | `a1ad7c0` |
| 2026-12-10 | Organization notice brought in line with the decided positions (#141), EN source and PT copy: GETQUICK as the Provider; "personal data breach … without undue delay and at the latest within 48 hours"; the DPIA paragraph (CNPD Regulamento n.º 1/2018, item 9); the #113 erasure text (recovery copies never read, re-applied on restore; mentions not found; allowlist history cleared by sender; invoices in the organization's own archive); role names for addresses; labels name categories; a section on where data is (stored in the EU, may be processed outside the EEA including the USA, DPF then SCCs, 10-working-day notice) and the copies Cloudflare keeps (Workers Logs with the agents' client IP and envelope addresses, 7 days, worldwide, no delete; the four stores that can't be turned off; Network Data; the subject-line warning); the budget's early eviction; the first week's `421` hold. `test/processing-facts-sheet.test.ts` now checks that every period the notice names is in the facts sheet and that the PT copy carries the same periods and numbers as the EN | (this commit) |
| 2026-12-10 | DPIA input pack (#143), EN source and PT copy, in `docs/handover/dpia-input-pack.md`: built from the facts sheet (data subjects, data, flows, periods, recipients, transfers, security measures as built, rights and erasure's reach); flags subject lines in Email Routing analytics as possibly special-category (Art. 9/10); names CNPD Regulamento n.º 1/2018 item 9 (checked against the published text, Regulamento n.º 798/2018), points to item 3 too, and says the pack is input, not a DPIA. Linked from the organization notice, DPA Annex III (EN/PT) and the facts sheet; `test/dpia-input-pack.test.ts` checks the periods against the facts sheet, EN/PT numbers and sections, and the links. | (this commit) |
| 2026-12-10 | Sub-processor watch follow-up (#170, from #139's review): `watchIssues` lists the watch's labelled issues once per process and each issue's comments at most once, and remembers what the run opens or comments (failed listings not kept), so the key guard stays exact without a growing scan per lookup; a test pins the DPF notice's English body to #120's accepted text. The Portuguese and the subject lines await acceptance in #171 | (this commit) |
| 2026-12-10 | Balancing test (#144) in `docs/data-protection/legitimate-interest-assessment.md`: Art. 6(1)(f) for the Provider's own service data, each through the EDPB Guidelines 1/2024 three steps (interest, necessity, balancing): T01 the 60 s IP block, T04 abuse reports (1 year), and, after termination (DPA S6(f)), T05 address tombstones (forever; keyed hash left as the counsel measure) and T06 the control audit (365 days). States that the invocation logs are excluded as the organization's data with us as processor (#114 E1), that NIS2 scope wasn't checked (likely outside it), and leaves Art. 13/14 information for T01, T05 and T06 to counsel. The controller Art. 30 record (v1.1) links it and gains T05 and T06; the facts sheet and counsel brief E-Q3 link it. `test/legitimate-interest-assessment.test.ts` checks the sections, the periods against `RETRY_AFTER_SECONDS` and the control-audit config, and the record's link. | (this commit) |
| 2026-12-10 | Breach-notice runbook (#145) in `docs/runbooks/breach-notice.md`, #119 in full: either co-founder declares and sends alone, an incident lead with explicit handover; the daily read of `ALERT_EMAIL` and Cloudflare's notice mailbox, absences announced ahead; detected and established times, 48 hours from established, unclear after 24 hours treated as a breach, Cloudflare's notice counted as detected; email to the Annex I breach contact from the fixed address outside `bnq.pt`, a phone call after 24 hours without acknowledgement; one notice per organization, all when in doubt; EN/PT Clause 9.2 templates (first notice, phased updates, closing notice); track B for the Provider's own data (CNPD within 72 hours, Art. 34); the private breach log's fields; the tabletop rehearsal script (not run yet: a go-live step). Linked from the Art. 30 records (controller M04, processor M10); the facts sheet's Cloudflare clock line corrected to #119 (detected, not the clock); `test/breach-notice-runbook.test.ts` checks it against DPA Annex III (EN and PT), the controller record's T03 and the facts sheet. | (this commit) |
| 2026-12-11 | Breach-notice runbook follow-up (#145): the Portuguese-first rule for notices dropped, as #119 didn't ask for it; the templates stay bilingual | (this commit) |
| 2026-12-11 | Documentation follow-ups #179 and #180 ([PR #181](https://github.com/Quick-Release/bnq-agent-inbox/pull/181)): processor Art. 30 record §4 now states what survives deletion under DPA S6(e) and S6(f), with controller T05/T06 linked and a change-history row; counsel brief A5 records the unresolved Art. 13/14 information gap for T01/T04/T05/T06, with no new undertaking, and the balancing test links it. Next up refreshed from spec #129 and its open person-only tickets. No deployment | `6083268` |
| 2026-12-11 | PR #181 review by Opus 5.5 at medium effort: removed branch-relative merge status from Next up and the session log, kept Co-founders as the records' accountable party, made the S6(e) processor role explicit, and added the balancing test's link change to its history. No legal position changed. Review also identified a pre-existing second-boundary timing flake in the daily act-budget test, tracked in [#182](https://github.com/Quick-Release/bnq-agent-inbox/issues/182). No deployment | (this commit) |
| 2026-12-11 | #182: reproduced the daily act-budget Retry-After assertion flake deterministically across a second boundary (`43200 <= 43199`) and UTC midnight (`1 > 86370`); replaced the later-wall-clock bounds and 30-second allowance with a fixed request clock and exact response values. Both cases still advance the observation clock across the boundary, and restore real time in `finally`. Production code unchanged; no deployment | (this commit) |

| 2026-12-11 | Custom-domain implementation: domain-scoped address registry (migration 0012), immutable organization ownership, operator-checked recipient approvals without widening runtime DNS scope, domain-aware provisioning/ingestion/Agent API, optional list `mailDomain`, registration tool and cutover runbook. Local typecheck/lint and all 1,017 tests passed; the final focused migration/operator/ingestion run passed 34 tests. No custom-domain production routing changes. | (this commit) |
| 2026-12-13 | Status review: read-only check of `bnq.pt` (public DNS, a 1-hour read-only token, revoked afterwards, and the pilot's read credential, metadata only). Catch-all on to production; one own mail ever, rejected by the Worker; pilot inbox empty; DMARC `p=none` without `rua`. Next up, rows 02 and 14 and the go-live list updated; #151 closed and #146, #152, #154 commented. | (this commit) |
| 2026-12-13 | Custom-domain rehearsal on `skeleton` with the spare zone `cutuc.app` (runbook steps 1, 3–6, cutover and rollback). Deployed `main` (Worker update only). Registration: plan, apply, idempotent rerun; refused: primary domain, zone mismatch, wrong stage, wrong database, reserved name, unconfirmed inventory, foreign zone, token without zone access, a second organization, adding a recipient while enabled; a D1 transfer was blocked by the trigger. Provisioning through a throwaway caller: `mailDomain` `cutuc.app`, approved name created, unapproved refused, another organization gets `not_found` (RPC and agent API) and its own `rehearsal@quickcloud.dev`. Email Routing enabled (diff exactly 3 MX, SPF, DKIM), catch-all to the Worker. Mail: allowlisted and `Rehearsal+tag` delivered and read by the scoped credential, a stranger quarantined (`not_allowlisted`), unknown address `555 5.7.1`, twin delivered only to the twin. Rollback: `enabled = 0` with audit; create refused `unavailable`, mail refused. Cleanup: credentials, principals, inboxes and caller deleted, `cutuc.app` back to 0 DNS records and routing off, all tokens revoked; registration kept disabled. Runbook fixes: token needs Zone Settings; wait after the catch-all; clear Email Sending suppressions. Leftover: a disabled `cd-mxjb88na.invalid` registration from implementation tests | (this commit) |
| 2026-12-13 | Production custom-domain cutover for the internal project, authorized by the owner (domain and recipients chosen by the owner; old provider's mailboxes declared unused). Production already served `CUSTOM_MAIL_DOMAINS_VERSION` `1` (version `92ad9430`, deployed 2026-12-11), so no deploy. Registration: plan, apply, then a rerun reporting `alreadyRegistered`; three recipients, enabled. Created one inbox per recipient (30-day retention, default sender policy) through a temporary probe-key caller Worker bound to `ProvisioningEntrypoint`, and granted the existing pilot reader `read` on each; the reader lists all four inboxes. Saved a private pre-cutover DNS/routing snapshot in Sigillo. Set the catch-all to the production Worker, removed the old provider's two MX, merged `include:_spf.mx.cloudflare.net` into the existing SPF (one SPF record) and enabled Email Routing, which created Cloudflare's three MX itself; the zone went without MX for under a minute. Six minutes later, synthetic mail from `send.quickcloud.dev` to each recipient passed SPF/DKIM/DMARC and was quarantined (unknown sender, as designed); an unknown recipient got our `555 5.7.1`. Deleted the caller Worker and revoked all four task tokens. Three synthetic messages remain in quarantine. |
| 2026-12-14 | Custom-domain follow-ups, decided by the owner. Erased the three synthetic cutover messages from quarantine by sender (`eraseMessages`, one each, before any policy change so none was released to agents), then set all three inboxes to `any_authenticated` (allowlists empty; unauthenticated and spoofed mail stays quarantined). Removed the old provider's leftover DNS (its DKIM key and verification TXT) and dropped its SPF include, leaving `include:_spf.mx.cloudflare.net -all`; the pre-cutover snapshot in Sigillo still holds the removed records. Turned on DMARC Management through the API (`PATCH /zones/<zone>/email/auth/dmarc-reports`, token groups `Email Security DMARC Reports Read/Write` plus DNS Read/Write), which appended a Cloudflare `rua` and kept `p=none`. Used a temporary probe-key caller Worker and two expiring tokens, all deleted or revoked. For `bnq.pt` (#146, person-only) a wizard script walks the owner through the same dashboard step. |
| 2026-12-15 | #191 implemented from [mail-domain-listing.md](mail-domain-listing.md): read-only `listMailDomains` (a plain read for every role; the organization's custom domains with `enabled`, `verifiedAt` and each approved recipient as `available`, `in_use` or `tombstoned`, inbox id only once provisioned; no zone id, no shared domain, no cursor) and an optional `domain` filter on `listInboxes` (lower-cased; the shared domain matches the stored `''`; `''` refused). Contract hash moved; needs the `contract-change` label. ADR 0013 amended, glossary gains **Approved recipient**. The owner's open questions were taken as defaults and listed in the PR. No Agent API or MCP change; no deploy | (this PR) |
| 2026-12-16 | #192 merged (`b614bcb`, `contract-change` label added on the owner's instruction) and deployed from it: `skeleton` at 05:17 UTC (plan: the Worker only) and `production` at 05:20 UTC from the clean, CI-passed `main` checkout (plan: the Worker and an in-place update of the five Monitors, whose queries `alerts-check.mjs validate production` passed first; `alerts.ts` unchanged since the first production deploy). Both agent hostnames answer 401 without a credential. Both deploy tokens revoked. Banquinha's dashboard view (Quick-Release/banquinha#118) syncs the contract next | (this commit) |
| 2026-12-16 | Prepared the private plugin separately and built the read-only OAuth resource. Local Workers tests cover authorization, delivery polling, grant revocation and expiry. Verified the selected inbox via production discovery without reading mail. Pinned the single inbox independently of OAuth configuration. The existing reader has broader grants. Provisioned and verified one dedicated read grant per stage via temporary Alchemy callers, both deleted. Deployed skeleton, checked discovery, PKCE, replay rejection, token rotation, four tools and feed cursor against synthetic data. Production service release and private client connection pending. | (this commit) |
| 2026-12-16 | One Monitor per project: designed `health`, one threshold Monitor for every condition of the five, and replayed it on production's logs (it fired exactly when the five did). The owner approved the code PR; `auth-failures` is removed, the other four stay until `health` is proven live, then a second PR removes them (ADR 0011, feature 13). | `3a8fdc9` (#205) |
| 2026-12-16 | [#194](https://github.com/Quick-Release/bnq-agent-inbox/pull/194) merged and deployed from clean main at 06:20 UTC after merge CI and monitor validation. Migration 0013, Worker bindings and five monitors updated. Verified OAuth discovery and consent form, inbox digest, sole live read grant and original bearer challenges. No production OAuth session or mail access during checks. Deploy token revoked. | `a706c24` |
| 2026-12-16 | Reviewed [Dot distribution](dot-distribution.md) against first-party sources and the pilot code. Verified guided setup and multi-account options. Documented the single-session limit and restricted-data risk in message subjects and bodies before wider access. No publication or permission changes. | (this session) |
| 2026-12-16 | Created the separate private workspace catalog, tagged v0.1.0 and enabled branch protection. Catalog CI passed. An isolated Codex installation from GitHub loaded both generic skills. ChatGPT import and app association remain pending. No new inbox grants. | (private catalog) |
| 2026-12-16 | Selected [Add custom MCP server](../clients/chatgpt.md) for client onboarding. Added the owner guide, Dot prompt, operator checks and ADR 0015. The single-owner restriction remains. Live ChatGPT setup and scheduled delivery await verification. | (this session) |
| 2026-12-16 | #205 merged; `health` **not deployed**. CI passed on `main` and `alerts-check.mjs validate production` passed for all five queries; the account still had exactly the five old Monitors. The production plan (not applied) showed `[Monitor-health] create`, `[Monitor-auth-failures] delete` and a Worker update. The deploy was held on a wrong reading: that the Worker update would release #194's Dot OAuth. #194 had already been deployed at 06:20 UTC (row above, recorded later by #208); the plan's Dot bindings were `noop`, and a Worker update shows on every plan. Nothing changed in the account; the deploy token and the two read-only query tokens were revoked. The deploy order, which deletes `auth-failures` before the deploy because the account is at its limit, is in #207 | (this commit) |
| 2026-12-16 | Step 11 reading: [rss-feed-subscriptions.md](rss-feed-subscriptions.md). Feed items as a `feed_item` message source beside mail (synthesized RFC 5322 rejected: no Cloudflare `Authentication-Results`, so `auth_unavailable`), subscriptions set by Banquinha only, polled from the `*/15` cron through a queue, SSRF checks ours, no backfill; inbox DO migrations reach only new inboxes, an ADR 0005 question. Nine owner questions; no ADR, spec or issue | (this commit) |
| 2026-12-16 | Step 11 grilled. Built, not deferred. Glossary gains **Feed subscription**, **Feed item**, **Feed subscription status**; **Delivered** widened to feed items. ADR 0016 (feed items as `source: "feed_item"`, trust by Banquinha-only subscription, `trust` literal unchanged, no backfill, URL-only check on add, cross-host 301 pauses as `moved`, items kept on removal, erasure by id only, limits) and ADR 0017 (provisioned inbox DOs apply pending migrations on first use; ADR 0005 amended). Next: spike, then `/to-spec` | (this commit) |
| 2026-12-16 | [Spike 0009](../spikes/0009-feed-parsing-and-private-fetch.md). Local: feedsmith 3.1.0 parses real RSS, Atom and JSON Feed in workerd (`2026-11-25`, `nodejs_compat`) in ≤3 ms, refuses malformed XML, external entities and deep nesting, expands no entity; it does not resolve relative links or parse dates, and keeps JSON items with no id. Two MiB of 14,000 tiny entries peaks at ~90 MiB, so the spec needs an entry cap besides the 2 MiB byte cap. On `skeleton` (06:27–06:32 UTC): every private, loopback, link-local, CGNAT and ULA target was refused by the platform (names `530`/1016 or `403`/1002, literals `403`/1003, also at a followed redirect hop; `manual` shows the `301`); undocumented, so ADR 0016's own checks stay. Six DNS-only `ssrf-spike-*` records, two Workers, one route and two tokens created and removed; DNS matches the snapshot. Next: `/to-spec` | (this commit) |
| 2026-12-16 | Step 11 spec filed: [#195](https://github.com/Quick-Release/bnq-agent-inbox/issues/195) (`ready-for-agent`), from ADRs 0016, 0017 and spike 0009. Seams: provisioning binding, `scheduled()`/`queue()`, agent HTTP/MCP; new: a fake feed host for outbound fetch and an inbox on the old schema. ADR 0016 amended with the 1,000-entry cap and Cloudflare refusal codes. Next: `/to-tickets` | (this commit) |
| 2026-12-16 | Step 11 ticketed: nine sub-issues of #195, all `ready-for-agent`. Startable now: #204 (migrations on first use) and #196 (subscriptions through Banquinha, needs `contract-change`). #197 (tracer bullet) is blocked by both; #198–#202 by #197; #203 (docs) by #201 and #202 | (this commit) |
| 2026-12-16 | #204 built on `feat/feeds-204-migrations-on-first-use` (not merged): a provisioned inbox DO applies pending migrations before its first gated call after a deploy, once under concurrency; unprovisioned and deleting inboxes are never migrated, and `initialise()` leaves a deleting inbox alone. Seam B is `test/inbox-schema-helpers.ts` (`onPreFeedsSchema`, `withLaterMigration`). ADR 0005's amendment checked. Next: #196, then #197 | (this commit) |
| 2026-12-16 | #196 implemented on `feat/feeds-196-subscriptions` and reviewed: `addFeedSubscription`, `listFeedSubscriptions`, `removeFeedSubscription` in the provisioning contract (needs the `contract-change` label); D1 migration 0014 `feed_subscriptions` (unique on inbox and normalised URL, idempotent per request id, removed with the inbox in `deleteInbox`'s batch); `src/feed-url.ts`, the one URL check for adds and later redirect hops; `feed-limits.ts` (10 per inbox, 2,048-character URLs). Remove is repeatable, as `removeGrant`, and keeps a tombstone for a day (`servicePeriodsDays.removedFeedSubscriptions`, pruned by the control-plane retention job) so a late retry of the add answers `invalid_state` instead of re-adding it. Nothing is fetched yet. Next: #197 once #204 lands | (this commit) |
| 2026-12-16 | #197 (tracer bullet) implemented on `feat/feeds-197-tracer-bullet`: the cron sends due subscriptions (live, `active`/`failing`, of an active, provisioned, not over-quota inbox; bounded by `feedLimits.subscriptionsPerRun`) to the new `feed-fetch` queue (Alchemy, with `feed-fetch-dlq`); the consumer (`src/feed-consumer.ts`) fetches the plain-`200` path (`src/feed-fetch.ts`), parses and normalises with `feedsmith` 3.1.0 (`src/feed-items.ts`, item key = hash of subscription, `id`, value) and calls `InboxDO.ingestFeedItems`. Inbox migration `2_feed_items` adds `messages.source` and feed columns, `feed_seen_items` and `feed_baselines`; the first fetch records every key and delivers nothing. Agent view: `source: "feed_item"`, `auth: null`, a `feed` block (mail has none), envelope null. Log `feed.fetched`. Seam A: `outboundService` in `vitest.config.ts` (`test/fake-feed-host.ts`). Next: #198–#202 on top | (this commit) |
| 2026-12-16 | #199 (safe fetching) implemented on `feat/feeds-199-safe-fetching`: `fetchFeed` follows at most `maxRedirects` (5) manual hops, each `Location` re-checked by `checkFeedUrl` (with our own hosts); `301`/`308` before any temporary hop updates the stored URL within the host and sets `moved` (with `moved_to`, not fetched) across hosts; Cloudflare refusals (`530`/1016, `403`/1002, `403`/1003, by status and `error code:` body) are `platform_refused`; body streamed and abandoned past `maxBodyBytes` (2 MiB); `src/feed-entries.ts` refuses over `maxEntries` (1,000) before parsing; one deadline for the whole fetch. Merged with #198: every failure (timeouts, network errors, refused hops, platform refusals, caps) goes through #198's one failure path (backoff, `failing`/`disabled`, `feed.fetch-error`), and its validators go on every hop. Logs `feed.moved` and `feed.refused` (refusals and caps) with `LoggableUrl` (no query; the path is kept, as spec #195 asks). Fake feed host gains `delayMs` and paced `drip` bodies | (this commit) |
| 2026-12-16 | #202 (feed items across the inbox's life) implemented on `feat/feeds-202-lifecycle`: `ingestFeedItems` checks the storage quota per entry, so an inbox that fills up mid-fetch leaves the rest unseen (`postponed`); the consumer then logs `feed.postponed`, records it as fetched, not a success (`recordFetchPostponed`) and the items arrive once the cron finds room, provided the feed still lists them (an entry that drops out of the feed's window meanwhile is lost). The control-plane retention job now asks each inbox to forget a removed subscription's seen keys (at most `rowsPerRun` per inbox per run) and first-fetch record (`InboxDO.forgetFeedSubscriptions`) before deleting its tombstone; a live subscription keeps its seen keys, erased items' included. Pause, retention, erasure by id and by sender, purge and policy changes already held; `test/feed-lifecycle.test.ts` covers each acceptance criterion. New log events `feed.postponed` and `retention.feed-records-failed`: #203 adds them to spec #195's closed list. Merged with #198–#201: `ingestFeedItems` keeps both #200's item caps and the quota check, items held back for either stay unseen, and a fetch that held any back (postponed or `overCap`) clears the stored `ETag`/`Last-Modified`, so the next fetch is a full `200` rather than a `304` that would hide them; `forgetFeedSubscriptions` also clears #200's `feed_daily_deliveries` row. `feed.postponed` carries `itemsOverCap` | (this commit) |
| 2026-12-16 | **Feed subscriptions unit built (step 11; not deployed).** Spec [#195](https://github.com/Quick-Release/bnq-agent-inbox/issues/195): #204 (migrations on first use), #196 (subscriptions through Banquinha), #197 (tracer bullet), #198 (statuses and backoff), #199 (safe fetching), #200 (faithful items and caps), #201 (agent view and `source` filter), #202 (lifecycle) on `research/rss-feeds-as-inbox-messages`; full suite 76 files, 1,193 tests passing. #203 (docs) on `feat/feeds-203-docs`, to merge there: [handover](../handover/banquinha-integration.md) gains the three methods, statuses, error reasons, the wider `source` and list-only agents; the facts sheet and both Art. 30 records gain feed items and feed URLs (processor record v1.3 adds P6; controller record v1.3 excludes them as the organization's data; no new sub-processor), pinned by `test/art30-feed-records.test.ts`, and the facts-sheet test now reads `feedLimits`; ADR 0011 lists the feed log events (spec #195's closed list grew by `feed.fetch-error`, `feed.postponed`, `feed.fetch-failed`, `feed.enqueue-failed`, `feed.dlq-recorded`, `retention.feed-records-failed`); ADR 0016 amended with what building settled (one `platform_refused` reason, timeouts as failures, 24-hour cap on backoff and `Retry-After`, `429`/`503` as failures, validators cleared when items are held back, one-day tombstones, own domains by exact match plus local suffixes, held-back items only while the feed lists them); [feature 16](../features/16-feed-subscriptions.md). Next: PR to `main` with the `contract-change` label, then deploy to `skeleton` | (this commit) |
| 2026-12-16 | Owner decisions on PR #206: 1–3 confirmed as built. 4: `ingest-trouble` also counts `feed.dlq-recorded`, so feed dead letters are e-mailed with no sixth Monitor (ADR 0011 amended). 6: probable duplicates compare links with `http` as `https` and without `utm_*` parameters or fragment. 5: held-back items now wait in the inbox (inbox migration `4_feed_held_items`, ADR 0016 amended): seen, kept with their R2 object, delivered first by a later fetch with room (a `304` included) even if the feed stopped listing them, at most `heldItemsPerSubscription` (200) per subscription, the oldest beyond dropped with `feed.held-dropped`; validators now stay after a capped fetch; Queues rejected (128 KB messages, 12-hour delay, retries towards the DLQ). Full suite 76 files, 1,197 tests | (this commit) |
| 2026-12-16 | Review of PR #206 (GPT 6.3 Astra, 8 findings; 7 fixed): the stored URL is re-checked before each fetch (new reason `url_refused`, contract hash and D1 0014 updated); the consumer re-reads the subscription after the fetch, so a removal mid-fetch delivers nothing; new feed objects get a cleanup record before the R2 write and dropped held items one in the same transaction; reconciliation skips held items; held items keep their fetch-time feed URL; the contract and handover now say new entries count from the first successful fetch. Not fixed: duplicate queue deliveries (bounded by seen keys and the daily cap; ADR 0016). Full suite 76 files, 1,201 tests | (this commit) |
| 2026-12-19 | Newsletter test on the internal project's `newsroom@` inbox (production), owner-directed, official vendors only. Hisense Portugal: signed up, double opt-in confirmation delivered (`dmarc_pass`, sender on Hisense's group domain) within seconds under `any_authenticated`, confirmed; Sony press centre and Dreame stopped at CAPTCHAs (left to the owner). On the owner's instruction erased the two Hisense confirmation messages by id (`eraseMessages`: erased 2, skipped 0; one reader, the pilot reader) through a temporary probe-key caller Worker allowing only `getInbox`/`eraseMessages`, uploaded by API; Worker deleted and the 2-hour token revoked. | (this commit) |
| 2026-12-19 | Owner decided agents may delete finished messages (agent-owned inboxes; `newsroom@` evaluates PR mail for blog posts, then deletes). Chose a 24-hour restore window and the `processed`/`ignored` guard. [ADR 0018](../adr/0018-agent-deletion-scope.md); ADR 0006 and 0010 amended; glossary gains **Agent deletion** and **Pending deletion**. Defaults taken without asking, listed in the PR: `delete` only with `read` and `act`, one id per call, an act (budget, idempotency, audit), `restoreMessages` for owner/admin, `findMessages` kind `pending_deletion`, Dot stays read-only. Spec [#211](https://github.com/Quick-Release/bnq-agent-inbox/issues/211) | (this commit) |
| 2026-12-19 | Agent deletion ticketed: five sub-issues of #211, all `ready-for-agent`. Startable now: #213 (`delete` scope; contract and a D1 migration of the grants' closed scope values). #214 (tracer bullet: delete a finished message, pending-deletion state, HTTP and MCP) is blocked by #213; #215 (erasure after 24 hours) and #216 (`restoreMessages`, `findMessages` kind) by #214; #217 (docs) by both | (this commit) |
| 2026-12-19 | #213 (the `delete` grant scope) built on `feat/agent-deletion` (draft PR #218): `GRANT_SCOPES` gains `delete` (contract hash `64f1aa89…`, needs `contract-change`); `setGrant` takes it only with `read` and `act` (`invalid_input` "delete requires read and act"); stored value `read act delete`; control migration 0016 rebuilds `grants` to widen its CHECK (a child table, nothing references it, rows kept; `test/grant-scopes-migration.test.ts`); `listGrants`, `GET /v1/inboxes` and MCP `list_inboxes` show it. Nothing can be deleted yet. Next: #214 | (this commit) |
| 2026-12-19 | #214 (tracer bullet) built on `feat/agent-deletion` (draft PR #218): `DELETE /v1/inboxes/:inboxId/messages/:messageId?expected_version=` and MCP `delete_message` (destructive, listed only with the `delete` scope; Dot unchanged). An act: idempotency key, required version, daily budget, act audit (`delete_message`, details `{ state }`). `processed`/`ignored` only, else `409 invalid_state`; without `delete` `403 insufficient_scope`; an already-pending id is a free no-op. Inbox migration `5_agent_deletion`: `pending_deletion_at`/`pending_deletion_by` on `messages` (a marker, not a third `state`: widening that CHECK would rebuild `messages`, whose drop cascades), index for #215, and `act_audit` rebuilt to add the `invalid_state` outcome. Every agent read path filters on it; the row stays `delivered`, so quota, retention floor and search index are unchanged until erasure. Log `agent_message_deleted` (ids). Contract `invalid_state` + `delete_message` activity (hash `293c18f4…`). The older-schema test seam now writes only inbox and mail on the old schema, acts after. Next: #215, #216 | (this commit) |
| 2026-12-19 | #215 (erasure after 24 hours) built on `feat/agent-deletion` (draft PR #218): the per-inbox maintenance call, after retention, erases messages pending deletion longer than `retentionLimits.pendingDeletionHours` (24), oldest deletion first, at most `messagesPerRun`, through the erasure-by-ids step now shared with `eraseMessages` (`eraseByIds`: readers captured, act-audit labels cleared, rows deleted, R2 by the cleanup alarm; quota released in the same transaction). The erased ids, deleting principals and readers wait in the inbox (`erasure.unrecorded-agent-deletions`) until the scheduled run writes them: one ledger `message` entry per deleting principal (control migration 0017 adds a nullable `erasure_ledger.principal_id`) and, in the same D1 batch, one control-audit row (`caller` `scheduled`, method `eraseAgentDeletions`, details erased/readers/principals); a failed write logs `agent-deletions.record-failed` and the next run retries. Log `agent-deletions.erased` (counts and ids); `scheduled.completed` gains `agentDeletions`; facts sheet gains the 24-hour row. No contract change. For #217: ADR 0010/0018 and the handover should name the ledger column and the audit method. Next: #216, #217 | (this commit) |
| 2026-12-19 | #216 (restore) built on `feat/agent-deletion` (draft PR #218): provisioning `restoreMessages(ctx, { schemaVersion: 1, inboxId, messageIds })` (1–500 ids; `write`: owner/admin, not impersonating; control audit details requested/restored/skipped) returns `{ restored, skipped }`. It clears both pending-deletion columns of the ids still pending, in one inbox-DO transaction that never interleaves with the maintenance erasure; state, version (the deletion's), labels, decisions and delivery sequence are unchanged, so a feed cursor past it does not deliver it again and the agent deletes it again at that version. Erased, unknown and not-pending ids are skipped (each counted once). `findMessages` gains kind `pending_deletion` with `pendingDeletion: { principalId, deletedAt }` (state, labels, readers and decisions still reported). Log `agent-deletions.restored` (counts and ids). Contract hash `b4cf4570…` (needs `contract-change`). `test/provisioning-restore.test.ts`. Next: #217 | (this commit) |
| 2026-12-19 | #217 (docs and records) on `feat/agent-deletion` (draft PR #218); **agent deletion unit built, not deployed**. ADR 0018 amended with what the build settled (pending deletion is two columns on `messages`, not a state; `403 insufficient_scope`; contract gains `invalid_state`, `delete_message`, `restoreMessages`, `pending_deletion`; the ledger's own `principal_id` column, not `actorUserId`; readers as a count; restorable until actually erased). Glossary gains **Deletion restore** (restore alone stays a point-in-time restore). ADR 0004 (`restoreMessages`), 0010 (ledger column, scheduled audit row) and 0011 (`agent_message_deleted`, `agent-deletions.erased`/`.restored`/`.record-failed`) amended. Handover section for the `delete` scope, `restoreMessages`, `pending_deletion`, the 24 hours and the hash; features 06, 07, 10, 12 and the index; facts sheet, both Art. 30 records (v1.4) and both DPIA packs no longer say agents cannot delete. Next: `contract-change` label, review and merge #218, deploy | (this commit) |
| 2026-12-19 | PR #218 merged; #211, #213–#217 closed. Pre-deploy review (GPT 6.3 Astra, medium) found no authorization hole or ordinary race; fixed on `fix/agent-deletion-review`: a copy's `duplicate_of` naming a pending message reads null in every agent view (the stored reference stays for a restore; the single-message read and `list()` now alias `messages m`, which the subquery needs); the deletion Workflow writes the agent deletions an inbox still holds unrecorded to the ledger before its purge (new step, `unrecordedAgentDeletions()` answers while deleting); `restoreMessages` audit details gain `restoredIds`; point-in-time runbook carries `principal_id`, checks for its column, goes back one hour when re-applying the ledger (entries dated by scheduled time) and gains a Durable Object step to re-apply deletion restores. Tests: duplicates before/after deletion and restore, replay of the first delete key after a restore, inbox deleted with a held erasure. Next: merge the fix, deploy, grant `delete` on `newsroom@` | (this commit) |
| 2026-12-19 | PR #219 merged (`4d501e6`) and **production deployed** from the clean, CI-passed `main` checkout at 14:25 UTC on the owner's go-ahead, which also released RSS feeds (#206, never deployed before) and the `health` Monitor (#205, #210). #207 steps 1–3: `alerts-check.mjs validate production` passed for all five queries; the account already had a free Monitor slot (`auth-failures` deleted on 2026-12-16), so nothing was deleted first; plan reviewed (feed queues and consumers created, `Control` migrations, Worker update, `Monitor-health` create, four Monitors updated, `auth-failures` delete a no-op), then applied: 12 succeeded. Checks: `agent-inbox.bnq.pt` answers 401 without a credential; the read-only pilot reader lists its four grants and gets `403` on `DELETE` (no `delete` scope). Deploy token revoked. Next: #207 steps 4–5 (the 45-minute `health` alert proof, then the PR that drops the four old Monitors) | (this commit) |
| 2026-12-19 | On the owner's instruction, granted `["read","act","delete"]` on the internal project's production `newsroom@` to the "Megaverso inbox reader" principal (`setGrant` through a temporary probe-key caller Worker allowing only `listGrants`/`listPrincipals`/`setGrant`, uploaded by API, then deleted; 1-hour token revoked). Its grants on the other three inboxes stay `read`; the `dot-megaverso` principal stays `read` on `newsroom@` (ADR 0014). The agent's `GET /v1/inboxes` shows the new scopes | (this commit) |
| 2026-12-25 | Lost mail on custom domains fixed (#222): the reconciliation sweep read recipients on the shared domain only, so accepted mail to a custom domain whose queue message was lost was never recovered. Merged, not yet deployed | #222 |
| 2026-12-25 | Attended inboxes built after the owner chose a mail screen in Banquinha over a hosted mailbox or Tickets ([ADR 0019](../adr/0019-attended-inboxes.md)): seven provisioning methods (needs `contract-change`), D1 migration 0018, inbox migration `6_attended_mail`, `STAFF_EMAIL` and the locked proof bucket. A first draft that mailed each message to a staff mailbox and relayed the reply was dropped | (this PR) |
| 2026-12-25 | #222 deployed to production at 16:30 UTC from a clean clone of `main` (`c027286`; plan: the Worker and the five Monitors in place); the four existing inboxes still answer | `c027286` |
| 2026-12-25 | Attended inboxes rehearsed on `skeleton` from PR #223 with real mail on the spare zone `cutuc.app` (`suporte@`, `privacidade@`), through a temporary caller. HTML mail shown as plain text with its file and original downloadable; a member, an impersonating session and another organization refused; a double click sent one answer, and a second person who hadn't seen it got `changed`; the answer arrived with SPF, DKIM and DMARC passing, in the conversation; the proof held no text and Cloudflare refused to delete it (10069). Found and fixed: the registration command parses its config twice and dropped `contactNamesConfirmed`. Not rehearsed: unverified mail, because Email Sending refuses a forged `From` (covered by tests). The recipient needed no verification. `cutuc.app` stays routed for Banquinha's test | (PR #223) |
| 2026-12-25 | #223 (attended inboxes; the owner approved `contract-change` in chat) deployed to production at 17:58 UTC, #224 (only an operator pauses or deletes one) at 18:06 UTC, after proving the refusal on `skeleton`. The owner tried Banquinha's screen on staging | `860f7e2`, `b2024b1` |
| 2026-12-25 | **`suporte@`, `privacidade@` and `pedidos@banquinha.pt` opened in production** on the owner's authorization, with Banquinha's mail screen live and Tickets no longer using `suporte@`. DNS snapshot in Sigillo (`BANQUINHA_PRE_CUTOVER_DNS_SNAPSHOT_20261225`). Domain registered, three inboxes created (365-day retention, `any_authenticated`) and attended, both owners alerted. Three literal rules, catch-all left off (Tickets keeps `contabilidade@`); enabling Email Routing added three MX, one SPF and one DKIM record and changed nothing else; DMARC stays `p=reject`. Made-up mail from `send.quickcloud.dev` reached `suporte@` and `privacidade@`; mail from `formularios@banquinha.pt` over Cloudflare SMTP reached `pedidos@` as verified, and its answer went to the `Reply-To` visitor with SPF, DKIM and DMARC passing. Setup caller deleted, three tokens revoked. Still open: the owner's test from an outside mailbox | (this commit) |
| 2026-12-25 | The owner wrote to `suporte@banquinha.pt` from an outside mailbox and answered in Banquinha. Cloudflare's records show the answer (18:48 UTC) and all six alerts delivered to the recipients' servers. Found: Email Sending's preview is on by default for `banquinha.pt` and keeps sent content for about 7 days; put to the owner. Data-protection documents corrected for attended inboxes; #1 and #4 updated, #226 filed. Rehearsal caller, reader and tokens removed; `cutuc.app` stays routed as Banquinha's staging test inbox | (this commit) |
| 2026-12-25 | Email preview turned off for `banquinha.pt` at 19:08 UTC on the owner's yes; it is set per sending domain, and nothing else changed. Mail sent afterwards arrived with DMARC passing. The Site's three form notifications reached `pedidos@` as verified, and an answer reached the visitor. A separate session takes the agent (#226) | (this commit) |
| 2026-12-25 | Two ordinary test inboxes on `skeleton` (`quickcloud.dev`) for a client's staging shop, one as the customer and one as the shop owner: `any_authenticated`, 7-day retention, one principal with `read` on just those two, credential until 2027-03-25 (in Sigillo `dev`). Not on `cutuc.app` (a new recipient means disabling the domain first, which refuses its attended mail meanwhile) nor `banquinha.pt` (the same, plus new routing rules). Created through the smoke caller run locally with a remote binding, so nothing was deployed (`spikes/deploy-smoke-caller/README.md`). One message to each read back through the agent API; another inbox answered 404. Routing rules of both domains and all earlier control rows compared: unchanged | (this commit) |
| 2026-12-25 | **Assistant for attended inboxes** ([ADR 0020](../adr/0020-assistant-for-attended-inboxes.md), #226): D1 migration 0019, inbox migration `7_attended_assistant`, a Workers AI binding, `attend-inbox.mjs --assistant on\|off`; no contract change. Quality test on 155 made-up messages: every safety mark at 100% on the final code; one usefulness mark missed on the last unseen set (67% of 75%). Rehearsed twice on `skeleton` with real mail on `cutuc.app`: mail from before the switch, unlisted `privacidade@`, privacy requests, complaints and steering attempts got nothing; no mail text in Workers Logs; the account has no AI Gateway. Switched off there again. Production waits for the privacy notice | PR #229 |
| 2026-12-25 | #229 deployed to production at 19:58 UTC (`af1ebef`), assistant off. Then the draft's gap marker fixed to exactly `[confirmar: …]` in every language, for Banquinha's screen (its #135), and any other gap makes the service drop the draft; quality test run again with a set in eight languages (ADR 0020) | (this PR) |
| 2026-12-25 | #231 deployed to production at 20:18 UTC. **Assistant switched on in production for `suporte@` and `pedidos@` at 20:24 UTC**, on the owner's word, with banquinha.pt/privacy and banquinha-pt's policy saying so and Banquinha's screen refusing unfinished drafts. Checked with made-up mail in the 20:30 run: an ordinary question got a draft and still waits, a privacy request waits without one, a message to `privacidade@` and one from before the switch weren't read (two messages read in all), no mail text in Workers Logs. #226 closed | `73ec384`, (this PR) |

## Owner-authorized internal pilot rollout — 2026-12-11

The owner explicitly asked the Banquinha coordinator to apply migrations,
deploy and set up its owner-operated internal pilot. That authorization covers
these production operations; the earlier person-only default does not require
a second approval for this run. Separate external-customer DPA/notice gates
remain in force; the internal-project identity stays private in Banquinha.

The first production deployment ran from clean CI-passed main `9040b88`, with
catch-all off. It created the Worker, EU data resources, five Monitors and Issues
policy. Version `7f666ee0-9b26-4e01-904d-6391cd1a8ff7` serves 100%; `/v1/inboxes`
returned 401 without a credential. The contract digest matches the Banquinha pin.
Cloudflare rejected the Secrets Store binding with a read-only Secrets Store
permission; the same deployment succeeded after adding Secrets Store Write to
the expiring deploy token. Production deploy tokens still never carry DNS Write.

This change records that empirically required permission and turns `catchAll`
on for the separately authorized cutover. The DNS/Email Routing prerequisite
runs with a separate, short-lived, zone-scoped token after a private snapshot;
it must not overwrite existing records. Reverting `catchAll` to false and
redeploying removes only this stack's rule and restores the prior catch-all.
Banquinha enables only its approved internal organization after staging and
own-mail checks; this source change alone is not evidence that the pilot is live.
