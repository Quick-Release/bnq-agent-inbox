# Research index

The single place to see where the research stands and what to do next. Start
every research session here; update it at the end of the session (status,
**Next up**, and a line in the session log).

Status legend: **done** · **in progress** · **next** · **not started** ·
**deferred**.

## Next up

**Step 3 — ingestion idempotency and memory (feature 03).** Plan it as
`docs/spikes/0003-…md` first (as spikes 0001 and 0002 were), then run it.
Starting points:

- The skeleton already computes a duplicate key (`src/mime.ts`) and flags
  duplicates in `InboxDO`; a local test covers redelivery with different
  transit headers.
- Self-sent mail cannot create a redelivery: Email Sending rewrites
  `Message-ID` and uses a per-message envelope sender (spike 0002). Use local
  tests and `send_raw` corpora instead.
- `email()` buffers the whole message (`arrayBuffer()`); streaming with
  `FixedLengthStream` and the consumer's memory with a 25 MiB message are the
  open questions. `scripts/send-test-mail.mjs --mime-file` can send large
  corpora (25 MiB total including base64 growth).

## Research order

| Step | What | Features | Status | Result |
| --- | --- | --- | --- | --- |
| 1 | Mail domain behaviour (apex catch-all, rejects, retries, headers) | 02 | **done** 2026-12-01 | [Spike 0001](../spikes/0001-mail-domain.md); ADRs 0001, 0005 accepted |
| 2 | Walking skeleton on the real stack | 14, 03, 04 | **done** 2026-12-02 | [Spike 0002](../spikes/0002-walking-skeleton.md); ADRs 0002, 0003 accepted, 0004 confirmed |
| — | Runtime secrets (follow-up to step 2) | 14 | **done** 2026-12-02 | [ADR 0008](../adr/0008-runtime-secrets-in-secrets-store.md), verified by probe |
| 3 | Ingestion idempotency and memory: canonical duplicate key, 25 MiB corpus, parser limits, 4xx vs 5xx | 03 | **next** | — |
| 4 | Threat model, before API design | 11 | not started | — |
| 5 | Identity and the provisioning contract | 05, 01 | not started | — |
| 6 | Data-protection decision, before any real mail is stored | 12 | not started | — |
| 7 | Agent read API | 06 | not started | — |
| 8 | Agent actions and decisions | 07 | not started | — |
| 9 | MCP interface | 10 | not started | — |
| 10 | Audit log and observability | 13 | not started | — |

## Features

| # | Feature | Status | Where things stand |
| --- | --- | --- | --- |
| 01 | [Inbox provisioning and lifecycle](../features/01-inbox-provisioning.md) | not started (step 5) | Transport decided (ADR 0004); skeleton has `createInbox`, `listMessages`, `searchMessages` |
| 02 | [Email routing to inboxes](../features/02-per-inbox-email-routing.md) | **done** (except DMARC rollout) | ADR 0001 accepted; re-check on `bnq.pt` before go-live |
| 03 | [Email ingestion and parsing](../features/03-email-ingestion.md) | **next** (step 3) | Pipeline works end to end (skeleton); duplicate key and memory open |
| 04 | [Storage model](../features/04-storage-model.md) | in progress | Split accepted (ADR 0002); skeleton schemas only; FTS tokenizer, IDs, R2 layout open |
| 05 | [Authentication and authorization](../features/05-auth.md) | not started (step 5) | Model decided (ADR 0006) |
| 06 | [Agent read API](../features/06-agent-read-api.md) | not started | Effect `HttpApi` decided |
| 07 | [Agent actions and decisions](../features/07-agent-actions.md) | not started | Claims deferred (#3) |
| 08 | [New-mail notifications](../features/08-notifications.md) | not started | v1 is a cursor; webhooks deferred (#2) |
| 09 | [Outbound mail](../features/09-outbound-mail.md) | **deferred** (#1) | — |
| 10 | [MCP interface](../features/10-mcp-interface.md) | not started | `createMcpHandler` decided |
| 11 | [Mail security](../features/11-mail-security.md) | not started (step 4) | Policy decided (ADR 0007); DMARC verdict available in `Authentication-Results` |
| 12 | [Retention, quotas, deletion, data protection](../features/12-retention-and-quotas.md) | not started (step 6) | Secrets Store ready if an encryption key is chosen (ADR 0008) |
| 13 | [Audit log and observability](../features/13-audit-and-observability.md) | not started | Audit split decided (ADR 0002) |
| 14 | [Infrastructure, deployment and CI](../features/14-infrastructure.md) | in progress | Alchemy stack, tests and secrets settled; CI, remote state and production token open |
| 15 | [Operator path](../features/15-operator-path.md) | **deferred** (#4) | — |

## Decisions (ADRs)

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](../adr/0001-catch-all-on-bnq-pt-apex.md) | Apex catch-all on `bnq.pt` to one Worker | accepted, confirmed by spike 0001 |
| [0002](../adr/0002-storage-split-d1-do-r2.md) | D1 control plane, a Durable Object per inbox, R2; EU storage | accepted, confirmed by spike 0002 |
| [0003](../adr/0003-alchemy-and-effect.md) | Alchemy for infrastructure; Effect for HTTP, SQL, schemas | accepted, friction list checked in spike 0002 |
| [0004](../adr/0004-banquinha-service-binding.md) | Banquinha provisions through a service binding | accepted, confirmed by spike 0002 |
| [0005](../adr/0005-ingestion-idempotency-and-limits.md) | Ingestion hand-off, duplicate flagging, limits | accepted for redelivery; memory limits pending step 3 |
| [0006](../adr/0006-agent-identity-and-credentials.md) | Agent principals, grants, opaque expiring tokens | accepted; details in step 5 |
| [0007](../adr/0007-sender-policy-and-untrusted-content.md) | Sender allowlist by default; untrusted content | accepted; details in step 4 |
| [0008](../adr/0008-runtime-secrets-in-secrets-store.md) | Runtime secrets in Secrets Store, bound by reference | accepted, verified by probe |

## Spikes and research notes

| Doc | Topic | Status |
| --- | --- | --- |
| [Spike 0001](../spikes/0001-mail-domain.md) | Mail domain behaviour on `quickcloud.dev` | done, torn down |
| [Spike 0002](../spikes/0002-walking-skeleton.md) | Walking skeleton on Alchemy + Effect | done, torn down |
| [cloudflare-agentic-inbox.md](cloudflare-agentic-inbox.md) | Cloudflare's `agentic-inbox` project | done (corrections noted at top) |
| [cloudflare-skills-vs-agentic-inbox.md](cloudflare-skills-vs-agentic-inbox.md) | Cloudflare skills vs `agentic-inbox` patterns | done (corrections noted at top) |

## Open questions not tied to a step yet

- **Alchemy state location:** local on one machine today. Move to a remote
  store when CI or a second operator deploys (ADR 0008, 14).
- **Production deploy token:** which permissions, where stored; never
  zone-wide DNS edit on `bnq.pt` (14).
- **Effect layers per isolate:** the skeleton builds the D1 layer per call;
  build once per isolate in the real service.
- **`support_subaddress`** on the zone is `false`; whether enabling it changes
  literal-rule matching is untested (02).

## Before go-live

- [ ] Re-check spike 0001 findings on `bnq.pt` itself.
- [ ] DMARC rollout on `bnq.pt`: `p=none` with `rua` reports first (ADR 0001).
- [ ] Data-protection decision (step 6) before any real mail is stored.
- [ ] Production state store and deploy token (14).
- [ ] Residency of Workers Logs, Analytics Engine and Workflows state (ADR 0002).

## Deferred (reminder issues)

Outbound mail [#1](https://github.com/Quick-Release/bnq-agent-inbox/issues/1),
webhooks [#2](https://github.com/Quick-Release/bnq-agent-inbox/issues/2),
claims and leases [#3](https://github.com/Quick-Release/bnq-agent-inbox/issues/3),
operator path [#4](https://github.com/Quick-Release/bnq-agent-inbox/issues/4).
`gh issue list --label deferred`.

## How to run a research step

1. Read this file, the step's feature files and the ADRs they cite.
2. Write the plan as `docs/spikes/NNNN-<topic>.md` (questions, what it changes
   and how to undo it, credentials, done-when), commit it, and get a go-ahead
   before touching Cloudflare.
3. For Cloudflare work, follow `docs/agents/cloudflare-credentials.md`: mint
   a narrow, expiring token; run test mail yourself
   (`scripts/send-test-mail.mjs`); undo everything and compare DNS with a
   snapshot.
4. Record findings with evidence in the spike file; update or add ADRs and the
   feature files.
5. Update this index: the step's status, **Next up**, and the session log.

## Session log

| Date | Work | Commit |
| --- | --- | --- |
| 2026-12-01 | Repo, skills, feature list, `agentic-inbox` and skills research, ADRs 0001–0007, Fable review | up to `f53b450` |
| 2026-12-01 | Spike 0001 (mail domain) on `quickcloud.dev`, torn down | `2ead977` |
| 2026-12-02 | Spike 0002 (walking skeleton), torn down; skeleton code kept | `4237f62` |
| 2026-12-02 | Secrets options compared; ADR 0008 with Secrets Store probe | `eff2cfc` |
| 2026-12-02 | This index | (this commit) |
