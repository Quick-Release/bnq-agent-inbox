// Spike 0005, question 3: the same authenticate() behind createMcpHandler.
import { createMcpHandler } from "agents/mcp/server";
import { McpServer, OAuthError, OAuthErrorCode, requireBearerAuth, type AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { authenticate, hasGrant, type CredentialStore, type Principal } from "./auth.ts";

const verifier = (store: CredentialStore) => ({
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const result = await authenticate(token, store);
    // One message for every failure, as on the HTTP API.
    if (!result.ok) throw new OAuthError(OAuthErrorCode.InvalidToken, "invalid token");
    const p = result.principal;
    return {
      token,
      clientId: p.principalId,
      scopes: [],
      expiresAt: Math.floor(p.expiresAt / 1000),
      extra: { principal: p },
    };
  },
});

export const makeMcpFetch = (store: CredentialStore) => {
  const handler = createMcpHandler(({ authInfo }) => {
    const principal = authInfo?.extra?.principal as Principal | undefined;
    const server = new McpServer({ name: "bnq-agent-inbox-spike", version: "0.0.0" });
    server.registerTool(
      "get_inbox",
      { description: "Read one inbox the caller has a grant on.", inputSchema: z.object({ inboxId: z.string() }) },
      async ({ inboxId }) => {
        if (!principal || !hasGrant(principal, inboxId, "read")) {
          return { isError: true, content: [{ type: "text", text: "inbox not found" }] };
        }
        return { content: [{ type: "text", text: JSON.stringify({ id: inboxId, principal: principal.principalId }) }] };
      },
    );
    return server;
  });
  const gate = requireBearerAuth({ verifier: verifier(store) });
  return async (request: Request): Promise<Response> => {
    const auth = await gate(request);
    if (auth instanceof Response) return auth;
    return handler.fetch(request, { authInfo: auth });
  };
};
