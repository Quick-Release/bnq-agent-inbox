# Spike 0007 probes (throwaway)

Probe code for [spike 0007](../../docs/spikes/0007-observability-on-the-platform.md).
The findings are in the spike doc; this folder holds what produced them.
Nothing here is deployed from `main`.

- `probe-entry.ts`: a Worker entry that wraps `src/index.ts`. It adds probe
  routes under `/__spike0007/`, behind a key whose SHA-256 is set at deploy.
  The routes log a test event, write error-level logs in several shapes, and
  arm a throwaway `InboxDO` alarm that logs at error level. It also has an
  `email()` branch that burns CPU until the runtime kills it.
- `alchemy-probe.patch`: the throwaway change to `alchemy.run.ts` that
  deployed it to `skeleton`. It changes `main`, sets `issues.enabled` and an
  optional `redactQueryString`, and adds one `CustomAlert` (Monitor), one
  `NotificationPolicy` and one `IssueAutomation`, all to one email address.
  The address, account and key hash come from the environment. Apply it on
  a throwaway branch only, and redeploy `main` afterwards.
- `cf.mjs`: one Cloudflare API call. `sql.mjs`: one SQL API query.
  `logs.mjs`: raw events from the Workers Logs telemetry query API.
- `probe.mjs`: calls the probe routes. `read-probe.mjs`: one list, one read
  and one search as an agent. `inbox-check.mjs`: what reached the spike
  inbox, used to see notification emails arrive.

Run everything under `sigillo run -p <project> --env dev` with a minted
token as `CLOUDFLARE_API_TOKEN` (`docs/agents/cloudflare-credentials.md`).
The agent-side scripts reuse `spikes/deploy-smoke-caller/`.
