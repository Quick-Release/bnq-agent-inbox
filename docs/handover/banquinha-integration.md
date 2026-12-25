# Handover: what Banquinha builds before its first client inbox

For whoever builds the integration in Banquinha's repository
(`Quick-Release/banquinha`). Banquinha does not call this service yet. This
page lists the smallest integration that is safe for the first client
organization: what to bind, which methods to build, the rules each call must
follow, and the checks that prove it on the test stage. Decided on the go-live
map ([#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84),
ticket [#96](https://github.com/Quick-Release/bnq-agent-inbox/issues/96)).

The contract itself is
[`src/contract/provisioning.ts`](../../src/contract/provisioning.ts); this page
never restates its types. Background: ADR 0004 (the binding), ADR 0006
(principals and credentials), ADR 0007 (sender policy and quarantine), ADR 0010
(data protection).

## 1. Binding and contract

- **Bind** the dashboard Worker to the service's named entrypoint
  `ProvisioningEntrypoint`, with props `{ "caller": "banquinha-dashboard" }`.
  The service is `bnq-agent-inbox-skeleton` for the test stage and
  `bnq-agent-inbox-production` for production; nothing else changes between
  them. There is no public provisioning API.
- **Copy the contract file as is** into `@banquinha/contracts`; it has no
  imports. Check its SHA-256 in Banquinha's CI against the copy in this
  repository, so a contract change can't slip through. Changes here are
  always compatible (new methods, optional fields, or a new `schemaVersion`
  accepted alongside the old) and carry the `contract-change` label.
- **Build the context on the server, from the session**, never from the
  browser: `organizationId`, `actorUserId`, `actorRole`, `impersonating`,
  `requestId` (ids match `SAFE_ID_PATTERN`). The service trusts the context:
  a tenant-resolution bug in Banquinha would reach another organization's
  inboxes.
- **Every call answers a result, never throws** for expected failures:
  `{ ok: true, … }` or `{ ok: false, error: { code, message, reason? } }`.
  The codes are `not_found`, `invalid_input`, `address_unavailable` (with
  `reason` `invalid`, `reserved` or `taken`), `limit_reached`,
  `invalid_state`, `forbidden` and `unavailable`. Show `unavailable` as
  "try again"; repeat a call only where the method says it is safe.

## 2. Methods to build before the first client inbox

| Area | Methods | What the UI must do |
| --- | --- | --- |
| Inboxes | `isAddressAvailable`, `createInbox`, `getInbox`, `listInboxes`, `getInboxStatus`, `deleteInbox` | Create with a `purpose` (required) and an optional `retentionDays` (7 to 730, default 90). Explain `address_unavailable` by its reason. Show `needsHuman` from `getInboxStatus`. After `deleteInbox`, show the inbox as deleting until `getInbox` returns `purgedAt`; that is the organization's proof of deletion. |
| Senders | `getSenderPolicy`, `addAllowlistEntries`, `removeAllowlistEntries`, `listQuarantine` | New inboxes accept only allowlisted senders; everything else is quarantined. Adding a sender to the allowlist is the only way to release that sender's quarantined mail (ADR 0007); there is no per-message release. Quarantine listings show metadata only. Never render quarantined content. |
| Agent access | `createPrincipal`, `issueCredential`, `setGrant`, `revokeCredential`, `deletePrincipal` | The token in `issueCredential`'s reply appears **once**: show it once, never store or log it. Revoke on request, and when a principal is deleted. |
| Data-subject requests | `findMessages`, `eraseMessages` | Owners and admins only, never while impersonating (the service refuses otherwise). `findMessages` returns metadata only: per message, besides its kind, size and agent state, its current labels (`labels`; removed labels are not listed), the agent principals that read it with their first and last read (`readers`), and how many decisions agents recorded on it (`decisions`, a count), all empty or 0 for quarantined mail and stubs (the three fields are optional in the contract; a missing value means a provider older than them, not empty or 0). For an access request, show these to the organization; the decisions' text never reaches Banquinha, so the organization lists it through its own agent with the agent API's `list_decisions` (an agent with the `read` grant on the inbox). `eraseMessages` takes at most 500 ids or one sender per call and pages with `more`; it returns each erased message's readers for Art. 19. By sender, it also replaces that exact address with `<erased>` in the allowlist history and returns how many entries it replaced (`allowlistEntriesErased`, 0 on later calls; the field is optional in the contract, and a missing value means a provider older than it, not 0); the current allowlist entry stays, so offer removing it (`removeAllowlistEntries`) as the organization's separate choice. On `unavailable`, repeat the call. For raw copies of messages, the organization asks support, which follows the [access-copy runbook](../runbooks/access-copy.md). |

**Can follow after go-live:** `updateInbox` (changing purpose or retention),
`pauseInbox`/`resumeInbox`, `setPolicyMode`, `rotateCredential`,
`listPrincipals`, `listCredentials`, `listGrants`, `removeGrant`, and the
audit readers `listInboxActivity`, `getInboxUsage` and `listControlAudit`.

### Feed subscriptions (can follow after go-live)

An inbox can follow RSS, Atom and JSON feeds
([ADR 0016](../adr/0016-feed-items-as-a-second-message-source.md)). The
subscription's first successful fetch records what the feed lists and
delivers none of it; every entry that appears after that fetch arrives in the
inbox as a **feed item**, a delivered message of its own. An entry published
between the add and that fetch (usually within 15 minutes, longer if the
first fetches fail) is not delivered. Three methods, each with `schemaVersion: 1`:

| Method | Access | What the UI must do |
| --- | --- | --- |
| `addFeedSubscription` | write (owners and admins, never while impersonating) | Takes the inbox id and the feed URL; returns the subscription at once, without fetching. The first fetch is due straight away and happens at the next scheduled run (every 15 minutes). Idempotent per `requestId`: a retry returns the subscription the first call created, or `invalid_state` if it has since been removed. Show the failure: `invalid_input` for a URL the rules refuse (not HTTPS, an IP address or `localhost`, a single-label or local host name, a user name or password, a non-default port, one of the service's own domains or custom mail domains, over 2,048 characters) or one the inbox already follows; `limit_reached` past 10 subscriptions on the inbox; `invalid_state` unless the inbox is active (paused or deleting); `not_found`; `forbidden`. |
| `listFeedSubscriptions` | read (every role) | Oldest first, not paged. Per subscription: `subscriptionId` (what remove takes), `inboxId`, URL, `status`, `lastFetchedAt`, `lastSuccessAt`, `lastError`, `movedTo` (only while `moved`) and `createdAt`. `lastFetchedAt` stays `null` until the first fetch; show the subscription as waiting until then. `invalid_state` for a deleted inbox. |
| `removeFeedSubscription` | write (as add) | Stops fetching. Feed items already delivered stay until their retention period ends. Repeatable: removing one that is not there is `ok`. |

- **Statuses:** `active` (fetched on schedule), `failing` (5 failures in a
  row; still retried, and back to `active` on the next success), `disabled`
  (failing for 3 days; no longer fetched), `gone` (the publisher answered
  `410`; no longer fetched), `moved` (a permanent redirect to another host;
  not fetched). For `disabled` and `gone`, offer removing it. For `moved`,
  show `movedTo` and offer adding it as a new subscription: the organization
  confirms the new host itself, the service never follows it on its own.
  Re-adding a `disabled` feed means removing it and adding it again.
- **Error reasons** (`lastError`, a closed list in the contract): `timeout`,
  `network_error`, `http_status`, `too_large` (over 2 MiB), `too_many_entries`
  (over 1,000), `invalid_feed`, `url_refused` (the feed's own URL now names
  one of the service's domains, such as a custom mail domain added since;
  remove the subscription), `redirect_refused`, `too_many_redirects`,
  `platform_refused` (Cloudflare refused the target) and `rate_limited`
  (`429` or `503`). Show them as hints; none needs action until the status
  changes.
- **Every add and remove is in the control audit** with the acting user
  (target `inboxId/subscriptionId`; the URL without its query string).
  Deleting an inbox removes its subscriptions; a paused inbox's feeds are not
  fetched until it resumes.
- **Agents can only list subscriptions** (`list_feed_subscriptions`), never
  add or remove them, so text injected into a message can't make the service
  fetch a URL. Adding feeds is Banquinha's alone.
- **`source` is wider.** Agents see `source: "feed_item"` beside
  `"inbound_email"`, with `auth: null` and a `feed` block (subscription id,
  feed URL, item URL) instead of mail authentication; `trust` stays
  `untrusted_sender_content`. If Banquinha reads or shows the agent API's
  message shapes anywhere, it must accept both values. `findMessages` and
  erasure by sender match mail only (feed items have no sender address);
  erasure by message id covers feed items.
- **Acceptance check on `skeleton`:** add a public feed to an inbox; after
  the next scheduled run (at most about 15 minutes) `listFeedSubscriptions`
  shows it `active` with `lastSuccessAt` set. Add the same URL again (`invalid_input`), and an
  `http://` URL (`invalid_input`). Remove it; it is gone from the list, and
  `listControlAudit` shows the add and the remove with the acting user.

### Agent deletion (can follow after go-live)

An organization can let an agent delete the messages it has finished with
([ADR 0018](../adr/0018-agent-deletion-scope.md)), for inboxes the agent
owns end to end. The contract hash with this change is
`b4cf4570dff0bc640910c685f4a2a413e5d67ab2b7119a8e359969523506551a`; copy
the file again before building any of it.

- **Granting.** `setGrant` takes a third scope, `delete`, and only together
  with both others: `["read", "act", "delete"]`, in any order. `delete`
  with only one of them, or alone, is `invalid_input` ("delete requires read
  and act"). Offer it as a separate, opt-in choice per inbox, never as a
  default: existing grants never gain it. `listGrants` shows it.
- **What the agent can do.** Delete one message at a time, by id, and only
  a message whose agent state is `processed` or `ignored`. A `new` or
  `needs_human` message is refused, so a message a person was asked to look
  at is never deleted by an agent. Each deletion is an act: it spends the
  agent's daily act budget and appears in `listInboxActivity` as operation
  `delete_message` (details `{ state }`), with the outcome `invalid_state`
  for a refusal by state.
- **The 24-hour window.** A deleted message disappears from every agent view
  at once and is **pending deletion**. The scheduled run erases it once it
  has been pending 24 hours, normally within 15 minutes after that, as an
  erasure by id would. Until that erasure has run, even if it runs late, an
  owner or admin can undo the deletion. Pending messages still count in
  `getInboxStatus`'s storage use, and retention still deletes one whose
  retention period ends first.
- **`findMessages`** lists a pending message with `kind:
  "pending_deletion"` and `pendingDeletion: { principalId, deletedAt }`
  (the agent that deleted it and when; set only for that kind); its state,
  labels, readers and decisions are reported as for a delivered message. A
  `switch` over `kind` must handle the new value. It still searches by
  sender only, so a pending feed item (which has no sender) is not listed.
- **`restoreMessages`** (`schemaVersion: 1`, the inbox id and 1 to 500
  message ids): owners and admins, never while impersonating, like
  `eraseMessages`. It returns `{ restored, skipped }`. A restored message
  comes back to agents exactly as it was (state, labels, decisions,
  position in the feed: agents that already read past it are not shown it
  as new mail), and the agent can delete it again. Ids already erased,
  unknown, or not pending deletion are counted in `skipped`, never an error:
  show "N restored, M could not be restored (already erased or not
  deleted)". Repeating the call is safe. Another organization's inbox is
  `not_found`; a deleted inbox is `invalid_state`.
- **Audit.** Each `restoreMessages` call is in `listControlAudit` with the
  acting user (details `{ requested, restored, skipped }`). Each erasure of
  pending messages appears there as a row with no acting user, caller
  `scheduled` and method `eraseAgentDeletions`, details `{ erased,
  readers, principals }` (readers as a count; `principals`, the deleting
  agents' ids). The erasure ledger records the ids with the deleting
  principal. No reader list is returned for these erasures: no data-subject
  request is involved.
- **Acceptance check on `skeleton`:** grant an agent `read`, `act` and
  `delete` on an inbox (and see `delete` alone refused). With the agent,
  mark a delivered message `processed` and delete it
  (`DELETE /v1/inboxes/:inboxId/messages/:messageId?expected_version=N`
  with an `Idempotency-Key`, or the MCP tool `delete_message`): it is gone
  from the agent's list, and `findMessages` for its sender shows it as
  `pending_deletion` with the agent's principal. `restoreMessages` with its
  id returns `restored: 1`; the agent sees it again with its state. Delete
  it again and leave it: after 24 hours and the next scheduled run,
  `findMessages` no longer lists it, `restoreMessages` skips it, and
  `listControlAudit` shows the `restoreMessages` call with the acting user and an
  `eraseAgentDeletions` row.

### Attended inboxes: the mail screen

People read and answer the mail of an **attended inbox**
([ADR 0019](../adr/0019-attended-inboxes.md)). Contract hash:
`79c96a44a276b3c572b88b203c12690701d8f8beb70bc8b8f03f4a7319ce8709`.

- **Pages:** `/admin/mail` (the alert links to it) and one page per message.
  Offer them only to owners and admins of an organization for which
  `listAttendedInboxes` returns something; the service refuses everyone else.
- **List** (`listAttendedMessages`): views `waiting`, `set_aside`, `handled`.
  Always show `waiting`'s count. Mark `senderVerified: false` beside the
  address, in words, not only by colour. Show `answerBy` as the legal limit for
  a privacy request.
- **Message** (`getAttendedMessage`): show `text` as plain text with its line
  breaks. Warn when `textFromHtml` ("may hold hidden text"), `textTruncated`
  (offer the original), `contentDropped`. Show `answerTo` beside the answer box
  when it differs from `fromAddress`.
- **Drafts and set-aside mail** (ADR 0020): both come from an AI, so say so, in
  words, in the list of set-aside mail and beside each draft. A draft marks what
  the person must fill in as `[confirmar: …]`: don't send an answer that still
  contains one. Nothing tells people about set-aside mail, so show that list's
  tab always.
- **Files** (`openAttendedFile`): stream through a server route as
  `application/octet-stream`, `Content-Disposition: attachment`,
  `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`. Ask before
  downloading a `risky` file. No previews.
- **Answer** (`answerAttendedMessage`): one `requestId` per written answer, made
  when the form opens and kept across retries; `expectedAnswers` is the number
  of `answers` on the page. Keep the text in the form until `sent`. If the person
  edits the text after a failed try, use a new `requestId`. `changed`:
  reload and show the other answer. `not_delivered` and `no_recipient`: nothing
  was sent. `unconfirmed`: say that it may have gone out, and let the
  person decide; sending again takes a new `requestId`.
- **Close** (`closeAttendedMessage`) and **proof** (`recordPrivacyRequest`):
  confirm both; the proof can't be changed or deleted for 10 years.
- **Pause and delete:** `pauseInbox` and `deleteInbox` answer `invalid_state` for
  an attended inbox, whoever calls; only an operator stops one. Don't offer them.
- **Never:** render HTML, load anything the mail names, turn its links into
  clickable ones, or put an address, name, subject, text, filename or answer in
  a log, trace, analytics event, error report, URL or page title.

## 3. Rules every caller follows

- **One caller per organization context.** Never call with an
  `organizationId` the session's user doesn't belong to.
- **`impersonating: true`** whenever support acts as a user. The service
  refuses writes and data-subject methods while impersonating.
- **Banquinha never sees delivered mail content,** except on attended inboxes
  (section 2, "Attended inboxes"). No other method returns it, and
  the UI must not try to obtain it some other way.
- **Limits are values, not errors to retry blindly:** `limit_reached`
  (inboxes, principals, credentials, creates per day) is shown to the user.

## 4. Acceptance checks on `skeleton`

Banquinha's test or preview environment binds to `bnq-agent-inbox-skeleton`
(mail domain `quickcloud.dev`). The integration is ready for production when
each of these passes through Banquinha's own UI:

1. The contract hash check passes in Banquinha's CI.
2. Create an inbox. A taken name and a reserved name each show their reason.
3. Allowlist a sender and send mail from it: it is delivered, and
   `getInboxStatus` counts it. Mail from another sender appears in the
   quarantine listing.
   Allowlisting that sender releases it.
4. Create a principal, issue a credential (token shown once), grant it the
   inbox, and read the mail with it through the agent API
   (`https://agent-inbox.quickcloud.dev`). Revoke it; the next read is refused.
5. `findMessages` for a sender lists its messages; `eraseMessages` for one of
   them removes it, and `findMessages` no longer lists it.
   Then allowlist a sender, deliver one of their messages, and with an agent
   read it, label it and record a decision on it: `findMessages` for that
   sender shows the label, the agent's principal id among the readers and
   `decisions` at least 1. Erase by that sender: `allowlistEntriesErased` is present and at least 1, `findMessages` lists
   nothing for them, and `getSenderPolicy` still shows them on the
   allowlist.
6. A user with role `member` or `viewer`, and any impersonated session, is
   refused the data-subject methods and the writes.
7. Delete the inbox; the UI shows it deleting, then purged (`purgedAt`)
   within about 20–30 minutes.

## 5. Then production

The go-live spec carries the order: production stack deployed, `bnq.pt`
cutover done, then Banquinha's production binding switched to
`bnq-agent-inbox-production` and the first client inbox created. Nothing on
this page changes for production except the service name. Before that inbox,
the organization has signed the DPA and received the
[organization notice](organization-notice.md) (#101); the UI's wording on
quarantine, credentials, retention and erasure should match it.
