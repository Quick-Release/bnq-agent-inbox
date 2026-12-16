# Private Dot pilot

The optional resource at `/dot/mcp` serves one preconfigured private client.
Keep its package, editorial instructions, owner and recipient records outside
this public repository. See [ADR 0014](../adr/0014-private-dot-oauth.md).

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
4. Verify the unauthenticated challenge and discovery documents. Use the
   [private plugin setup](https://developers.openai.com/plugins/build/plugins)
   in the approved workspace. Use the stage's agent origin with `/dot/mcp`,
   `/dot/authorize` and `/dot/token`, scope `inboxes:read` only, predefined
   client `bnq-inbox-dot`, Basic client authentication and S256 PKCE. The
   callback must exactly match `https://chatgpt.com/connector_platform_oauth_redirect`.
   Enter the client secret only in the private client configuration and the
   pairing code only on the issuer's consent page.
5. Check the four read tools, the exact single inbox, refresh and revocation.
   Verify the initial feed position and checkpoint persistence across two
   polls before relying on scheduled checks. Reconnect before 30 days.

To disable, remove the grant or delete the principal, cancel the schedule
and disconnect the plugin. Rotate secrets before reuse. Omit the stage flag
and redeploy to remove the routes. Keep migration 0013 for scheduled cleanup.
