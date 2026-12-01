# Contributor guidance

Agent-only email inboxes at `<name>@bnq.pt` (Cloudflare Email Workers, D1, Durable Objects, R2, Queues; Alchemy and Effect). No human UI; inboxes are provisioned from Banquinha through a service binding. See `README.md`.

Decisions live in `docs/adr/`; read the relevant ADR before changing an area, and record new decisions there. Features, the deferred list and the research order are in `docs/features/README.md`.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `Quick-Release/bnq-agent-inbox` (via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
