# Move a custom domain's incoming mail to Agent Inbox

Use the existing staged rehearsal conventions: exact reviewed release, private
target file, synthetic inputs, bounded delivery checks, sanitized counts and
scoped cleanup. Production writes require the owner's authorization. Keep
organization/domain identity in private evidence, never in public issues or PRs.

The operator must control the mail zone **in the same Cloudflare account as the
Worker**. Verify that through the API; matching nameservers are not proof of an
account. If the zone is elsewhere, stop before DNS changes and resolve access
and account placement. Do not silently move the whole DNS zone or deploy an
unauthenticated cross-account mail relay.

Before registration, inventory all addresses, aliases, forwards, catch-all
delivery and outbound users with the owner. Save a private snapshot of the old
MX, SPF, DKIM, DMARC, routing settings and rules. Existing mailbox credentials
are not evidence of domain-administrator access. Preserve old archives and
SMTP: this service receives mail and supplies agent read access; it does not
provide IMAP or outbound SMTP. Retain the old provider's SPF authorization while
it still sends. Never publish a second SPF record.

## Deploy and register

1. Deploy reviewed code to `skeleton` with Alchemy (migration 0012 is included).
   Rehearse a synthetic custom domain registration, provision, delivery,
   quarantine and agent read, including cross-organization refusals. Remove only
   the run's inbox, grants, credentials and temporary caller. Keep tombstones
   and operator audit evidence.
2. Merge, wait for successful exact-main `check` CI, and deploy production with
   Alchemy. Confirm its live `CUSTOM_MAIL_DOMAINS_VERSION` is `1`, the expected
   control DB is bound, the original primary domain is unchanged and old inboxes
   still list correctly. Do not register any custom domain on the old Worker.
3. Create a private JSON config, mode `0600`, outside tracked source:

   ```json
   {
     "stage": "skeleton",
     "accountId": "<32-character account id>",
     "databaseId": "<control database UUID>",
     "zoneId": "<custom zone id>",
     "domain": "publication.example",
     "organizationId": "<organization id>",
     "operatorUserId": "<operator id>",
     "recipients": ["editorial"],
     "recipientInventoryConfirmed": true
   }
   ```

   A reserved contact name such as `suporte` is refused unless the config also
   lists it in `"contactNamesConfirmed": ["suporte"]` (ADR 0019).
4. Mint an expiring registration token (`docs/agents/cloudflare-credentials.md`)
   with account D1 Read/Write and Workers Scripts Read, and Zone Read/DNS Read
   on **only the custom zone**. Inject it as `CLOUDFLARE_API_TOKEN` together with
   the exact `CLOUDFLARE_ACCOUNT_ID`. The token manager must never be used for
   these resource calls.
5. Run the checked read-only plan, then apply the same reviewed config:

   ```sh
   node scripts/register-custom-mail-domain.mjs --config /private/domain.json
   node scripts/register-custom-mail-domain.mjs --config /private/domain.json --apply
   ```

   The tool validates canonical domains, reserved names, confirmed inventory,
   exact zone/account/database/Worker, immutable registration and every host
   collision. A network failure stops it. It writes registration disabled, the
   approved recipients and an operator audit, then enables last. A partial write
   is retried using the same config; it never falls back to the shared domain.
   Repeating a complete registration is read-only. Adding recipients requires
   disabling intake first (`--disable --apply`, see rollback below), an expanded
   confirmed inventory and a new check; then `--apply` approves them and
   re-enables. Mail to the domain is refused while it is disabled.
6. Through Banquinha's existing authenticated provisioning boundary create the
   new inbox, with its requested retention. Inspect the returned full address.
   Keep the default sender policy until explicitly changed; a receiving address
   is not an instruction to trust that sender. Configure a narrowly scoped reader
   for this inbox and store its credential in Sigillo. Do not rename or silently
   transfer an old shared-domain inbox.

## Cut over and verify

Use a separate short-lived token scoped to the custom zone, with Zone Read,
Zone Settings Read and Write, DNS Read and Write, and Email Routing Rules Read
and Write. Without Zone Settings, enabling Email Routing
(`POST /zones/<zone>/email/routing/dns`) fails with "Authentication error". Preserve unrelated
DNS and literal routing rules; never retarget the stack's primary-zone catch-all.
If another service owns an
address on the domain, use one literal rule per approved recipient instead of
the catch-all, and leave the catch-all as it is ([attended-inbox.md](attended-inbox.md)).
Otherwise install the custom zone's catch-all to the verified Worker after confirming only
the approved recipients should be accepted. Unknown recipients are rejected by
the Worker. Stage routing while the old MX remains active where the API allows;
then replace only the old provider's MX with Cloudflare's required records.
Merge required SPF mechanisms into the existing record. Verify the Cloudflare
Email Routing API reports enabled and its required DNS is satisfied.

Once Email Routing is enabled, the zone's MX records are managed by it: manual
MX writes fail with `890190 This zone is managed by Email Routing`. Enabling it
(`POST /zones/<zone>/email/routing/enable`) after the old MX are removed creates
Cloudflare's three MX itself; add the `cf2024-1._domainkey` record and merge the
SPF include first. In the first production cutover (2026-12-13) the zone had no
MX for under a minute between removing the old ones and enabling.

Wait a few minutes after setting the catch-all before any test mail. In the
`skeleton` rehearsal (2026-12-13), mail sent about a minute after the catch-all
was set got Cloudflare's own `550 5.1.1 Address does not exist` and never
reached the Worker; mail sent 20 minutes later was handled. A hard bounce also
puts the recipient on Email Sending's suppression list for the sending domain,
and later sends to it are silently dropped (no event, `queued` empty). Remove
that run's suppressions (`DELETE /accounts/<account>/email/sending/suppressions/<id>`)
before resending.

Send a bounded synthetic message from an authorized test sender, verify its
envelope domain, queue/storage completion and expected sender-policy outcome,
then read it with the scoped agent credential. Exercise Dashboard listing and
the real grant boundary. Save only opaque IDs, timestamps, statuses and counts
in shareable evidence. Keep the identity-bearing DNS snapshot private.

MX caches can keep sending to the old provider until its previous TTL expires;
keep that mailbox active and check it during overlap. Stored mail is not copied
automatically. Retire the unused shared-domain inbox only after its replacement
is verified and its grants are safely narrowed. Revoke temporary tokens, callers
and probe sessions. Keep the scoped reader token with its rotation date.

For rollback, disable the domain with the same config, then restore exactly
the saved MX and SPF/routing changes and verify old delivery:

```sh
node scripts/register-custom-mail-domain.mjs --config /private/domain.json --disable
node scripts/register-custom-mail-domain.mjs --config /private/domain.json --disable --apply
```

Disabling needs only account D1 Read/Write and Workers Scripts Read (no zone
access, so it works when the zone is unreachable). It checks the stage's
database and Worker and the exact registration, sets `enabled = 0`, then writes
an operator audit row (`disableMailDomain`). New mail to the domain is refused
and new inboxes on it are `unavailable`; registration, approvals, inboxes and
stored mail stay. A rerun after a failed audit writes only the audit row; once
disabled and audited it changes nothing. Running the registration with
`--apply` again re-enables the domain with a new audit row. Do not delete the archive, domain registration or address tombstones.
Once custom addresses exist, an old Worker that ignores domains is unsafe:
hold intake and deploy a forward fix instead of rolling its code back.
