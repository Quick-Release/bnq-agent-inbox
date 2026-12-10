# Runbook: raw copies for an access request

An organization answering an access request (GDPR Art. 15) can find what an
inbox holds about one sender with `findMessages`, which returns metadata
only (with each message's labels, readers and decision count; the decisions'
text comes from the organization's own agent through `list_decisions`). When it needs the messages themselves, an operator produces raw `.eml`
copies of the message ids it names (ADR 0010). Self-service export waits for
the operator path (#4).

**Rehearsed on `skeleton` on 2026-12-09**
([Rehearse the access-copy runbook on skeleton](https://github.com/Quick-Release/bnq-agent-inbox/issues/91)):
steps 1–4 and 6 with a delivered message (with an attachment) and a
quarantined one, each copy's size equal to its `rawSize`, and a missing id;
its fixes are in. The empty-token and missing-id paths were re-run on
2026-12-10 with the fixed commands
([Runbook fixes from the restore, access-copy and offboarding rehearsals](https://github.com/Quick-Release/bnq-agent-inbox/issues/137)).
Not exercised: the hand-over (step 5), a `stub`, and a deleted but unpurged
inbox.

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
`bnq-agent-inbox-<stage>-control`, both in the EU jurisdiction. Run the
commands from the repository root, after `npm ci`, so Wrangler is the
pinned version.

1. **Mint a token that can only read, and expires** (see
   [cloudflare-credentials.md](../agents/cloudflare-credentials.md)):

   ```sh
   set -o pipefail
   export CLOUDFLARE_ACCOUNT_ID="$(sigillo secrets get CLOUDFLARE_ACCOUNT_ID -p <SIGILLO_PROJECT_ID> --env dev --raw)"
   sigillo secrets get CLOUDFLARE_TOKEN_MANAGER_API_TOKEN -p <SIGILLO_PROJECT_ID> --env ops --raw \
     | node scripts/mint-token.mjs --name "access copy" --hours 1 \
         --account "Workers R2 Storage Read" --account "D1 Read" \
     | sigillo secrets set ACCESS_COPY_CLOUDFLARE_API_TOKEN -p <SIGILLO_PROJECT_ID> --env dev
   export CLOUDFLARE_API_TOKEN="$(sigillo secrets get ACCESS_COPY_CLOUDFLARE_API_TOKEN -p <SIGILLO_PROJECT_ID> --env dev --raw)"
   test -n "$CLOUDFLARE_API_TOKEN" && echo "token set"
   ```

   **Set `CLOUDFLARE_ACCOUNT_ID` first and keep `pipefail` on.** Without
   the account id, `mint-token.mjs` refuses and exits non-zero, but
   `sigillo secrets set` still stores what it got: an **empty** secret.
   Without `pipefail` the pipeline then reports success. If the pipeline
   fails or `token set` is not printed, stop: remove the secret, fix the
   cause and mint again.

   R2 Storage Read and D1 Read are all it needs. The permission groups are
   account-wide: the token can read every bucket and database in the
   account for its hour, which is why it expires fast and is revoked in
   step 6. Until the `production` Sigillo env exists, the token is kept in
   `dev`. Keep the token id it prints on stderr, for step 6.

2. **Check the inbox belongs to the requesting organization:**

   ```sh
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote \
     --command "SELECT organization_id, status, purged_at FROM inboxes WHERE id = '<inboxId>'"
   ```

   Stop if the organization differs. A deleted inbox may still hold mail
   until its purge; a purged one holds none.

3. **Check every id is a UUID** (`8-4-4-4-12` hexadecimal) before it goes into
   an object path, so a malformed id cannot name another object:

   ```sh
   INBOX='<inboxId>'
   IDS=('<messageId>' '<messageId>' …)
   for id in "$INBOX" "${IDS[@]}"; do
     printf %s "$id" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' \
       || echo "NOT A UUID: $id"
   done
   ```

   Stop if it prints anything, and ask the organization for the right id.
   (`IDS` is an array, so the loops work the same in bash and zsh.)

4. **Copy each message** into a new, private directory outside the
   repository (it is public):

   ```sh
   DIR='<a new directory outside the repository>'
   mkdir -m 700 "$DIR"
   getfacl -p "$DIR" | grep '^default:'   # must print nothing
   for id in "${IDS[@]}"; do
     out="$DIR/$id.eml"
     if npx wrangler r2 object get "bnq-agent-inbox-<stage>-mail/$INBOX/$id/raw.eml" \
          --remote --jurisdiction eu --file "$out" > "$DIR/wrangler.log" 2>&1; then
       echo "copied $id $(wc -c < "$out")"
     elif grep -q 'The specified key does not exist' "$DIR/wrangler.log"; then
       rm -f "$out"; echo "not held $id"
     else
       rm -f "$out"; echo "FAILED $id, then retry:"; cat "$DIR/wrangler.log"; break
     fi
   done
   rm -f "$DIR/wrangler.log"
   ```

   `mkdir -m 700` matters: Wrangler writes the files group-readable. A
   parent directory with **default ACLs** overrides the mode for every file
   inside, so the `getfacl` check must print nothing; otherwise choose
   another parent.

   The raw message holds its attachments. An object that is not found was
   erased, expired, stubbed or never stored: report it as **not held**, not
   as an error. Wrangler exits 1 for it and leaves an empty `.eml` behind;
   the loop deletes it, so an empty file never reaches the organization.
   Optionally compare each copied size with the message's `rawSize` from
   `findMessages`: they are equal.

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

## Whole inboxes: return at termination

When an organization's contract ends and it asks for its mail back
([offboarding.md](offboarding.md), step B), the operator exports **every
stored raw `.eml`** of every inbox it has, as one archive, before any
deletion. Return covers raw mail only: no message state, labels, decisions
or audit.

What is exported is what R2 holds under each inbox's prefix, so it includes
delivered and quarantined mail and mail accepted but not yet stored (for
example while the inbox was paused). A quarantine stub has no raw mail.

**Rehearsed on `skeleton` on 2026-12-09** ([Offboarding runbook: return and purge an organization, rehearsed on skeleton](https://github.com/Quick-Release/bnq-agent-inbox/issues/118)):
two inboxes, four raw messages (one with an attachment, one quarantined),
all exported with matching sizes, the checksums verified after unzipping,
and a missing key reported as failed with no file left behind. Paging was
checked with a small page size. The hand-over was not exercised.

1. **Mint a read-only token** as in step 1 above, with `set -o pipefail`,
   `CLOUDFLARE_ACCOUNT_ID` exported first and the `test -n` check, so a
   failed mint cannot leave an empty token in use. Give it a few hours if
   the inboxes are large.

2. **Make a private working directory** outside the repository and put the
   token in a header file there, so no command line carries it:

   ```sh
   REPO="$PWD"   # the repository root, after npm ci
   WORK="$(mktemp -d)"; cd "$WORK"; umask 077
   getfacl -p "$WORK" | grep '^default:'   # must print nothing
   printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN" > token.h
   BUCKET=bnq-agent-inbox-<stage>-mail
   R2="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/r2/buckets/$BUCKET/objects"
   ```

3. **List the organization's inboxes** (`<org>` as in
   [offboarding.md](offboarding.md#names)):

   ```sh
   (cd "$REPO" && npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote --json --command "
     SELECT i.id, a.local_part, i.status, i.purged_at FROM inboxes i
       LEFT JOIN addresses a ON a.inbox_id = i.id
       WHERE i.organization_id = '<org>' AND i.purged_at IS NULL ORDER BY i.created_at") > inboxes.json
   ```

   A purged inbox holds no mail and is left out. Wrangler runs from the
   repository, where `npm ci` installed the pinned version.

4. **List each inbox's raw objects** through the R2 API (Wrangler cannot
   list objects), page by page:

   ```sh
   list_raw() { # list_raw <inboxId> → one "key size" line per raw message
     local cursor="" page
     while :; do
       page="$(curl -sS --fail -H @token.h -H 'cf-r2-jurisdiction: eu' \
         "$R2?prefix=$1/&per_page=1000${cursor:+&cursor=$cursor}")" || return 1
       jq -r '.result[] | select(.key | endswith("/raw.eml")) | "\(.key) \(.size)"' <<<"$page"
       cursor="$(jq -r '.result_info.cursor // empty | @uri' <<<"$page")"
       [ "$(jq -r '.result_info.is_truncated' <<<"$page")" = true ] || break
     done
   }
   : > objects.txt
   for inbox in $(jq -r '.[0].results[].id' inboxes.json); do
     list_raw "$inbox" >> objects.txt || { echo "LISTING FAILED for $inbox: stop and retry"; break; }
   done
   wc -l < objects.txt
   ```

   A failed listing stops the loop with a message: never go on with a
   partial `objects.txt` (a `… | while` loop would hide the failure in its
   subshell). The last page has no `result_info`. The cursor is base64, so it is
   URL-encoded (`@uri`): a `+` in it would otherwise read as a space.

5. **Download each one** into a directory per address, checking each key
   is `<UUID>/<UUID>/raw.eml` first and each file's size afterwards. A
   failed download leaves no file behind:

   ```sh
   UUID='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
   mkdir -m 700 export
   while read -r key size; do
     printf %s "$key" | grep -Eq "^$UUID/$UUID/raw\.eml$" || { echo "skipped $key"; continue; }
     inbox="${key%%/*}"; message="${key#*/}"; message="${message%%/*}"
     address="$(jq -r --arg id "$inbox" '.[0].results[] | select(.id == $id) | .local_part' inboxes.json)"
     mkdir -p "export/$address"
     out="export/$address/$message.eml"
     curl -sS --fail -H @token.h -H 'cf-r2-jurisdiction: eu' -o "$out" "$R2/$key" \
       && [ "$(wc -c < "$out")" -eq "$size" ] || { rm -f "$out"; echo "failed $key"; }
   done < objects.txt
   find export -name '*.eml' | wc -l
   ```

   The count must equal step 4's. Retry each failed key; a key that is
   now missing was deleted by retention or an erasure after the listing:
   report it as not held. Optionally compare each inbox's count with
   `getInboxStatus` (delivered plus quarantined messages) in Banquinha.

   The copies are **untrusted mail** (ADR 0007): never open them in a mail
   client or browser on the operator's machine.

6. **Make one archive** with a checksum list, and note the export time
   (UTC) for the confirmation:

   ```sh
   (cd export && find . -name '*.eml' -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
   (cd export && zip -qr ../return.zip .)
   date -u +%FT%TZ > exported-at.txt
   sha256sum return.zip
   ```

7. **Hand the archive over** over the encrypted channel agreed with the
   organization, with the archive's SHA-256 sent separately. Once it
   confirms receipt and the checksum, delete `$WORK`.

8. **Revoke the token** and record what was done, as in steps 6 and 7
   above: date, organization, inboxes, messages exported, not held, who did
   it, in the organization's support record.
