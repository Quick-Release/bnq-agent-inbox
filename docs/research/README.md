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

Either a research step or a spec unit that is ready to grill. Now:

**Step 4, [spike 0004](../spikes/0004-mail-authentication-and-abuse.md) — the
threat-model unknowns.** The reading is done
([research note](threat-model-mail-security.md)) and the spike is planned. Its
local part (questions 1–5) can start now; the deployed part waits for a
go-ahead. It covers, among others:

- whether Cloudflare strips a forged `Authentication-Results: mx.cloudflare.net`
  or `X-CF-SpamH-Score` sent in by the sender;
- what reaches the Worker under `p=quarantine`, with no DMARC record, after DNS
  errors, and with several `From` fields or mailboxes;
- whether the Rate Limiting binding works inside `email()`.

Locally: postal-mime control characters, hidden HTML text, `text_source`, and
the `Authentication-Results` parser and policy rule. Then fold the proposed ADR
changes (0001, 0005, 0006, 0007) into the ADRs. Five open decisions (who
releases quarantine, what happens when the quarantine budget is full, whether
agents see quarantine metadata, alignment for domains with no DMARC record,
ClamAV scanning) go to the Ingestion grilling. When the spike is done, step 4 is
done and **Ingestion** is ready to grill.

## Build pipeline

One row per **spec unit**: the features grilled, specified and ticketed
together. A unit is **ready to grill** when every research step it needs is
done. Ticket status lives on GitHub (the spec issue's sub-issues and blocking
links); this table only links the spec.

Stages: research → **ready to grill** → grilled → spec → tickets → shipped.

| Unit | Features | Needs research steps | Stage | Grilled | Spec issue | Shipped |
| --- | --- | --- | --- | --- | --- | --- |
| Ingestion | 02, 03, 11 | 1 ✓, 2 ✓, 3 ✓, 4 | research | — | — | — |
| Provisioning and identity | 01, 05 | 5 | research | — | — | — |
| Agent API | 06, 07, 08, 10 | 4, 5, 7, 8, 9 | research | — | — | — |
| Operations | 12, 13, 14 | 6, 10 | research | — | — | — |

The skeleton code on `main` (spike 0002) is the starting point for every unit;
specs build on it rather than starting over.

## Research order

| Step | What | Features | Status | Result |
| --- | --- | --- | --- | --- |
| 1 | Mail domain behaviour (apex catch-all, rejects, retries, headers) | 02 | **done** 2026-12-01 | [Spike 0001](../spikes/0001-mail-domain.md); ADRs 0001, 0005 accepted |
| 2 | Walking skeleton on the real stack | 14, 03, 04 | **done** 2026-12-02 | [Spike 0002](../spikes/0002-walking-skeleton.md); ADRs 0002, 0003 accepted, 0004 confirmed |
| — | Runtime secrets (follow-up to step 2) | 14 | **done** 2026-12-02 | [ADR 0008](../adr/0008-runtime-secrets-in-secrets-store.md), verified by probe |
| 3 | Ingestion idempotency and memory: canonical duplicate key, 25 MiB corpus, parser limits, 4xx vs 5xx | 03 | **done** 2026-12-02 | [Research note](ingestion-idempotency-and-memory.md); [spike 0003](../spikes/0003-ingestion-memory-and-idempotency.md); ADR 0005 amended |
| 4 | Threat model, before API design | 11 | **in progress**: reading done 2026-12-02; spike 0004 planned | [Research note](threat-model-mail-security.md) |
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
| 03 | [Email ingestion and parsing](../features/03-email-ingestion.md) | research done (step 3) | Streaming `email()`, duplicate key and parser limits on `main`; size cap value and null sender open |
| 04 | [Storage model](../features/04-storage-model.md) | in progress | Split accepted (ADR 0002); skeleton schemas only; FTS tokenizer, IDs, R2 layout open |
| 05 | [Authentication and authorization](../features/05-auth.md) | not started (step 5) | Model decided (ADR 0006) |
| 06 | [Agent read API](../features/06-agent-read-api.md) | not started | Effect `HttpApi` decided |
| 07 | [Agent actions and decisions](../features/07-agent-actions.md) | not started | Claims deferred (#3) |
| 08 | [New-mail notifications](../features/08-notifications.md) | not started | v1 is a cursor; webhooks deferred (#2) |
| 09 | [Outbound mail](../features/09-outbound-mail.md) | **deferred** (#1) | — |
| 10 | [MCP interface](../features/10-mcp-interface.md) | not started | `createMcpHandler` decided |
| 11 | [Mail security](../features/11-mail-security.md) | in progress (step 4) | Policy decided (ADR 0007); threat model read; spike 0004 and ADR updates next |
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
| [0005](../adr/0005-ingestion-idempotency-and-limits.md) | Ingestion hand-off, duplicate flagging, limits | accepted; amended by spike 0003 (size cap value open) |
| [0006](../adr/0006-agent-identity-and-credentials.md) | Agent principals, grants, opaque expiring tokens | accepted; details in step 5 |
| [0007](../adr/0007-sender-policy-and-untrusted-content.md) | Sender allowlist by default; untrusted content | accepted; details in step 4 |
| [0008](../adr/0008-runtime-secrets-in-secrets-store.md) | Runtime secrets in Secrets Store, bound by reference | accepted, verified by probe |

## Spikes and research notes

| Doc | Topic | Status |
| --- | --- | --- |
| [Spike 0001](../spikes/0001-mail-domain.md) | Mail domain behaviour on `quickcloud.dev` | done, torn down |
| [Spike 0002](../spikes/0002-walking-skeleton.md) | Walking skeleton on Alchemy + Effect | done, torn down |
| [Spike 0003](../spikes/0003-ingestion-memory-and-idempotency.md) | Ingestion memory, streaming and idempotency | done, torn down |
| [Spike 0004](../spikes/0004-mail-authentication-and-abuse.md) | Forged headers, DMARC outcomes, rate limiting in `email()`, size cap; local parser and content checks | planned, waiting for go-ahead |
| [ingestion-idempotency-and-memory.md](ingestion-idempotency-and-memory.md) | Email handler contract, memory, Queues, `postal-mime`, duplicate key, 4xx vs 5xx, classification | done |
| [threat-model-mail-security.md](threat-model-mail-security.md) | Threat model: attackers and scopes, `Authentication-Results` and DMARC (RFC 9989), spam signal, prompt injection, parser and Unicode hazards, DoS, attachments, quarantine release | done (reading); spike items open |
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
- [ ] Null sender (`MAIL FROM:<>`): what `message.from` holds, from a real
      outside DSN (spike 0003, question 9).
- [ ] Choose the global size cap; alert on `email` outcome rates
      (`exceededCpu`, `exceededMemory`, `canceled`) (spike 0003).
- [ ] DMARC rollout on `bnq.pt`: `p=none` with `rua` reports first (ADR 0001).
- [ ] Data-protection decision (step 6) before any real mail is stored.
- [ ] Production state store and deploy token (14).
- [ ] Remove the `fail-consumer` test hook from `src/ingest.ts` (threat-model note).
- [ ] Residency of Workers Logs, Analytics Engine and Workflows state (ADR 0002).

## Deferred (reminder issues)

Outbound mail [#1](https://github.com/Quick-Release/bnq-agent-inbox/issues/1),
webhooks [#2](https://github.com/Quick-Release/bnq-agent-inbox/issues/2),
claims and leases [#3](https://github.com/Quick-Release/bnq-agent-inbox/issues/3),
operator path [#4](https://github.com/Quick-Release/bnq-agent-inbox/issues/4).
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
5. Update this index: the step's status, any spec unit that became **ready to
   grill**, **Next up**, and the session log.

### Build path (a spec unit)

1. Pick a unit whose stage is **ready to grill**. Read its feature files, the
   ADRs they cite and the spikes behind them.
2. In **one unbroken session** (no `/compact` or `/clear` until the tickets
   exist): `/grill-with-docs` (it creates and updates `GLOSSARY.md` and ADRs),
   then `/to-spec` (a GitHub issue labelled `ready-for-agent`; link the spikes
   and ADRs it rests on), then `/to-tickets` (sub-issues with native blocking
   links).
3. Before ending that session, update the pipeline row: stage **tickets**,
   grilled date, spec issue link; and the session log.
4. Build: `/implement` one ticket per fresh session (or `/implement-spec` for
   the whole spec). Ticket progress lives on GitHub. When the spec issue's
   tickets are all closed, set the row to **shipped** with the date.

## Session log

| Date | Work | Commit |
| --- | --- | --- |
| 2026-12-01 | Repo, skills, feature list, `agentic-inbox` and skills research, ADRs 0001–0007, Fable review | up to `f53b450` |
| 2026-12-01 | Spike 0001 (mail domain) on `quickcloud.dev`, torn down | `2ead977` |
| 2026-12-02 | Spike 0002 (walking skeleton), torn down; skeleton code kept | `4237f62` |
| 2026-12-02 | Secrets options compared; ADR 0008 with Secrets Store probe | `eff2cfc` |
| 2026-12-02 | Research index | `4abf946` |
| 2026-12-02 | Index extended with the build pipeline (four spec units) and the build path | `e9d3c52` |
| 2026-12-02 | Step 3 reading (ingestion note); spike 0003 planned | `6b5a653` |
| 2026-12-02 | Spike 0003 run and torn down; streaming `email()`, duplicate key, postal-mime limits on `main`; ADR 0005 amended | `dcd1d33` |
| 2026-12-02 | Step 4 reading: threat-model note; spike 0004 next | `5739759` |
| 2026-12-02 | Spike 0004 planned | (this commit) |
