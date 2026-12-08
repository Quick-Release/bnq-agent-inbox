# Deploy smoke caller

Smoke tests for a deployed stack (first used for the Agent API test deploy,
2026-12-08; see `docs/features/14-infrastructure.md`). Throwaway: deploy the
caller for a test, delete it afterwards through the API.

- `wrangler.jsonc`, `src/index.ts`: a Worker that stands in for Banquinha on
  the provisioning service binding (ADR 0004). Deploy from this folder with
  `npx --prefix ../.. wrangler deploy --var PROBE_KEY_SHA256:<hex>`; the probe
  key itself lives only in Sigillo `dev` (`AGENT_API_SMOKE_PROBE_KEY`).
- `setup.mjs [localPart]`: inbox (or `INBOX_ID` to reuse one), a read-only and
  a read+act principal with grants, one credential each; tokens go to Sigillo
  `dev` as `AGENT_API_SMOKE_READER_TOKEN` and `AGENT_API_SMOKE_ACTOR_TOKEN`.
- `smoke-http.mjs`, `smoke-mcp.mjs`: the HTTP checks and both MCP lanes, one
  PASS/FAIL line each. Send test mail first (`scripts/send-test-mail.mjs`; the
  HTTP checks expect a message with `pelican` in its body and one with an
  `invoice…` attachment).

Every script runs under `sigillo run -p <project> --env dev` with
`SMOKE_CALLER_URL` (the caller's `workers.dev` URL) and `INBOX_ID` set.
A DNS wildcard on the zone no longer blocks `createInbox` (#49); site names
with their own records are still `reserved`.
