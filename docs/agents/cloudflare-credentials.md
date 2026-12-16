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
| BNQ Agent Inbox | `dev` | `ALERT_EMAIL_AGENT` | A second `skeleton` alert address, `alerts-agent@quickcloud.dev`: an inbox an agent reads (feature 13) |
| BNQ Agent Inbox | `dev` | `ALERT_INBOX_ID`, `ALERT_INBOX_READER_TOKEN` | That inbox's id and a read-only agent API credential (expires 2027-12-09; reissue through provisioning before then) |
| BNQ Agent Inbox | `prod` | `MAIL_ZONE_ID`, `ALERT_EMAIL`, `CLOUDFLARE_ACCOUNT_ID` | The same for `production` (`bnq.pt`); its DNS-read token secrets and the per-deploy `PRODUCTION_CLOUDFLARE_API_TOKEN` live here too |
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

The runtime DNS-read token (the exception above) is minted with `--no-expiry`
instead of `--hours`; see the next section.

## DNS-read token lifecycle (ADR 0008)

Each stage has one DNS-read token. Its value, id and creation date live in
that stage's Sigillo env as three secrets with the same stem (`<STAGE>` is
the stage name in capitals):

| Sigillo secret | What it holds |
| --- | --- |
| `BNQ_AGENT_INBOX_<STAGE>_DNS_READ_TOKEN` | The value. Also copied to Secrets Store under the same name. |
| `BNQ_AGENT_INBOX_<STAGE>_DNS_READ_TOKEN_ID` | The token id, used to revoke it. |
| `BNQ_AGENT_INBOX_<STAGE>_DNS_READ_TOKEN_CREATED_ON` | The date it was minted (`YYYY-MM-DD`). |

The stage's env also holds `CLOUDFLARE_ACCOUNT_ID` and `MAIL_ZONE_ID`. For
`skeleton`, that env is `dev`.

### Creating the token for a new stage

Do this once, before the stage's first deploy. The deploy fails while the
Secrets Store secret is missing. Below, `<P>` is the Sigillo project, `<E>`
the stage's env and `<STAGE>` the stage name in capitals.

1. Mint the token and save its value in Sigillo. The id is printed on stderr:

   ```sh
   sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <P> --env ops --raw \
     | node scripts/mint-token.mjs --name "<stage> dns read" --no-expiry \
         --zone <the stage's MAIL_ZONE_ID> --zone-group "DNS Read" \
     | sigillo secrets set BNQ_AGENT_INBOX_<STAGE>_DNS_READ_TOKEN -p <P> --env <E>
   ```

2. Record the id and today's date beside it:
   `sigillo secrets set BNQ_AGENT_INBOX_<STAGE>_DNS_READ_TOKEN_ID -p <P> --env <E>`
   (paste the id from step 1), then the same for `…_CREATED_ON`.
3. Copy the value to Secrets Store, using a token minted for the task with
   `--account "Secrets Store Read" --account "Secrets Store Write"` (revoke it
   afterwards):

   ```sh
   sigillo secrets get BNQ_AGENT_INBOX_<STAGE>_DNS_READ_TOKEN -p <P> --env <E> --raw \
     | CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node scripts/put-store-secret.mjs BNQ_AGENT_INBOX_<STAGE>_DNS_READ_TOKEN
   ```

4. Deploy the stage, then create one inbox. If the token can't read the zone,
   the create is refused and the `host_lookup_failed` error event is logged.
5. Open the first reminder:
   `gh issue create --title "Rotate the <stage> DNS-read token by <date + 11 months>"`.
   From then on, each rotation opens the next one.

### Rotating it

**Status:** first run on `skeleton` on 2026-12-09 (#65). It minted a new
token, copied it to Secrets Store, found `quickcloud.dev` with it, revoked
the hand-made token of 2026-12-08 and opened the reminder
[#78](https://github.com/Quick-Release/bnq-agent-inbox/issues/78), due
2027-11-09. The value appeared nowhere in the output.

A token made by hand may have no `_ID` or `_CREATED_ON` in Sigillo, and the
script refuses to start without the id. Recover the id without the token
manager: the token can report its own id. Pipe its value from Sigillo into
`GET /accounts/<account>/tokens/verify` with the value as the bearer token,
and print only `result.id` and `result.status`. Then set `_ID`, and
`_CREATED_ON` from the creation date recorded here.

Rotate yearly, when the reminder issue comes due, and after any incident.
`scripts/rotate-dns-read-token.mjs` does all six steps. It never prints the
token value:

```sh
node scripts/rotate-dns-read-token.mjs --stage skeleton --check-host quickcloud.dev \
  --sigillo-project <P> --sigillo-env dev        # prints the plan only
node scripts/rotate-dns-read-token.mjs … --yes   # rotates
```

1. Mint the new token, with no expiry.
2. Save it in Sigillo and copy it to Secrets Store. For the copy, the script
   mints its own Secrets Store token, which expires in an hour, and revokes
   it at the end.
3. Check one address lookup with the new token, through the host check's
   own code (`src/host-lookup.ts`). The lookup must find `--check-host`, so
   pass a name the mail zone has a record at, such as the mail domain. It
   retries while the new token propagates.
4. Wait a minute, so the Worker reads the new value, then revoke the old
   token by its recorded id.
5. Record the new id and today's date.
6. Open the reminder issue, due in 11 months.

If step 2 or 3 fails, the script puts the old value back in Sigillo and
Secrets Store and revokes the new token, so nothing changes. If any part of
that undo fails, the error lists what is left to do by hand. If step 4, 5 or
6 fails, the new token stays in use, and again the error lists the steps that
are left to do by hand.

After rotating:

- Create one inbox on the stage. This confirms that the deployed Worker
  reads the new token from Secrets Store; step 3 tested the token itself,
  not the Worker's binding.
- Close the previous reminder issue.

## Runtime secrets (ADR 0008)

Runtime secrets live in the account's Secrets Store (`default_secrets_store`,
id `<SECRETS_STORE_ID>`), copied from Sigillo with
`scripts/put-store-secret.mjs` (needs `Secrets Store Read`/`Write`). The Worker
binds them by reference; never pass a secret value to Alchemy.

The Alchemy state store (ADR 0012) keeps two secrets of its own in the same
store, `AlchemyStateStoreToken_bnq_agent_inbox_alchemy_state` and
`AlchemyStateStoreEncryptionKey_bnq_agent_inbox_alchemy_state`. Alchemy
creates them and no copy exists in Sigillo. Never delete, replace or rotate
them by hand: without the key, the state cannot be read
(`docs/features/14-infrastructure.md`, "Alchemy state").

Use a minted token by injecting it, for example with Wrangler:

```sh
sigillo run -p <SIGILLO_PROJECT_ID> --env dev \
  --command 'CLOUDFLARE_API_TOKEN=$MY_TASK_CLOUDFLARE_API_TOKEN npx wrangler deploy'
```

Permission group names (for example `DNS Write`, `Email Routing Rules Write`,
`Workers Scripts Write`) come from
`GET /accounts/<account>/tokens/permission_groups`, readable with the token
manager.
