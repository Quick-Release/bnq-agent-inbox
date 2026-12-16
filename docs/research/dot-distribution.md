# Distributing a hosted inbox plugin without client uploads

2026-12-16. Documentation review and proposed release path.

**Selected path.** Start with [Add custom MCP server](../clients/chatgpt.md)
on ChatGPT web for eligible accounts. [ADR 0015](../adr/0015-chatgpt-custom-mcp.md)
limits setup to the pilot until independent authorization is ready.
Managed customers can later ask their admin to register the server once.
A reviewed public listing remains an option for simpler discovery across
independent accounts. The sources below establish no general private
install link across unrelated personal accounts.

## What is proven here

[ADR 0014](../adr/0014-private-dot-oauth.md), [OAuth](../../src/dot-oauth.ts)
and the [four read tools](../../src/agent-mcp.ts) support one approved inbox,
one principal and [one session slot](../../migrations/control/0013_dot_oauth.sql).
A second approval displaces the first. Never
distribute the pairing code or client secret. The [staging rehearsal](README.md#next-up)
used a synthetic client. Real Dot use, refresh and scheduled checkpoints remain
unverified. The [pilot](../runbooks/private-dot.md) requires reconnection within
30 days.

## Who can connect without uploading a ZIP?

- **Personal account.** [Dot access](https://learn.chatgpt.com/docs/dots#access)
  includes eligible adult Pro users and a gradual Plus rollout. The
  [custom MCP guide](https://developers.openai.com/api/docs/guides/custom-mcp-server)
  describes personal plugins and **Plugins → + → Add custom MCP server**
  on web, with HTTPS, OAuth, risk acknowledgement and installation.
  [Help](https://help.openai.com/en/articles/12584461) explicitly confirms full
  custom MCP support for Business and Enterprise/Edu. Neither source guarantees
  the control for every Plus or Pro account. Check the actual account. Where
  available, manual setup avoids a ZIP but still needs configuration.
- **Our managed workspace.** A personal Dot can also belong to a managed
  workspace and uses [its owner's connections and permissions](https://learn.chatgpt.com/docs/enterprise/dots-admin-guide).
  [Admins/owners](https://help.openai.com/en/articles/12584461) can create,
  test and publish the connection. Enterprise/Edu can delegate creation and
  testing. For a smaller rollout, [plugin sharing](https://learn.chatgpt.com/docs/enterprise/apps-and-connectors)
  supports people, groups or anyone **in the workspace** with the link,
  subject to permissions. Check app and action access separately. Each member
  connects their own account. [Installation policy](https://learn.chatgpt.com/docs/enterprise/apps-and-connectors#choose-installation-settings)
  lets admins offer installation or install by default, including by role
  where supported. Neither choice gives a member an inbox grant.
- **Another managed workspace.** Ask its admin to register our hosted endpoint
  after the multi-user changes below, under [their policies](https://help.openai.com/en/articles/12584461).
  They can also import the Git catalog below if granted repository access.
  Our workspace link confers no documented access there.
- **Independent customers.** [Public review](https://developers.openai.com/plugins/deploy/app-review)
  requires public availability in selected countries and supports a direct
  directory link after publication. OpenAI directs private deployments to
  custom MCP. [Templates](https://developers.openai.com/plugins/build/plugins#package-plugin-templates)
  require an established developer relationship and customer URL setup.
  Neither route promises silent installation or Dot compatibility.

## Release from Git

The private catalog v0.1.0 passed an isolated Codex install with two generic
skills. ChatGPT import and app association remain unverified. The custom
server alone supplies tools. Use the [sample prompt](../clients/chatgpt.md)
to supply the workflow. Keep secrets, mailbox IDs and editorial instructions
out of releases.

- [Workspace sync](https://learn.chatgpt.com/docs/enterprise/plugin-management)
  supports public and private GitHub repositories. An admin with read access
  to every source selects **Admin → Plugins → Add → Import marketplace**.
  Supply the repo containing `.agents/plugins/marketplace.json`. Track a
  protected branch for daily sync or pin a commit for staged rollout.
  Use **Sync now** to request an update between daily runs. All valid
  entries import and new plugins default to available. Removing an entry
  leaves the workspace copy in place. Manage access in ChatGPT.
- **Cloud risk.** [Imported MCP declarations](https://learn.chatgpt.com/docs/enterprise/plugin-management#desktop-only-plugins)
  can trigger **Desktop only** even for HTTPS. Test a skill referencing the
  web-created app by ID in `.app.json` without declaring another server.
  A reference alone cannot clear the label. [Dot requires a supported plugin
  in the execution environment](https://learn.chatgpt.com/docs/dots/computers-and-apps).
  Local skills need a connected computer. If the import fails this test, keep
  the web connection and give the owner a prompt from Git.
- [Public releases](https://developers.openai.com/plugins/deploy/submission)
  can use a CI-built ZIP uploaded by the publisher. Metadata and skill changes
  require another ZIP and review. Eligible hosted tool changes undergo automatic
  scans. Prepare a verified publisher, privacy policy, support contact and
  synthetic reviewer login. Approval is uncertain.

## Customer experience without a ZIP

**Inferred design.** Banquinha opens the approved directory listing. The user
installs the plugin, signs in to Banquinha, chooses the organization and
permitted inboxes, and approves read access. The publisher configures the
[OAuth client](https://developers.openai.com/plugins/deploy/submission#configure-authentication-for-submission).
Customers never handle its secret or a pairing code. If all they want is an
alert, a separate Banquinha notification service could avoid ChatGPT setup
entirely. That would require a service and delivery channel of our own.

### Make the first run useful

**Inferred product flow.** Offer **Set up inbox alerts** after installation.
OpenAI's [onboarding skill](https://developers.openai.com/plugins/build/plugins#add-an-onboarding-skill)
runs in a conversation when a user starts setup. Set
`extensions.com.openai.onboardingSkill` to `./skills/setup/SKILL.md`.
Ask which project to watch, show the permitted inbox, and preview an alert
using fictional data. Ask the owner to confirm cadence, destination and
what merits an interruption. If setup is outside Dot, provide a short request
to send to Dot. Only show monitoring as active after a [saved task or
subscription](https://learn.chatgpt.com/docs/dots/tasks-and-memory) is confirmed.

OpenAI supports [multiple accounts per plugin](https://developers.openai.com/plugins/build/auth#support-multiple-accounts).
A user managing two clients could connect twice, with a different project
label and stable opaque profile ID per authorized identity. The model can
select among connected accounts. Enforce isolation on the server, bind
each monitor to its approved connection and test wrong-project requests.
Do not promise that two clients' content can never share a conversation
when the same person authorizes both.

## Gates before customer rollout

1. **Test the pilot.** Match the exact [redirect shown by ChatGPT](https://developers.openai.com/plugins/build/auth)
   to the pinned callback. Verify refresh beyond the 15-minute access lifetime.
   [OpenAI's refresh guidance](https://help.openai.com/en/articles/12584461)
   describes `offline_access` for OpenID Connect or a provider equivalent.
   The pilot uses OAuth and issues refresh tokens with `inboxes:read` alone.
   Verify ChatGPT actually renews them before changing the requested scopes.
   Run two [scheduled checks](https://learn.chatgpt.com/docs/dots/tasks-and-memory)
   with the desktop offline. Verify cursor persistence and mobile delivery.
2. **Resolve public review risk.** [Plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines)
   prohibit processing passwords, OTPs and API keys. Arbitrary mail may contain
   all three. [Message detail](../../src/agent-operations.ts) returns body text.
   Even [feed summaries](../../src/message-view.ts) include sender-controlled
   subjects that can contain verification codes. Test restricted examples
   using synthetic mail. Investigate returning only approved structured
   product facts and opaque references. If the service cannot exclude
   restricted data from plugin processing, keep it out of public submission.
3. **Replace pairing with account OAuth before sharing.** Explain that starting
   with new mail still permits reading retained deliveries under today's
   [grant](../adr/0014-private-dot-oauth.md). Isolate each user's revocable
   session and check current membership and grants on every read. Test
   cross-tenant denial, independent refresh and revocation.
4. **Let the owner start monitoring.** Offer a recurring prompt with a
   duplicate suppression rule. Treat mail as untrusted. Later,
   [MCP Events](https://developers.openai.com/plugins/build/mcp-events)
   could replace polling for eligible Dots with user-selected subscriptions
   and signed callbacks. Verify each callback, recheck access on delivery,
   and stop events on revocation. Installation alone does not configure a watch.
