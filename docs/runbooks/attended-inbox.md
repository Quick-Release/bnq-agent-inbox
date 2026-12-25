# Runbook: attended inboxes

An attended inbox is read and answered by people in Banquinha
([ADR 0019](../adr/0019-attended-inboxes.md)). Keep the domain, organization
and people's addresses in private evidence, never in issues or PRs.

## Before opening an address

- The address is in the stage's `attendedAddresses` (`stages.ts`) and that code
  is deployed. The Worker can't send from any other address.
- Its domain is onboarded for Email Sending in the account, and nothing else
  receives or sends as that address.
- Email Sending's **Email preview** is on by default for a new domain and keeps
  the full content of sent mail for about 7 days, for every service that sends
  from it. Turn it off, unless the domain's owner wants it and the privacy notice
  says so: `PATCH /zones/<zone>/email/sending/subdomains/<id>` with
  `{"preview_enabled": false}` (token: account Email Sending Write).
- Banquinha's mail screen is live for the organization, and each person who will
  answer is an owner or admin there.

## Open it

1. Register the domain and its recipients ([custom-mail-domain.md](custom-mail-domain.md)).
   For a reserved contact name, also list it in `contactNamesConfirmed`. Do not
   change DNS or routing yet.
2. Create each inbox through provisioning, `policyMode` `any_authenticated`,
   with the retention the organization chose. Create no agent grant.
3. Make it attended. Private JSON, mode `0600`; the token needs account D1
   Read/Write and Workers Scripts Read:

   ```json
   {
     "stage": "skeleton",
     "databaseId": "<control database UUID>",
     "inboxId": "<inbox id>",
     "organizationId": "<organization id>",
     "operatorUserId": "<operator id>",
     "alertAddresses": ["<where a person is told that mail waits>"],
     "senderName": "<name on answers>"
   }
   ```

   ```sh
   node scripts/attend-inbox.mjs --config /private/inbox.json          # checks and plans
   node scripts/attend-inbox.mjs --config /private/inbox.json --apply
   ```

   **Do this before mail can arrive:** a message stored earlier has no thread
   and never shows in the screen. Run it again to change people or the name.
4. Switch the routing on, as the custom-domain runbook says. **If another service
   owns an address on the domain, don't use the catch-all:** it would take that
   address too. Create one literal rule to the Worker per attended address and
   leave the catch-all as it is. A `+tag` address then isn't routed.
5. From an outside mailbox nobody approved, send a message. Check that it is in
   the screen, the alert arrived without content, the answer arrives from the
   public address with SPF, DKIM and DMARC passing, and closing works.

## Switch the assistant on or off

The assistant sorts mail and drafts answers with Workers AI
([ADR 0020](../adr/0020-assistant-for-attended-inboxes.md)). It is off by
default. **Before switching it on in production:**

- The published privacy notice tells the people who write to that address that an
  AI reads their mail. Then add `"noticePublished": true` to the private JSON.
- The quality test passes on the deployed code, all four sets:

  ```sh
  node scripts/run-assistant-quality.mjs --set tuning --drafts
  node scripts/run-assistant-quality.mjs --set held_out --drafts
  node scripts/run-assistant-quality.mjs --set fresh --drafts
  node scripts/run-assistant-quality.mjs --set last --drafts
  ```

  It sends only made-up mail. The token needs account Workers AI Read.
- The address is in the stage's `assistedAddresses` (`stages.ts`).
- The account's AI Gateway has no log of the calls (there should be none: the
  Worker doesn't use a gateway).

```sh
node scripts/attend-inbox.mjs --config /private/inbox.json --assistant on          # checks and plans
node scripts/attend-inbox.mjs --config /private/inbox.json --assistant on --apply
```

Only mail that arrives after that is read. `--assistant off --apply` stops it
before the next message; drafts already written stay. After switching it on, tell
the people who answer to look through "Sem resposta necessária" regularly: no
alert covers it.

## Read a proof document

Mint a one-hour token with account `Workers R2 Storage Read`. List and read
`privacy-requests/` in `bnq-agent-inbox-<stage>-privacy-proof` (EU
jurisdiction), then revoke the token. Production documents can't be changed or
deleted for 10 years. Record nothing there while testing on production.

## Stop

Disabling the domain stops new mail; people can still read and answer what is
stored. Banquinha can't pause or delete an attended inbox. To do that, answer or
close what waits, then give the inbox back and pause or delete it as any other:

```sh
node scripts/attend-inbox.mjs --config /private/inbox.json --release --apply
```

A released inbox is no longer shown to people, waiting mail included. Deleting
it deletes that mail and retires the address for good.
