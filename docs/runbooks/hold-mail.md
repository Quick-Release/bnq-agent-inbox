# Runbook: hold all incoming mail

The hold switch (#134; mechanism chosen in the go-live spec, #129) makes
`email()` refuse every mail before it does anything else: before the size
check, the address lookup, the rate limit and any write. Email Routing answers
the sender `421 4.3.0`. The sender keeps the mail and retries, for days.
Nothing is stored and nothing bounces. Releasing the hold lets the next
retries in.

Use it during an incident when mail is being lost or stored wrongly and you
need time to fix it. Mail the hold delays is not lost, unless the hold lasts
longer than a sender keeps retrying (often 4–5 days; it varies by sender).

The flag is `hold_mail` in the one-row `service_settings` table in the
control D1 (migration `0010`). It is off by default. Alchemy never touches
the row, so a later deploy keeps the flag as you left it. Flipping it needs
no deploy.

**Production: person-only.** On `production`, only a person turns the hold
on or off, never an agent. On `skeleton`, anyone may, for a rehearsal.

## While the hold is on

- **`email-failures` fires.** Each held mail is a failed `email()`
  invocation, so the Monitor counts it. This is expected; the Monitor's query
  is not changed for it. Tell held mail from real failures by the log event:
  a held mail logs `email.held` (warn) with the inbox id when the recipient
  has an inbox, and nothing else about the mail.
- **Alert mail sent to an address in the held domain is held too.** On
  `skeleton`, `alerts-agent@quickcloud.dev` is itself an inbox, so its alert
  mail is delayed until the hold ends. Read alerts in a mailbox outside the
  domain while the hold is on.
- Agents can still read and act on what is already stored. The queue
  consumer, the scheduled run and provisioning are not affected.

## Hold or release

1. Mint a narrow, short-lived token as in
   [cloudflare-credentials.md](../agents/cloudflare-credentials.md):
   `--account "D1 Write"` (enough to read and write; proven on `skeleton`),
   `--hours 1`. Store it in the stage's Sigillo env (for example as
   `HOLD_MAIL_CLOUDFLARE_API_TOKEN`) and keep the id it prints for revoking.
2. Run the one command, with `1` to hold or `0` to release. `<stage>` is
   `skeleton` or `production`. It sets the flag and prints it back:

   ```sh
   sigillo run -p <SIGILLO_PROJECT_ID> --env <stage env> --command \
     'CLOUDFLARE_API_TOKEN=$HOLD_MAIL_CLOUDFLARE_API_TOKEN npx wrangler d1 execute bnq-agent-inbox-<stage>-control --remote \
        --command "UPDATE service_settings SET hold_mail = 1 WHERE id = 1; SELECT hold_mail FROM service_settings"'
   ```

   Check the output shows `"changes": 1` and the `hold_mail` you set. The
   next mail sees it at once: every `email()` reads the flag.
3. Revoke the token when the hold is released (`DELETE
   /accounts/<account>/tokens/<id>` with the token manager).

To check the flag without changing it, run the same command with only
`SELECT hold_mail FROM service_settings`.

## Checking it works

- **The Worker:** Workers Logs show an `email.held` event for each attempt,
  and the invocation's outcome is `exception`.
- **The sender:** for test mail sent through Email Sending
  (`scripts/send-test-mail.mjs`), the GraphQL dataset `emailSendingAdaptive`
  shows the delivery attempts with `errorDetail` `421 4.3.0 …`.
- **After the release:** the next retry is accepted (`email.accepted`, then
  `consume.stored`). Retries are spaced by the sender; the first ones come
  seconds to minutes apart, later ones hours apart, so the last held mail
  can arrive hours after the release.

## If the flag cannot be read

A failed read of the flag (D1 down, the row missing) makes `email()` fail the
same way, so mail is deferred, not accepted unchecked. If the row is ever
missing, put it back with
`INSERT INTO service_settings (id, hold_mail) VALUES (1, 0)` (or `1` to hold).

## Rehearsal

Rehearsed on `skeleton` on 2026-12-10 (#134), with a token that had only
`D1 Write`:

1. Hold on at 11:25 UTC (`"changes": 1`, `hold_mail` 1).
2. A test mail to `smoke-inbox@quickcloud.dev` through Email Sending was
   tried at 11:25:27, 11:25:39 and 11:26:49. `emailSendingAdaptive` showed
   each as `deliveryFailed` with `421 4.3.0 Upstream error`; Workers Logs
   showed an `email.held` with only the inbox id each time, and nothing
   stored. `skeleton`'s own alert mail to `alerts-agent@quickcloud.dev` was
   held the same way.
3. Hold off at 11:29:03.
4. The sender's next retry came at 11:37:50, about 9 minutes after the
   release: `email.accepted` and `consume.stored`. The held alert mail was
   stored at 11:37:34.
