# Runbook: point-in-time restore

Cloudflare keeps 30 days of point-in-time recovery for D1 (Time Travel) and
for each Durable Object, and neither can be turned off. A restore brings back
whatever was erased or purged since the restore point. The erasure ledger
(`erasure_ledger` in D1, ADR 0010) lists every erasure, every inbox purge and
every sender erased from an allowlist history, by id, for 60 days, so a restore can be followed by removing the same data
again. These rules come from ADR 0010:

1. **Export the ledger before any D1 restore.** The ledger lives in D1, so a
   D1 restore rolls it back too.
2. **Re-apply the ledger after any D1 or Durable Object restore.**
3. **Never restore the Durable Object of a purged inbox.**

A restore is a last resort, for our own bugs. A D1 restore also loses every
later control-plane change (inboxes, principals, credentials, grants, audit
rows), whatever the ledger says.

**Rehearsed on `skeleton` on 2026-12-09**
([Rehearse the point-in-time restore runbook on skeleton](https://github.com/Quick-Release/bnq-agent-inbox/issues/90)):
the D1 section end to end, with one erased message and one inbox deleted and
purged after the restore point; its fixes are in. The Durable Object
section: the guard queries only (there is no restore entry point to run).
Not exercised: step 7 (the token had no Workers Observability Read) and
step 5's "deleted, `purged_at` null" branch, which cannot be produced on
purpose. Run every command on `skeleton` first.

## Before you start

- Names: `<stage>` is `skeleton` or `production`. The D1 database is
  `bnq-agent-inbox-<stage>-control` (EU jurisdiction).
- Mint a narrow, expiring token as in
  [cloudflare-credentials.md](../agents/cloudflare-credentials.md): for a D1
  restore, `--account "D1 Read" --account "D1 Write"`, a few hours at most.
  Optionally add `--account "Workers Observability Read"`, to check step 7
  in Workers Logs. As in [offboarding.md](offboarding.md) step C1: export
  `CLOUDFLARE_ACCOUNT_ID` from Sigillo first, run the mint with
  `set -o pipefail`, then set `CLOUDFLARE_API_TOKEN` from Sigillo and check
  `test -n "$CLOUDFLARE_API_TOKEN"`; a failed mint otherwise stores an
  empty token. Do this in the shell you run Wrangler from. Revoke the token
  when done.
- Work in a new, empty directory outside the repository (it is public), and
  run the commands below from it; delete it when the restore is finished:
  the exports hold organization, inbox and message ids.
- The scheduled run keeps running during the restore; nothing here pauses
  it.

## D1 restore

1. **Record where you are**, so the restore itself can be undone:

   ```sh
   npx wrangler d1 time-travel info bnq-agent-inbox-<stage>-control
   ```

   Keep the bookmark it prints.

2. **Export the ledger and the deletion times** (rule 1):

   ```sh
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote --json \
     --command "SELECT at, organization_id, inbox_id, kind, message_ids, entries, principal_id FROM erasure_ledger ORDER BY id" \
     > ledger-export.json
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote --json \
     --command "SELECT hash, created_at, name, applied_at FROM __alchemy_migrations ORDER BY id" \
     > migrations-export.json
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote --json \
     --command "SELECT id, deleted_at FROM inboxes WHERE status = 'deleted'" \
     > deleted-inboxes.json
   ```

   Check the ledger file holds the newest entries you expect before going
   on. The second file is Alchemy's record of the applied migrations, which
   the restore rolls back too (step 3). The third keeps each deleted inbox's
   original `deleted_at`, which the restore loses and step 5 puts back.

3. **Restore** to the chosen time (RFC 3339, within the last 30 days):

   ```sh
   npx wrangler d1 time-travel restore bnq-agent-inbox-<stage>-control --timestamp=<RFC 3339 time>
   ```

   **Run it from an interactive terminal**, by hand, and answer its prompt
   yourself. Outside a terminal (a script, a pipe, an agent's shell) Wrangler
   does not ask: it prints `Using fallback value in non-interactive context:
   yes` and restores at once.

   **Keep the bookmark the restore prints** to undo it, beside step 1's.
   It is not step 1's: anything written between step 1 and the restore
   (the scheduled run, Banquinha's calls) moves the database on, and the
   restore's own bookmark is the exact state it replaced.

   **Then bring the schema forward before anything else.** A restore point
   before a migration brings back the older schema, and the Worker, still
   deployed, expects the new one; the ledger inserts of step 4 fail on it
   too (`table erasure_ledger has no column named entries` before
   `0011_erasure_ledger_allowlist.sql`). A redeploy does not fix it: Alchemy
   decides whether to migrate from its own state, which the restore did not
   touch. Check:

   ```sh
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote --json \
     --command "SELECT name FROM __alchemy_migrations ORDER BY id" > migrations-now.json
   jq -r '.[0].results[].name' migrations-export.json > applied-before.txt
   jq -r '.[0].results[].name' migrations-now.json > applied-now.txt
   comm -23 applied-before.txt applied-now.txt
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote --json \
     --command "SELECT name FROM pragma_table_info('erasure_ledger') WHERE name IN ('entries', 'principal_id')"
   ```

   If `comm` prints nothing and the last command returns both `entries` and
   `principal_id`, the schema is current: go to step 4. Otherwise, for each name `comm`
   printed, oldest first, a reviewed step: read the migration file of that
   name in `migrations/control/` (from a checkout of the deployed commit;
   the recorded name is the file name, `.sql` included),
   run it, and put back its exported record row so a later deploy does not
   run it a second time:

   ```sh
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote \
     --file <checkout>/migrations/control/<name>
   jq -r --arg name '<name>' 'def lit: if . == null then "NULL" elif type == "number" then tostring else "\u0027\(.)\u0027" end;
     .[0].results[] | select(.name == $name)
     | "INSERT INTO __alchemy_migrations (hash, created_at, name, applied_at) VALUES (\(.hash | lit), \(.created_at | lit), \(.name | lit), \(.applied_at | lit));"' \
     migrations-export.json > migration-record.sql
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote --file migration-record.sql
   ```

   If the file's name does not match the recorded name exactly, stop and
   find the file by its content before running anything. Check again with
   the commands above before going on.

4. **Put the lost ledger entries back.** Every exported entry at or after the
   restore point (`at` is in milliseconds) is missing now. Go back one hour
   from the restore point: the scheduled run dates an entry by its
   scheduled time, and writes it later in the run (or a later run, after a
   failed write), so an entry written after the restore point may carry an
   earlier `at`. An entry the restore kept is then written twice, which is
   harmless (ADR 0018 accepts duplicate entries). Generate the inserts and
   run them:

   ```sh
   SINCE=$(( <restore point in epoch milliseconds> - 3600000 ))
   jq -r --argjson since "$SINCE" '.[0].results[] | select(.at >= $since)
     | if ([.organization_id, .inbox_id, .kind, .message_ids, .entries, .principal_id] | map(tostring) | join("") | test("\u0027"))
       then error("a value holds a quote: stop and write this insert by hand") else . end
     | .entries //= "[]"
     | (if .principal_id == null then "NULL" else "\u0027\(.principal_id)\u0027" end) as $principal
     | "INSERT INTO erasure_ledger (at, organization_id, inbox_id, kind, message_ids, entries, principal_id) VALUES (\(.at), \u0027\(.organization_id)\u0027, \u0027\(.inbox_id)\u0027, \u0027\(.kind)\u0027, \u0027\(.message_ids)\u0027, \u0027\(.entries)\u0027, \($principal));"' \
     ledger-export.json > ledger-reapply.sql
   npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote --file ledger-reapply.sql
   ```

   (`\u0027` is a single quote, kept out of the shell's quoting.) The values
   are ids, entry kinds, JSON arrays of UUIDs (`message`), JSON arrays of
   `[changeId, position]` number pairs (`allowlist`) and the deleting
   principal's id of an agent deletion (ADR 0018), so none holds a quote,
   and the generator stops if one does; read `ledger-reapply.sql` before
   running it anyway.

5. **Re-apply each `inbox` entry** from step 4 (rule 2), straight after the
   restore. The inbox's Durable Object and R2 objects were not restored, but
   its D1 rows were. Look at each one:

   ```sql
   SELECT id, status, deleted_at, purged_at FROM inboxes WHERE id = '<inboxId>';
   ```

   - **`purged_at` is set:** nothing to do.
   - **`status = 'deleted'` and `purged_at` is null:** do not wait for the
     scheduled run. Its deletion-resume job starts a new Workflow run only
     when the inbox's instance errored or was terminated (or no longer
     exists); a completed one, or one sleeping before its late R2 sweep,
     counts as started, so the inbox would stay
     unpurged and log `inbox.deletion-overdue` on every run. Run the purge's
     D1 step by hand (the same statements as `markInboxPurged` in
     `src/control.ts`), with `<now>` the current time in epoch milliseconds:

     ```sql
     DELETE FROM reconciliation_attempts WHERE r2_key >= '<inboxId>/' AND r2_key < '<inboxId>0';
     DELETE FROM dead_letters WHERE json_extract(body, '$.inboxId') = '<inboxId>';
     UPDATE inboxes SET purged_at = <now>, purpose = ''
       WHERE id = '<inboxId>' AND status = 'deleted' AND purged_at IS NULL;
     ```

     No new ledger entry is needed: step 4 restored it. These statements
     write no control-audit row, unlike the Workflow; record the re-apply in
     the incident notes instead.
   - **The inbox is not deleted** (the restore point is before its
     `deleteInbox`): run `deleteInbox`'s D1 statements (`src/control.ts`),
     then the three statements above. `<deletedAt>` is the inbox's
     `deleted_at` from step 2's `deleted-inboxes.json`:

     ```sh
     jq -r --arg id '<inboxId>' '.[0].results[] | select(.id == $id) | .deleted_at' deleted-inboxes.json
     ```

     If that file is missing or has no row for the inbox, use the ledger
     entry's `at` instead, and record in the incident notes that the
     inbox's `deleted_at` and its address's `tombstoned_at` are now its
     **purge time**, later than the real `deleteInbox`, which the restore
     lost.

     ```sql
     UPDATE inboxes SET status = 'deleted', deleted_at = <deletedAt>, catch_up_from = NULL
       WHERE id = '<inboxId>' AND status != 'deleted';
     UPDATE addresses SET tombstoned_at = <deletedAt> WHERE inbox_id = '<inboxId>' AND tombstoned_at IS NULL;
     DELETE FROM grants WHERE inbox_id = '<inboxId>';
     ```

     Calling `deleteInbox` again would not do: while the Workflow instance
     with the inbox's id exists, no new purge runs.

   **Keep the gap between the restore and this step short.** Until it runs,
   a purged inbox is back as it was at the restore point:

   - its **purpose** is back. The purge cleared it; it is the organization's
     free text and may hold personal data, readable through Banquinha and,
     while the inbox is active again, by its agents, until the purge
     statements clear it again;
   - if the restore point is before its `deleteInbox`, it is **active** and
     its address accepts mail again. That mail reaches R2, but the purged
     Durable Object refuses it, so it becomes orphaned raw mail that only the
     orphaned raw mail step of the scheduled run deletes (after its 14 days);
     no Workflow run sweeps the prefix again.

   In the rehearsal the gap was about a minute.

6. **`message` and `allowlist` entries need nothing in D1:** messages and
   the allowlist history live in their inbox's Durable Object, which a D1
   restore does not touch. Step 4 kept them in the ledger for any later
   Durable Object restore.

7. **Let the scheduled run catch up.** Control audit rows, dead letters,
   ledger entries past their periods, and principals and credentials due for
   anonymisation all come back with the restore; the next runs remove them
   again, because every period is measured from a stored time.

   With Workers Observability Read on the token, check it in Workers Logs:
   after the next scheduled run, no `inbox.deletion-overdue` event names an
   inbox from step 5. Without it, check again with the next day's alerts.

   One thing they do not remove: the principals and credentials of an
   organization offboarded after the restore point
   ([offboarding.md](offboarding.md), step E, deletes them by hand and no
   ledger entry records it). They come back revoked; repeat step E for
   each such organization, from the support records.

8. Check `getInbox` (through Banquinha) shows `purgedAt` for every inbox from
   step 5, revoke the token, and delete the directory's files
   (`ledger-export.json`, `ledger-reapply.sql`, `deleted-inboxes.json`, the
   migration exports). Keep the two bookmarks in the incident notes.

## Durable Object restore

**There is no restore entry point in the code.** A Durable Object restore
uses the storage API from inside the object
(`ctx.storage.getBookmarkForTime()` and
`ctx.storage.onNextSessionRestoreBookmark()`), and `InboxDO` exposes no such
method. Restoring an inbox means a reviewed change that adds one, deployed
for the purpose. That change also carries a call to the object's
`redactPolicyEntries(pairs)` for step 3; it has no provisioning method, so
Banquinha cannot call it. That change and the restore must follow these
rules:

1. **Never restore the Durable Object of a purged inbox** (rule 3). Before
   anything else:

   ```sql
   SELECT status, purged_at FROM inboxes WHERE id = '<inboxId>';
   SELECT at FROM erasure_ledger WHERE inbox_id = '<inboxId>' AND kind = 'inbox';
   ```

   Stop if the inbox is deleted, purged, or has an `inbox` ledger entry.
   A restore to a bookmark from before the purge may well bring the data
   back. The live deletion check (#70) covered the purge, not point-in-time
   recovery, so do not find out on production.

2. **Re-apply the inbox's `message` entries** written at or after the
   restore point (rule 2), going back one hour as in the D1 section's
   step 4 (the scheduled run dates agent-deletion entries by its scheduled
   time):

   ```sql
   SELECT at, message_ids FROM erasure_ledger
     WHERE inbox_id = '<inboxId>' AND kind = 'message' AND at >= <restore point in epoch milliseconds> - 3600000
     ORDER BY at;
   ```

   Erase those ids again through the provisioning method
   `eraseMessages({ inboxId, messageIds })`, at most 500 ids per call, with
   a context of an owner or admin of the inbox's organization, not
   impersonating; this is a call Banquinha makes, as there is no operator
   path. Ids already gone are counted as `skipped`. Each call writes a new
   ledger entry, which is harmless.

3. **Re-apply the inbox's `allowlist` entries** written at or after the
   restore point (rule 2). A by-sender erasure replaced the sender's address
   with `<erased>` in the allowlist history; the restore brought the address
   back, and step 2's erasure by ids does not touch the history.

   ```sql
   SELECT at, entries FROM erasure_ledger
     WHERE inbox_id = '<inboxId>' AND kind = 'allowlist' AND at >= <restore point in epoch milliseconds> - 3600000
     ORDER BY at;
   ```

   Concatenate the `entries` arrays (each a `[changeId, position]` pair) and
   pass them, through the reviewed change, to the restored object's
   `redactPolicyEntries(pairs)`. It returns how many entries it erased again;
   a pair already erased, or naming no entry, counts 0. It writes no ledger
   entry: the ones read here stay.

   Run it straight after the restore, before anyone changes the inbox's
   allowlist. Change ids are not reserved: a row written after the restore
   point is gone, and a new allowlist change could take its id, so a pair
   applied late could blank an entry of that new change instead. If the
   allowlist did change in between, compare the history rows the pairs name
   with their `changed_at` before applying. The current allowlist is not touched, as
   the erasure never touched it.

4. **Re-apply the restores of agent deletions** (ADR 0018). A message an
   agent deleted and an owner or admin restored after the restore point is
   pending deletion again, and the next maintenance call erases it once its
   original deletion is 24 hours old, which may be at once. The restore
   writes no ledger entry; its control-audit row holds the restored ids:

   ```sql
   SELECT at, details FROM control_audit
     WHERE method = 'restoreMessages' AND target_id = '<inboxId>' AND outcome = 'ok'
       AND at >= <restore point in epoch milliseconds> - 86400000
     ORDER BY at;
   ```

   Compare each row's `restoredIds` with the restored object's pending
   deletions (`findMessages` with `kind: "pending_deletion"`, through
   Banquinha, gives each one's deletion time): restore an id again only
   when the audit row is later than the id's pending deletion, as a later
   deletion is the agent's own and stands. The reviewed change makes these
   `restoreMessages` calls straight after the restore, before the object
   serves a maintenance call.

5. **R2 is not restored** (it has no versioning), so a restored message whose
   raw mail was deleted has a row and no content (what agents see for it is
   untested). Step 2 or retention removes the row.

6. **Mail past its retention period comes back** too; the inbox's next
   maintenance call deletes it again.

If both D1 and a Durable Object are restored, do D1 first (all of the
section above), then the Durable Object, reading the ledger from the
restored and re-applied D1.
