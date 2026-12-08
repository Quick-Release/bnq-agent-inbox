# Cloudflare credentials

How agents get Cloudflare API access for this repository. Secrets live in
**Sigillo** (`<sigillo-host>`, CLI `sigillo`); never paste a value into
chat, a file in the repo, or a command line.

## Where things are

| Sigillo project | Env | Secret | What it is |
| --- | --- | --- | --- |
| **BNQ Agent Inbox** (`<SIGILLO_PROJECT_ID>`) | `ops` | `CLOUDFLARE_TOKEN_MANAGER_API_TOKEN` | The GETQUICK **token manager**: an account-owned token whose only job is to mint other tokens. Copy of the original below. |
| BNQ Agent Inbox | `ops`, `dev` | `CLOUDFLARE_ACCOUNT_ID` | `<CLOUDFLARE_ACCOUNT_ID>` (Quick-Release account; `bnq.pt`, `banquinha.pt`, `quickcloud.dev` live here) |
| BNQ Agent Inbox | `dev` | `MAIL_ZONE_ID` | Zone id of `quickcloud.dev` (the test mail domain), read by `alchemy.run.ts` and the token scripts |
| BNQ Agent Inbox | `dev` | `ALERT_EMAIL` | The `skeleton` stage's alert address, read by `alchemy.run.ts` (required since #63) |
| BNQ Agent Inbox | production env (not created yet) | `MAIL_ZONE_ID`, `ALERT_EMAIL` | The same for `production` (`bnq.pt`) |
| GQ Platform (`<SIGILLO_PLATFORM_PROJECT_ID>`) | `ops` | `CLOUDFLARE_TOKEN_MANAGER_API_TOKEN` | The original token manager, shared by GETQUICK projects (see `<another GETQUICK repository>`) |

If the token manager is rotated, update both copies.

## Rules

- **Never use the token manager directly** for deploys or API work. Use it only
  to mint a **narrow, expiring** token for the task, and store what you mint in
  this project's Sigillo env (never on disk in the repo).
- **One exception to expiry:** the runtime DNS-read token of the address
  check (ADR 0001, ADR 0008). It is non-expiring, account-owned, one per
  stage, with only `DNS Read` on that stage's mail zone. It is bound from
  Secrets Store as `BNQ_AGENT_INBOX_<STAGE>_DNS_READ_TOKEN` (for `skeleton`,
  `BNQ_AGENT_INBOX_SKELETON_DNS_READ_TOKEN`) and rotated yearly and
  after any incident. Mint it with `--no-expiry` (below); never give any other
  token that option.
- Mint with the smallest scope that works: zone-scoped permissions on the one
  zone you need, account permissions only where the API requires them, and an
  expiry (hours, not months). Revoke it when done (`DELETE
  /accounts/<account>/tokens/<id>` with the token manager).
- The token manager can create tokens but cannot read zones. Look up zone ids
  with a minted token or another read-capable token.
- New tokens can take a few seconds to propagate before every API accepts them.
- Account-owned tokens cannot get `User → Memberships → Read`, so some Wrangler
  commands (for example `wrangler delete`) fail with them; use the API.
- Zone ids: `quickcloud.dev` is `<MAIL_ZONE_ID>`. Alchemy and the
  token scripts read it from `MAIL_ZONE_ID`, and the account from
  `CLOUDFLARE_ACCOUNT_ID` (both in Sigillo); no id is hard-coded.
- Alchemy reads `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the
  environment when run with `CI=1 … --no-input --yes` (without `--yes` it
  stops at the plan). Deploy tokens come from the per-stage scripts
  `scripts/mint-skeleton-token.mjs` and `scripts/mint-production-token.mjs`,
  which wrap `mint-token.mjs` with the stage's permission groups from
  `stages.ts` (`DEPLOY_TOKENS`). Production's never has DNS Write
  (ADR 0012; `docs/features/14-infrastructure.md`).
- Deleting an Email Sending subdomain leaves its `_dmarc.<subdomain>` record;
  delete it by hand and compare DNS with a snapshot.

## How to mint

Use `scripts/mint-token.mjs` (any permission groups, 72 h at most, 4 h by
default). Pattern:

```sh
sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <SIGILLO_PROJECT_ID> --env ops --raw \
  | node scripts/mint-token.mjs --name "my task" --hours 4 \
      --account "Workers Scripts Write" [--zone <zoneId> --zone-group "DNS Write"] \
  | sigillo secrets set MY_TASK_CLOUDFLARE_API_TOKEN -p <SIGILLO_PROJECT_ID> --env dev
```

The token's id goes to stderr; keep it (for example as `MY_TASK_CLOUDFLARE_API_TOKEN_ID`)
so you can revoke the token afterwards.

The runtime DNS-read token (the exception above) uses `--no-expiry` instead of
`--hours`. The script then takes only `--zone` and `--zone-group "DNS Read"`:

```sh
sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <SIGILLO_PROJECT_ID> --env ops --raw \
  | node scripts/mint-token.mjs --name "skeleton dns read" --no-expiry \
      --zone <MAIL_ZONE_ID> --zone-group "DNS Read" \
  | sigillo secrets set BNQ_AGENT_INBOX_SKELETON_DNS_READ_TOKEN -p <SIGILLO_PROJECT_ID> --env dev
```

Then copy it to Secrets Store with `scripts/put-store-secret.mjs` under the
same name before deploying. The deploy fails if the secret is missing.

## Runtime secrets (ADR 0008)

Runtime secrets live in the account's Secrets Store (`default_secrets_store`,
id `<SECRETS_STORE_ID>`), copied from Sigillo with
`scripts/put-store-secret.mjs` (needs `Secrets Store Read`/`Write`). The Worker
binds them by reference; never pass a secret value to Alchemy.

Use a minted token by injecting it, for example with Wrangler:

```sh
sigillo run -p <SIGILLO_PROJECT_ID> --env dev \
  --command 'CLOUDFLARE_API_TOKEN=$MY_TASK_CLOUDFLARE_API_TOKEN npx wrangler deploy'
```

Permission group names (for example `DNS Write`, `Email Routing Rules Write`,
`Workers Scripts Write`) come from
`GET /accounts/<account>/tokens/permission_groups`, readable with the token
manager.
