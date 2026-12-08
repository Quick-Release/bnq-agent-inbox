# 0012 — Operator deploys with per-deploy tokens; Alchemy state in our account

**Status:** accepted (Operations unit grilling, 2026-12-08).

## Context

Alchemy state lived on one machine (`localState()`), so a second operator or
CI could not deploy, and a lost disk would orphan every resource. The house
rule is that agents and operators never hold a long-lived Cloudflare token
(`docs/agents/cloudflare-credentials.md`); Banquinha deploys from a manually
triggered GitHub workflow with a long-lived token in GitHub secrets. The
production zone `bnq.pt` also holds client-site DNS.

## Decision

- **CI checks, never deploys.** Every push and pull request runs install,
  typecheck, tests and the contract-file hash check (ADR 0004), with no
  Cloudflare credential.
- **Operators deploy from a workstation**, with a token minted for that
  deploy (hours, not days) from a per-stage script that lists the stage's
  permissions. Production deploys only from a clean `main` at a commit whose
  CI passed; `alchemy.run.ts` refuses otherwise.
- **No DNS Write in any production deploy token.** If the agent API's custom
  domain on `bnq.pt` needs it, that one domain is attached outside the stack,
  as zone Email Routing already is (ADR 0003).
- **State lives in `Cloudflare.state()`**: encrypted, in our account, under
  its own Worker name (`bnq-agent-inbox-alchemy-state`) so no other project
  shares it (`state-store.ts`); its token and key are in Secrets Store,
  never in the repo.
- **Stages are a table** (`skeleton`, `production`; `stages.ts`, read by
  `alchemy.run.ts`, the tests and the per-stage token scripts): mail
  domain, agent hostname, resource prefix, whether a test sending subdomain
  exists. Zone ids and alert addresses come from Sigillo, not the repo (it is
  public).

## Considered

- **Deploying from CI now** through a protected environment, as Banquinha
  does: needs a long-lived deploy token in GitHub, for one operator. Revisit
  when a second operator or automation deploys; the remote state already
  allows it.
- **Postgres or an HTTP state store:** another service to run, and neither
  encrypts state.
