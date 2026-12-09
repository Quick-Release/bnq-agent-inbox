# Contributor guidance

Agent-only email inboxes at `<name>@bnq.pt` (Cloudflare Email Workers, D1, Durable Objects, R2, Queues; Alchemy and Effect). No human UI; inboxes are provisioned from Banquinha through a service binding. See `README.md`.

Decisions live in `docs/adr/`; read the relevant ADR before changing an area, and record new decisions there. Features and the deferred list are in `docs/features/README.md`. **Where the work stands (research steps, the build pipeline of spec units, what is next, the session log) is in `docs/research/README.md`: read it at the start of every research or build session and update it at the end.**

## Development

- `npm run typecheck`, `npm run lint` (Biome, `biome.json`) and `npm test` (local Workers tests through `wrangler.test.jsonc`, which is never deployed). A pre-commit hook (`.husky/pre-commit`, installed by `npm ci`) runs lint and typecheck.
- CI (`.github/workflows/ci.yml`, job `check`) runs install, typecheck, the contract-hash check and the tests on every push and pull request, with no secrets; it never deploys (ADR 0012). The production deploy guard (#63) checks, through `gh`, that every check run named `check` on the commit succeeded (`production-guard.ts`, `CI_CHECK_NAME`), so keep that job name and give no job in another workflow the same name.
- Deploy only with Alchemy (`alchemy.run.ts`); it refuses stages it does not know. Zone-wide Email Routing stays outside the stack (ADR 0003).
- Provisioning RPC methods return expected failures as values, not thrown errors (ADR 0004). A PR that changes `src/contract/provisioning.ts` fails the `contract` workflow until a human adds the `contract-change` label.
- Runtime secrets come from Secrets Store, bound by reference; never put a secret value in `alchemy.run.ts` (ADR 0008).

## Secrets and Cloudflare access

Secrets live in Sigillo, project **BNQ Agent Inbox** (`<SIGILLO_PROJECT_ID>`). To get Cloudflare API access, mint a narrow, expiring token with the token manager (`CLOUDFLARE_TOKEN_MANAGER_API_TOKEN`, env `ops`); never use the token manager directly. The one non-expiring token is the runtime DNS-read token of the address check (ADR 0008). Before any Cloudflare work, read `docs/agents/cloudflare-credentials.md`.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `Quick-Release/bnq-agent-inbox` (via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
