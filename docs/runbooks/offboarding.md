# Runbook: offboarding an organization

When an organization's contract ends, we return its mail if it asks, delete
everything it had in the service, and confirm the deletion in writing,
**within 30 days of termination** (the DPA's deletion or return clause;
[Decide roles, contract promises and what else go-live needs](https://github.com/Quick-Release/bnq-agent-inbox/issues/112), F3). The organization purge is not
built in code: an operator runs these steps.

The same steps serve an organization that leaves because it objected to a
new sub-processor (F2). Its deadline is the earlier of 30 days after
termination and the day the new sub-processor starts processing.

**Rehearsed on `skeleton` on 2026-12-09** ([Offboarding runbook: return and purge an organization, rehearsed on skeleton](https://github.com/Quick-Release/bnq-agent-inbox/issues/118)): a test
organization with two inboxes (delivered, quarantined and attachment mail),
two principals, three grants and two credentials was returned, purged and
hand-deleted as written below; the fixes it found are in. Not exercised:
the hand-over to a real organization (A2, B7), Banquinha stopping access
(A3), and an inbox already deleted before offboarding.

## What it covers

| Step | What | Where |
| --- | --- | --- |
| A | Agree the deadline and whether the organization wants its mail back | Support channel |
| B | **Return**, if chosen: every stored raw `.eml`, one archive | [access-copy.md, "Whole inboxes"](access-copy.md#whole-inboxes-return-at-termination) |
| C | **Deletion**: principals, then inboxes, through the provisioning service | Caller Worker (**person-only** on production) |
| D | Wait for every inbox's purge | Caller Worker (**person-only** on production) |
| E | **Hand-deletion** of principals and credentials in D1 | Wrangler (**person-only** on production) |
| F | **Written confirmation** to the organization | Support channel |

Return covers the raw mail only: no message state, labels, decisions or
audit. The organization's agents can read those through the agent API
until step C.

## Names

- `<stage>`: `production` (or `skeleton` for a rehearsal). The control
  database is `bnq-agent-inbox-<stage>-control`, the mail bucket
  `bnq-agent-inbox-<stage>-mail`, both in the EU jurisdiction.
- `<org>`: the organization's id, the `organizationId` Banquinha puts in
  every provisioning context. Check it in Banquinha before going on; this
  repository cannot. Every id the service accepts matches `SAFE_ID_PATTERN`
  (letters, digits, `_`, `.`, `:`, `-`), so it can go into SQL in single
  quotes; check it with
  `printf %s '<org>' | grep -Eq '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'`
  before pasting it.
- Run Wrangler from the repository root, after `npm ci`, so it is the
  pinned version and the caller Worker in step C3 can be bundled (a fresh
  checkout fails with `Could not resolve "uuid"`). Set `REPO="$PWD"` there.
- Work in a new private directory outside the repository (it is public),
  `WORK="$(mktemp -d)"`, and delete it at the end. `mktemp -d` makes it
  `700`, but a parent directory with **default ACLs** overrides that and
  `umask 077` for every file inside: check that `getfacl "$WORK"` shows no
  `default:` lines, or choose another parent (`/tmp` normally has none).
- Production steps are **person-only**: the user runs them; an agent only
  rehearses on `skeleton`.

## A. Agree the deadline

1. Write down the **termination date** and the **deadline**: 30 days later,
   or the sub-processor's start date if earlier.
2. Ask the organization (owner or admin, through Banquinha's support
   channel) whether it wants its mail returned, and agree the encrypted
   channel for it. Give it a date to answer, at least 10 days before the
   deadline. No answer by then means deletion without return; say so when
   asking.
3. Ask Banquinha to stop the organization's dashboard access to the inbox
   service (person-only, in Banquinha), so no new inbox, principal or
   credential appears while you work. Step E checks that none did.

Until step C, the inboxes keep receiving mail and the agents keep working.

## B. Return

Follow [access-copy.md, "Whole inboxes"](access-copy.md#whole-inboxes-return-at-termination).
Run step C the same day: mail that arrives between the export and
`deleteInbox` is not in the archive. The confirmation states the export
time.

## C. Delete principals and inboxes

The provisioning service is reachable only through its service binding, and
its only caller is Banquinha's dashboard acting as an owner or admin of the
organization, never while support impersonates one. At termination the
organization's users may no longer act, so an operator calls it through a
**throwaway caller Worker**: `scripts/deletion-check-caller.ts`, the
stand-in for Banquinha used by the live deletion check (#70) and the
runbook rehearsals. Its `rpc` operation allows `getInbox`, `deleteInbox`,
`revokeCredential` and `deletePrincipal`, among others. It is never part of
the Alchemy stack and is deleted at the end of step D.

**The operator caller Worker on production is person-only.** Deploying it
next to `bnq-agent-inbox-production`, and every call through it, is done by
one of the co-founders by hand, never by an agent. It is a standing
procedure for each offboarding, not a go-live step. It goes away when
Banquinha gains a "terminate organization" action or the operator path
(#4) exists.

1. **Mint a token** for the deploy and the D1 reads (see
   [cloudflare-credentials.md](../agents/cloudflare-credentials.md)), with
   `CLOUDFLARE_ACCOUNT_ID` set first and `set -o pipefail`, so a failed mint
   cannot store an empty token:

   ```sh
   set -o pipefail
   export CLOUDFLARE_ACCOUNT_ID="$(sigillo secrets get CLOUDFLARE_ACCOUNT_ID -p <SIGILLO_PROJECT_ID> --env dev --raw)"
   sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <SIGILLO_PROJECT_ID> --env ops --raw \
     | node scripts/mint-token.mjs --name "offboarding" --hours 3 \
         --account "Workers Scripts Write" --account "D1 Read" --account "D1 Write" \
     | sigillo secrets set OFFBOARDING_CLOUDFLARE_API_TOKEN -p <SIGILLO_PROJECT_ID> --env dev
   export CLOUDFLARE_API_TOKEN="$(sigillo secrets get OFFBOARDING_CLOUDFLARE_API_TOKEN -p <SIGILLO_PROJECT_ID> --env dev --raw)"
   test -n "$CLOUDFLARE_API_TOKEN"
   ```

   Keep the token id it prints on stderr, for step D5.

2. **List what the organization has**:

   ```sh
   DB=bnq-agent-inbox-<stage>-control
   npx wrangler d1 execute "$DB" --remote --json --command "
     SELECT i.id, a.local_part, i.status, i.deleted_at, i.purged_at FROM inboxes i
       LEFT JOIN addresses a ON a.inbox_id = i.id
       WHERE i.organization_id = '<org>' ORDER BY i.created_at" > "$WORK/inboxes.json"
   npx wrangler d1 execute "$DB" --remote --json --command "
     SELECT p.id, p.deleted_at,
       (SELECT count(*) FROM credentials c WHERE c.principal_id = p.id AND c.revoked_at IS NULL) AS live_credentials
       FROM principals p WHERE p.organization_id = '<org>' ORDER BY p.created_at" > "$WORK/principals.json"
   ```

   Keep both files until the confirmation is written: they give its counts.

3. **Deploy the caller Worker** for the stage. Write its configuration with
   a fresh probe key (only its SHA-256 goes into the Worker), from the
   repository root:

   ```sh
   umask 077
   PREFIX=bnq-agent-inbox-<stage>
   DB_ID="$(npx wrangler d1 info "$PREFIX-control" --json | jq -r .uuid)"
   PROBE_KEY="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
   jq -n --arg prefix "$PREFIX" --arg db "$DB_ID" --arg main "$PWD/scripts/deletion-check-caller.ts" \
     --arg sha "$(printf %s "$PROBE_KEY" | sha256sum | cut -d' ' -f1)" '{
       name: ($prefix + "-offboarding"), main: $main,
       compatibility_date: "2026-11-25", compatibility_flags: ["nodejs_compat"],
       workers_dev: true, preview_urls: false,
       services: [{ binding: "PROVISIONING", service: $prefix, entrypoint: "ProvisioningEntrypoint", props: { caller: "banquinha-dashboard" } }],
       r2_buckets: [{ binding: "MAIL", bucket_name: ($prefix + "-mail"), jurisdiction: "eu" }],
       d1_databases: [{ binding: "CONTROL", database_name: ($prefix + "-control"), database_id: $db }],
       durable_objects: { bindings: [{ name: "INBOX", class_name: "InboxDO", script_name: $prefix }] },
       vars: { PROBE_KEY_SHA256: $sha }, observability: { enabled: true } }' > "$WORK/caller.json"
   npx wrangler deploy --config "$WORK/caller.json"
   CALLER=https://…workers.dev   # the URL it printed
   printf 'Authorization: Bearer %s\n' "$PROBE_KEY" > "$WORK/probe.h"
   ```

   Wait until `curl -s -o /dev/null -w '%{http_code}' -X POST "$CALLER"`
   answers `401`: a new `workers.dev` name can take a minute. Wrangler
   warns that it skipped "automatic provisioning" for the `MAIL` binding
   because the token cannot read R2; the binding works regardless.

4. **Call the service as the operator.** Every call carries an
   owner context for the organization; the actor names the operator, so
   the control audit tells these calls apart from the organization's own:

   ```sh
   rpc() { # rpc <method> <input JSON without schemaVersion>
     jq -nc --arg m "$1" --arg org '<org>' --arg actor "operator-offboarding-<your initials>" --argjson input "$2" '{
       op: "rpc", method: $m, input: ({ schemaVersion: 1 } + $input),
       ctx: { schemaVersion: 1, organizationId: $org, actorUserId: $actor, actorRole: "owner",
              impersonating: false, requestId: ("offboarding-" + (now | tostring | sub("\\."; "-"))) } }' \
     | curl -sS -X POST -H @"$WORK/probe.h" -H 'content-type: application/json' --data-binary @- "$CALLER" \
     | jq -c .result
   }
   ```

5. **Delete each principal** not yet deleted (from `principals.json`).
   This revokes its credentials and removes its grants in one batch, so no
   agent can call the agent API from here on:

   ```sh
   for id in $(jq -r '.[0].results[] | select(.deleted_at == null) | .id' "$WORK/principals.json"); do
     rpc deletePrincipal "{\"principalId\":\"$id\"}"
   done
   ```

   Each answers `{"ok":true}`.

6. **Delete each inbox** not yet deleted (from `inboxes.json`):

   ```sh
   for id in $(jq -r '.[0].results[] | select(.status != "deleted") | .id' "$WORK/inboxes.json"); do
     rpc deleteInbox "{\"inboxId\":\"$id\"}"
   done
   ```

   Each answers `ok` with its `deletedAt`. A repeat is harmless: it
   returns the first `deletedAt`. Inboxes
   already deleted but without `purged_at` need nothing: their purge is
   running, or the scheduled run restarts it.

## D. Wait for every purge

The deletion Workflow waits 20 minutes for mail in flight, then deletes
the inbox's mail, its Durable Object and its reconciliation rows and sets
`purgedAt`; it then sweeps the mail prefix once more. The service promises
it within 2 days.

1. **Poll** until every inbox has `purgedAt` (absent until then). In the
   rehearsal it came 20 minutes after `deleteInbox`. Each `getInbox`
   writes a control-audit row, so poll every 10 minutes, not every
   minute:

   ```sh
   for id in $(jq -r '.[0].results[].id' "$WORK/inboxes.json"); do
     rpc getInbox "{\"inboxId\":\"$id\"}" | jq -c '{inboxId: .inbox.inboxId, status: .inbox.status, purgedAt: .inbox.purgedAt}'
   done
   ```

2. If an inbox has no `purgedAt` after a day, follow the
   `inbox.deletion-overdue` alert; do not go on to step F for it.
3. **Check the mail is gone**: the caller's `evidence` operation reads the
   inbox's R2 prefix, dead letters, reconciliation rows and Durable Object.
   After `purgedAt`, every count is zero and the Durable Object refuses as
   not provisioned:

   ```sh
   jq -nc --arg id "<inboxId>" '{op: "evidence", inboxId: $id}' \
     | curl -sS -X POST -H @"$WORK/probe.h" -H 'content-type: application/json' --data-binary @- "$CALLER" | jq -c .
   ```

   The late R2 sweep runs after `purgedAt`; a raw object found right after
   it is mail that was in flight, and the sweep removes it.

4. **Delete the caller Worker** through the API (Wrangler's `delete` needs a
   user token):

   ```sh
   printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN" > "$WORK/token.h"
   curl -sS -X DELETE -H @"$WORK/token.h" \
     "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/$PREFIX-offboarding?force=true" | jq -c '{success, errors}'
   ```

5. Keep the token for step E; revoke it there.

## E. Hand-delete principals and credentials

`deletePrincipal` keeps a principal's row (name, description) and its
credentials' rows (label, hash) for the control audit; the scheduled run
anonymises them a year later. At offboarding they are deleted at once.
Grants are already gone: `deletePrincipal` and `deleteInbox` removed them.

1. **Check** nothing live is left and nothing new appeared since step C2:

   ```sh
   npx wrangler d1 execute "$DB" --remote --json --command "
     SELECT
       (SELECT count(*) FROM inboxes WHERE organization_id = '<org>' AND (status != 'deleted' OR purged_at IS NULL)) AS unpurged_inboxes,
       (SELECT count(*) FROM principals WHERE organization_id = '<org>' AND deleted_at IS NULL) AS live_principals,
       (SELECT count(*) FROM grants g JOIN principals p ON p.id = g.principal_id WHERE p.organization_id = '<org>') AS grants,
       (SELECT count(*) FROM inboxes WHERE organization_id = '<org>') AS inboxes,
       (SELECT count(*) FROM principals WHERE organization_id = '<org>') AS principals" | jq -c '.[0].results[0]'
   ```

   Go on only with `unpurged_inboxes`, `live_principals` and `grants` all
   zero, and `inboxes` and `principals` equal to the counts in step C2. If
   more appeared, run step C again for them.

2. **Delete** grants, then credentials, then principals (grants and
   credentials reference their principal):

   ```sh
   npx wrangler d1 execute "$DB" --remote --json --command "
     DELETE FROM grants WHERE principal_id IN (SELECT id FROM principals WHERE organization_id = '<org>');
     DELETE FROM credentials WHERE principal_id IN (SELECT id FROM principals WHERE organization_id = '<org>');
     DELETE FROM principals WHERE organization_id = '<org>';" | jq -c '[.[] | .meta.changes]'
   ```

   It prints the rows deleted per statement (grants, credentials,
   principals; `[0,2,2]` in the rehearsal); note them for the
   confirmation.

3. **Check again**: the counts of principals and of credentials for the
   organization are zero.
4. **Revoke the token** with the token manager, by the id from step C1, and
   remove `OFFBOARDING_CLOUDFLARE_API_TOKEN` from Sigillo, as in
   [access-copy.md](access-copy.md) step 6.
5. Write down the **deletion date**: the later of the last `purgedAt` and
   this step. Recovery copies expire 30 days after it.

**What stays**, by design ([Decide retention, erasure and access](https://github.com/Quick-Release/bnq-agent-inbox/issues/113)):

| Kept | Holds | For how long | Why |
| --- | --- | --- | --- |
| `addresses` (tombstones) | Each local part, its inbox id, when it was deleted | Forever | An address is never given to anyone else, so mail meant for the organization never reaches another (B3) |
| `inboxes` rows | Inbox id, organization id, dates, status, settings; the purpose is cleared by the purge | Forever, with the tombstone | The tombstone's row; no mail or organization text |
| `control_audit` | One row per provisioning call: who, when, what; local parts and principal names in `details`, never mail | 1 year from each row | Accountability, Art. 5(2) (B2) |
| `erasure_ledger` | One `inbox` entry per purge: ids only | 60 days | Re-apply the purge after a restore (C1) |
| Recovery copies (D1 Time Travel, Durable Object point-in-time recovery) | Everything as it was | 30 days after the deletion date | Cloudflare keeps them; we never read them, and a restore re-applies the deletion first (C1) |
| Cloudflare's logs and analytics | Addresses, client IP, subject in routing records | 7 days (Workers Logs), 31 days (the rest) | Cannot be deleted; disclosed in the notice |

Principal names stay in the control audit's `details` (`createPrincipal`,
`deletePrincipal`) for that year; the confirmation says so. Redacting them
at offboarding is not built: it stays an option for counsel.

**After a restore:** a D1 restore within 30 days of step E brings the
principals and credentials back (revoked, so unusable). The ledger does not
record this hand-deletion: after any D1 restore, repeat step E for every
organization offboarded since the restore point, from the support record.

## F. Written confirmation

Send it to the organization's owner (or the contact in the DPA), from
outside `bnq.pt`, by the deadline, in Portuguese: the DPA's Portuguese
version prevails (its Clause A8). Add the English text below it if the
organization works in English. Fill in both from the support record and
steps C–E. Dates in Portuguese are written `<dia> de <mês> de <ano>`.

### English

> **Subject: Deletion of your data in the agent inbox service**
>
> Following the end of our contract on `<termination date>`, we have deleted
> the data we processed for `<organization>` in the agent inbox service, as
> the data processing agreement requires.
>
> - **Returned:** `<n>` messages from `<m>` inboxes, as raw `.eml` files,
>   exported on `<export time, UTC>` and delivered on `<date>`. *(Or: you
>   chose not to have your mail returned.)*
> - **Deleted** on `<deletion date>`: `<m>` inboxes with all their mail,
>   attachments, labels, decisions, allowlists and activity records;
>   `<p>` agents and their `<c>` credentials and access grants.
> - **Kept, and why:**
>   - the inbox addresses (`<addresses>`), marked as deleted, forever, so
>     they are never given to anyone else and mail meant for you cannot reach
>     another organization;
>   - the record of changes made to your inboxes and agents (who made each
>     change and when, the inbox addresses and the names you gave your
>     agents, never mail content), until `<last control-audit row + 1 year>`,
>     so we can answer questions about them;
>   - a list of the deleted inboxes' ids, until `<deletion date + 60 days>`,
>     so that deletion is applied again if we ever restore a recovery copy.
> - **Recovery copies:** Cloudflare's recovery copies of our databases still
>   hold your data until `<deletion date + 30 days>`. We never read them, and
>   if we restore from them, the deletion is applied again first. Cloudflare's
>   request logs and mail-routing records expired on their own by
>   `<deletion date + 31 days>` at the latest.
>
> Nothing else of yours remains in the service.

### Português (europeu)

Tradução do modelo inglês acima, que é o texto de origem: uma alteração
faz-se primeiro lá. Os termos são os do [acordo de subcontratação](../handover/dpa.pt.md)
(cláusula S6).

> **Assunto: Apagamento dos seus dados no serviço de caixas para agentes**
>
> Na sequência da cessação do nosso contrato em `<data de cessação>`,
> apagámos os dados que tratámos por conta de `<organização>` no serviço de
> caixas para agentes, como o acordo de subcontratação exige.
>
> - **Devolvido:** `<n>` mensagens de `<m>` caixas, em ficheiros `.eml` em
>   bruto, exportadas em `<hora da exportação, UTC>` e entregues em
>   `<data>`. *(Ou: optou por não receber a devolução do seu correio.)*
> - **Apagado** em `<data do apagamento>`: `<m>` caixas, com todo o seu
>   correio, anexos, etiquetas, decisões, listas de remetentes autorizados e
>   registos de atividade; `<p>` identidades de agente, com as suas `<c>`
>   credenciais e concessões de acesso.
> - **Guardado, e porquê:**
>   - os endereços das caixas (`<endereços>`), marcados como extintos, para
>     sempre, para que nunca sejam dados a outra pessoa e o correio destinado
>     a si não possa chegar a outra organização;
>   - o registo das alterações feitas às suas caixas e aos seus agentes
>     (quem fez cada alteração e quando, os endereços das caixas e os nomes
>     que deu aos seus agentes, nunca o conteúdo do correio), até
>     `<última linha da auditoria de controlo + 1 ano>`, para podermos
>     responder a questões sobre elas;
>   - uma lista dos identificadores das caixas apagadas, até
>     `<data do apagamento + 60 dias>`, para que o apagamento volte a ser
>     aplicado se alguma vez repusermos uma cópia de recuperação.
> - **Cópias de recuperação:** as cópias de recuperação das nossas bases de
>   dados na Cloudflare ainda contêm os seus dados até
>   `<data do apagamento + 30 dias>`. Nunca as lemos e, se repusermos a partir
>   delas, o apagamento é aplicado primeiro. Os registos de pedidos e de
>   encaminhamento de correio da Cloudflare expiraram por si, o mais tardar,
>   em `<data do apagamento + 31 dias>`.
>
> Não resta mais nenhum dado seu no serviço.

Record the confirmation, its date and the counts in the organization's
support record, never in this repository or a GitHub issue. Then delete
`$WORK`.
