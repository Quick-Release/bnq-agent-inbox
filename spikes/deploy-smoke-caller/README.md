# Deploy smoke caller

Smoke tests for a deployed stack (first used for the Agent API test deploy,
2026-12-08; see `docs/features/14-infrastructure.md`). Throwaway: deploy the
caller for a test, delete it afterwards through the API.

- `wrangler.jsonc`, `src/index.ts`: a Worker that stands in for Banquinha on
  the provisioning service binding (ADR 0004), for the methods in its
  `METHODS` list (the data-subject methods `findMessages` and `eraseMessages`
  included). Deploy from this folder with
  `npx --prefix ../.. wrangler deploy --var PROBE_KEY_SHA256:<hex>`.
- **The probe key is not kept.** Make a fresh one for each test, in the one
  shell (script) that deploys the caller and runs the checks, so it is
  never written down:

  ```sh
  export AGENT_API_SMOKE_PROBE_KEY=$(openssl rand -hex 32)
  H=$(printf %s "$AGENT_API_SMOKE_PROBE_KEY" | sha256sum | cut -d' ' -f1)
  npx --prefix ../.. wrangler deploy --var "PROBE_KEY_SHA256:$H"
  ```

  Run that under `sigillo run` with the deploy token as
  `CLOUDFLARE_API_TOKEN`, as a script file: a `$(…)` inside `--command`
  may not expand.

  A new deploy is not on every edge at once. For 10 to 20 seconds some edges
  answer `401` (the old hash). Then, for minutes on 2026-12-10, some
  answered a Cloudflare error page instead of running the caller: `404`
  "Page not found" (code 1472), once a `500`. That happened even after three
  good answers in a row. So:
  - wait until a request with the key gets the caller's own `400` (no
    method) three times in a row;
  - call through `rpc.mjs`, which retries an error page (not JSON) with the
    same `requestId`, so a create is never repeated.
- `setup.mjs [localPart]`: inbox (or `INBOX_ID` to reuse one), a read-only and
  a read+act principal with grants, one credential each; tokens go to Sigillo
  `dev` as `AGENT_API_SMOKE_READER_TOKEN` and `AGENT_API_SMOKE_ACTOR_TOKEN`.
- `smoke-http.mjs`, `smoke-mcp.mjs`: the HTTP checks and both MCP lanes, one
  PASS/FAIL line each. Send test mail first (`scripts/send-test-mail.mjs`; the
  HTTP checks expect a message with `pelican` in its body and one with an
  `invoice…` attachment).

Every script runs under `sigillo run -p <project> --env dev` with
`SMOKE_CALLER_URL` (the caller's `workers.dev` URL), `INBOX_ID` and
`AGENT_API_SMOKE_PROBE_KEY` set. Don't filter a script's output before you
have read it: a check that creates data and whose output you lost has to be
found again (`listInboxes` for the smoke organization) before it is
repeated.
A DNS wildcard on the zone no longer blocks `createInbox` (#49); site names
with their own records are still `reserved`.

## Without deploying the caller

For a few provisioning calls on `skeleton`, run the caller on this machine
(done 2026-12-25). Copy `wrangler.jsonc` to a private folder, make `main` an
absolute path, add `"remote": true` to the `PROVISIONING` service, and run:

```sh
wrangler dev --config <copy> --ip 127.0.0.1 --port <free port> --var "PROBE_KEY_SHA256:$H"
```

Its token needs account Workers Scripts Read and Write. Set `SMOKE_CALLER_URL`
to the local URL and `SMOKE_ORG` to the inboxes' organization, then call
`rpc.mjs`. Check that the port is free first: another project's dev server on it
answers instead. Stop the caller and revoke the token afterwards.

To remove a test inbox and its reader, call `deleteInbox` (`inboxId`; it deletes
the mail and retires the address for good), then `deletePrincipal`
(`principalId`; it revokes the credentials), and delete their Sigillo secrets.
