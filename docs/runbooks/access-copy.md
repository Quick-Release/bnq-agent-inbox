# Runbook: raw copies for an access request

An organization answering an access request (GDPR Art. 15) can find what an
inbox holds about one sender with `findMessages`, which returns metadata
only. When it needs the messages themselves, an operator produces raw `.eml`
copies of the message ids it names (ADR 0010). Self-service export waits for
the operator path (#4).

**Not rehearsed yet.** Nobody has run these steps on `skeleton`; rehearsing
them is a go-live check ([docs/research/README.md](../research/README.md#before-go-live)).

## The request

- It comes from an **owner or admin** of the organization, through
  Banquinha's support channel, naming **one inbox id** and the **message
  ids** to copy (from its `findMessages` results). Check the requester's role
  in Banquinha before going on; this repository cannot.
- The copies go to the **organization**, the controller, never straight to
  the data subject. The organization decides what to hand over and redacts
  other people's data (Art. 15(4)).
- Only messages whose `findMessages` kind is `delivered` or `quarantined`
  have raw mail. A `stub` has none: its content was deleted when its
  quarantine expired.

## Steps

`<stage>` is `production` (or `skeleton` for the rehearsal). The mail bucket
is `bnq-agent-inbox-<stage>-mail` and the control database
`bnq-agent-inbox-<stage>-control`, both in the EU jurisdiction.

1. **Mint a token that can only read, and expires** (see
   [cloudflare-credentials.md](../agents/cloudflare-credentials.md)):

   ```sh
   sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <SIGILLO_PROJECT_ID> --env ops --raw \
     | node scripts/mint-token.mjs --name "access copy" --hours 1 \
         --account "Workers R2 Storage Read" --account "D1 Read" \
     | sigillo secrets set ACCESS_COPY_CLOUDFLARE_API_TOKEN -p <SIGILLO_PROJECT_ID> --env dev
   ```

   The permission groups are account-wide: the token can read every bucket
   and database in the account for its hour, which is why it expires fast
   and is revoked in step 6. Until the `production` Sigillo env exists, the
   token is kept in `dev`. Keep the token id it prints on stderr, for
   step 6. In the shell you work
   in, set `CLOUDFLARE_ACCOUNT_ID` and
   `CLOUDFLARE_API_TOKEN="$(sigillo secrets get ACCESS_COPY_CLOUDFLARE_API_TOKEN -p <SIGILLO_PROJECT_ID> --env dev --raw)"`.

2. **Check the inbox belongs to the requesting organization:**

   ```sh
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote \
     --command "SELECT organization_id, status, purged_at FROM inboxes WHERE id = '<inboxId>'"
   ```

   Stop if the organization differs. A deleted inbox may still hold mail
   until its purge; a purged one holds none.

3. **Check every id is a UUID** (`8-4-4-4-12` hexadecimal) before it goes into
   an object path, so a malformed id cannot name another object.

4. **Copy each message** into a new, empty directory outside the repository
   (it is public):

   ```sh
   npx wrangler r2 object get "bnq-agent-inbox-<stage>-mail/<inboxId>/<messageId>/raw.eml" \
     --remote --jurisdiction eu --file "<directory>/<messageId>.eml"
   ```

   The raw message holds its attachments. An object that is not found was
   erased, expired, stubbed or never stored: report it as not held, not as
   an error.

   The copies are **untrusted mail** (ADR 0007): never open them in a mail
   client or browser on the operator's machine.

5. **Hand the copies to the organization** over an encrypted channel agreed
   with it, then delete the directory.

6. **Revoke the token** with the token manager, by the id from step 1:

   ```sh
   sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <SIGILLO_PROJECT_ID> --env ops --raw \
     | sed 's/^/Authorization: Bearer /' \
     | curl -sS -X DELETE -H @- "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/tokens/<tokenId>"
   ```

   and remove `ACCESS_COPY_CLOUDFLARE_API_TOKEN` from Sigillo.

7. **Record what was done** (date, organization, inbox, how many ids copied
   and not held, who did it) in the organization's support record. Never in
   a GitHub issue or anywhere in this repository: it is public. Nothing in
   the service records an operator's copy; the control audit only shows the
   organization's own `findMessages` calls.
