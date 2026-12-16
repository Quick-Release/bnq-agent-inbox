# Private Dot pilot

The optional resource at `/dot/mcp` serves one preconfigured private client.
Keep its package, editorial instructions, owner and recipient records outside
this public repository. See [ADR 0014](../adr/0014-private-dot-oauth.md).

## Before setup

Follow the [client guide](../clients/chatgpt.md) with the approved owner.
Check **Plugins → + → Add custom MCP server** on ChatGPT web before
provisioning. Personal Pro users can skip Admin. For managed workspaces,
confirm creation and tool permissions with the administrator. Business
requires an admin or owner for creation. Enterprise/Edu may delegate testing
and creation. Respect Lockdown and workspace data policy.

**One owner per stage.** Check the private deployment record before making
changes. A second approval replaces the active session even if token exchange
fails. Never hand pilot credentials to a customer or publish the connection
to the workspace. Defer additional customers until [ADR 0015](../adr/0015-chatgpt-custom-mcp.md)
is satisfied. Keep addresses, identifiers and client instructions private.

## Provision once

1. Confirm the full recipient and organization privately. Through the
   provisioning binding create a dedicated principal, set one read grant
   and verify with `listGrants`. No agent credential is required.
2. In Sigillo generate independent random 32-byte values encoded as
   unpadded base64url for the confidential client's `clientSecret` and
   the operator's `pairingCode`. Store both with the dedicated `principalId`
   in one JSON object. Copy it through stdin to Secrets Store using
   [the credentials procedure](../agents/cloudflare-credentials.md)
   as `BNQ_AGENT_INBOX_<STAGE>_DOT_OAUTH` (uppercase stage).
3. Set `DOT_OAUTH_STAGE` to the exact stage and supply `DOT_INBOX_ID`
   (production) or `DOT_TEST_INBOX_ID` (skeleton) through the stage's
   Sigillo environment for every Alchemy deploy. Only the ID digest enters
   state. A missing stage flag removes these routes. Migration 0013 adds the
   expiring session slot. Use separate synthetic data and secrets on skeleton.

## Register in ChatGPT

Rehearse with synthetic mail on `https://agent-inbox.quickcloud.dev`.
For production use `https://agent-inbox.bnq.pt`. On the chosen origin check
the following without a credential.

- A POST to `/dot/mcp` returns 401 with a Bearer challenge pointing to
  `/.well-known/oauth-protected-resource/dot/mcp`.
- GET that document and `/.well-known/oauth-authorization-server`. Expect
  200 and the same stage origin for the resource, issuer and endpoints.

Use the [OpenAI creation form](https://developers.openai.com/api/docs/guides/custom-mcp-server).
No GitHub import is needed. Use these values when prompted and verify the
remaining settings against discovery. Keep the configuration private to the
approved owner. If credentials cannot be entered securely, stop.

| Setting | Pilot value |
| --- | --- |
| Server | Stage origin followed by `/dot/mcp`. Leave `/mcp` and `/v1` for bearer clients. |
| Authentication | OAuth with predefined credentials |
| Client ID | `bnq-inbox-dot` |
| Client secret | Operator enters the stage's `clientSecret` only in the confidential client settings |
| Scope | `inboxes:read` only |
| Authorization and token endpoints | `/dot/authorize` and `/dot/token` on the same origin |
| Flow | Authorization code with S256 PKCE and `client_secret_basic` |
| Exact callback | `https://chatgpt.com/connector_platform_oauth_redirect` |

Stop on any callback mismatch. Use the separate `pairingCode` only on the
verified issuer's consent page. The authorization code expires in two minutes.
For a failed exchange, check stage, callback, Basic authentication and PKCE
before approving again. Never log query strings, tokens or codes.

## Verify and renew

1. Confirm exactly the four tools in the client guide. Check `list_inboxes`
   against the private record and verify a single active inbox with read
   scope only. Stop on any discrepancy.
2. Follow the guide's monitoring test. Check a run after the 15-minute
   access token expires to verify refresh rotation. Confirm the saved
   position survives two unattended runs with the desktop offline. Check
   mobile delivery and duplicate suppression. Record only outcomes and
   dates in the private record. A successful manual call proves no schedule.
3. On skeleton, remove the grant and verify the next read fails. Test
   reconnect and renewed consent there before planning production renewal.
   Arrange renewal before the original 30-day deadline. Refresh does not
   extend it. Preserve the checkpoint and verify the inbox again.

## Disable

Remove the grant or delete the principal, cancel the schedule
and disconnect the plugin. Rotate secrets before reuse. Omit the stage flag
and redeploy to remove the routes. Keep migration 0013 for scheduled cleanup.
