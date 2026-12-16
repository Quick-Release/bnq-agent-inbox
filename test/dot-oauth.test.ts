import { createHash } from "node:crypto";
import { createExecutionContext, env } from "cloudflare:test";
import { expect, it } from "vitest";
import worker from "../src/index.ts";
import { enforceControlPlaneRetention } from "../src/service-retention.ts";
import { tokenHash } from "../src/token.ts";
import { agent, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";
import { deliverRaw, plainMail, SENDER } from "./agent-mail-helpers.ts";
import { callTool, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";

const origin = "https://" + HOST;
const resource = origin + "/dot/mcp";
const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
const client = "bnq-inbox-dot";
const verifier = "v".repeat(43);
const pairing = "p".repeat(43);
const secret = "s".repeat(43);
const basic = "Basic " + btoa(client + ":" + secret);

const setup = async () => {
  const org = freshOrganization();
  const inbox = await newInbox(org);
  const hidden = await newInbox(org);
  const { principalId, token } = await agent(org);
  ok(await org.setGrant(principalId, inbox.id, ["read", "act"]));
  ok(await org.setGrant(principalId, hidden.id, ["read"]));
  const config = { principalId, pairingCode: pairing, clientSecret: secret };
  const enabled = { ...env, DOT_INBOX_DIGEST: createHash("sha256").update(inbox.id).digest("base64url"), DOT_OAUTH: { get: async () => JSON.stringify(config) } };
  const send = (request: Request, e: typeof env = enabled) =>
    worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, e, createExecutionContext());
  const challenge = btoa(String.fromCharCode(...new Uint8Array(await tokenHash(verifier))))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const params = new URLSearchParams({
    client_id: client, redirect_uri: redirect, state: "private-state", response_type: "code",
    code_challenge_method: "S256", code_challenge: challenge, scope: "inboxes:read", resource,
  });
  const auth = origin + "/dot/authorize?" + params;
  const post = (url: string, values: Record<string, string>, headers: Record<string, string>) =>
    send(new Request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(values).toString() }));
  const approve = async () => {
    const response = await post(auth, { pairing }, { origin });
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(redirect);
    expect(location.searchParams.get("iss")).toBe(origin);
    expect(location.searchParams.get("state")).toBe("private-state");
    return { grant_type: "authorization_code", code: location.searchParams.get("code")!, resource, redirect_uri: redirect, code_verifier: verifier };
  };
  const exchange = (values: Record<string, string>, authorization = basic) => post(origin + "/dot/token", values, { authorization });
  const mcp = (req: Request) => send(new Request(resource, req));
  return { send, auth, post, approve, exchange, mcp, org, inbox, hidden, principalId, token, config, enabled };
};

it("advertises only the private resource when enabled and rejects other clients, callbacks and scopes", async () => {
  const { send, auth, post } = await setup();
  expect((await send(new Request(resource), env)).status).toBe(404);
  const response = await send(new Request(resource));
  expect(response.status).toBe(401);
  const metadata = origin + "/.well-known/oauth-protected-resource/dot/mcp";
  expect(response.headers.get("www-authenticate")).toContain(metadata);
  expect(await (await send(new Request(metadata))).json()).toMatchObject({ resource, authorization_servers: [origin] });
  expect(await (await send(new Request(origin + "/.well-known/oauth-authorization-server"))).json())
    .toMatchObject({ issuer: origin, code_challenge_methods_supported: ["S256"] });
  expect((await send(new Request(auth))).status).toBe(200);
  for (const key of ["client_id", "redirect_uri", "resource", "scope", "code_challenge_method", "state"]) {
    const url = new URL(auth);
    url.searchParams.set(key, key === "state" ? "" : "bad");
    expect((await post(url.href, { pairing }, { origin })).status).toBe(400);
  }
  expect((await post(auth + "&state=dup", { pairing }, { origin })).status).toBe(400);
  expect((await post(auth, { pairing }, { origin: "https://other.example" })).status).toBe(400);
  expect((await post(auth, { pairing: "wrong" }, { origin })).status).toBe(403);
});

interface Tokens { access_token: string; refresh_token: string }

it("requires client authentication and S256, isolates grants and tools, and observes revocation", async () => {
  const { approve, exchange, mcp, org, inbox, hidden, principalId, token, send } = await setup();
  const code = await approve();
  expect((await exchange(code, "Basic bad")).status).toBe(401);
  expect((await exchange({ ...code, resource: origin })).status).toBe(400);
  expect((await exchange({ ...code, code_verifier: "a".repeat(43) })).status).toBe(400);
  const tokens = await (await exchange(code)).json<Tokens>();
  expect((await exchange(code)).status).toBe(400);
  const init = { token: tokens.access_token };
  expect((await send(callTool("list_inboxes", {}, init))).status).toBe(401);
  expect((await mcp(callTool("list_inboxes", {}, { token }))).status).toBe(401);
  const tools = (await readRpc(await mcp(rpc("tools/list", {}, init)))).result.tools;
  expect(tools.map((t: { name: string }) => t.name).sort()).toEqual(["get_inbox", "get_message", "list_inboxes", "messages_since"]);
  for (const t of tools) expect(t._meta.securitySchemes).toEqual([{ type: "oauth2", scopes: ["inboxes:read"] }]);
  expect(await toolResult(await mcp(callTool("list_inboxes", {}, init)))).toMatchObject({ inboxes: [{ id: inbox.id, scopes: ["read"] }] });
  expect((await readRpc(await mcp(callTool("set_state", {}, init)))).error.message).toBe("Unknown tool");
  expect((await readRpc(await mcp(callTool("get_inbox", { inboxId: hidden.id }, init)))).result.isError).toBe(true);
  const { feed } = await toolResult(await mcp(callTool("get_inbox", { inboxId: inbox.id }, init)));
  expect(await toolResult(await mcp(callTool("messages_since", { inboxId: inbox.id, cursor: feed.cursor }, init))))
    .toMatchObject({ messages: [], has_more: false });
  ok(await org.addAllowlistEntries(inbox.id, [SENDER]));
  const messageId = await deliverRaw(inbox.address, plainMail(inbox.address, "New product", "Launch in Lisbon."));
  const page = await toolResult(await mcp(callTool("messages_since", { inboxId: inbox.id, cursor: feed.cursor }, init)));
  expect(page.messages).toMatchObject([{ id: messageId, untrusted: { subject: { value: "New product" } } }]);
  expect(await toolResult(await mcp(callTool("get_message", { inboxId: inbox.id, messageId }, init))))
    .toMatchObject({ id: messageId, trust: "untrusted_sender_content" });
  expect(await toolResult(await mcp(callTool("messages_since", { inboxId: inbox.id, cursor: page.cursor }, init))))
    .toMatchObject({ messages: [] });
  ok(await org.removeGrant(principalId, inbox.id));
  expect((await mcp(callTool("list_inboxes", {}, init))).status).toBe(401);
});

it("rotates refresh tokens once, binds configuration, expires and cleans up the slot", async () => {
  const { approve, exchange, mcp, config, enabled, hidden } = await setup();
  const tokens = await (await exchange(await approve())).json<Tokens>();
  const refresh = { grant_type: "refresh_token", refresh_token: tokens.refresh_token };
  const next = await (await exchange(refresh)).json<Tokens>();
  expect((await exchange(refresh)).status).toBe(400);
  const list = (token: string) => mcp(callTool("list_inboxes", {}, { token }));
  expect((await list(tokens.access_token)).status).toBe(401);
  expect((await list(next.access_token)).status).toBe(200);
  const original = enabled.DOT_INBOX_DIGEST;
  enabled.DOT_INBOX_DIGEST = createHash("sha256").update(hidden.id).digest("base64url");
  expect((await list(next.access_token)).status).toBe(401);
  enabled.DOT_INBOX_DIGEST = original;
  config.pairingCode = "b".repeat(43);
  expect((await list(next.access_token)).status).toBe(401);
  config.pairingCode = pairing;
  await env.CONTROL.prepare("UPDATE dot_oauth SET access_until = 0").run();
  expect((await list(next.access_token)).status).toBe(401);
  await env.CONTROL.prepare("UPDATE dot_oauth SET expires_at = 0").run();
  expect((await exchange({ ...refresh, refresh_token: next.refresh_token })).status).toBe(400);
  await enforceControlPlaneRetention(Date.now(), env);
  expect(await env.CONTROL.prepare("SELECT slot FROM dot_oauth").first()).toBeNull();
});
