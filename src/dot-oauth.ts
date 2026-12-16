/** One confidential OpenAI client, one operator-approved project (ADR 0014). */
import { createHash } from "node:crypto";
import { bearerCredential, failedAuthBlocked, isBlocked, tooManyRequestsResponse } from "./agent-gate.ts";
import { DOT_PATH, DOT_SCOPE, readBounded, serveMcp } from "./agent-mcp.ts";
import type { AgentPrincipal } from "./authenticate.ts";
import type { Env } from "./env.ts";
import { DAY_MS } from "./time.ts";
import { tokenHash, tokenMatchesHash } from "./token.ts";

const CLIENT = "bnq-inbox-dot";
const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
const AUTHORIZE = "/dot/authorize";
const TOKEN = "/dot/token";
const METADATA = "/.well-known/oauth-protected-resource";
const ISSUER = "/.well-known/oauth-authorization-server";
const paths = new Set([DOT_PATH, AUTHORIZE, TOKEN, METADATA, METADATA + DOT_PATH, ISSUER]);
export const isDotPath = (path: string) => paths.has(path);

const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };
const error = (name = "invalid_request", status = 400) => Response.json({ error: name }, { status, headers });
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const hash = async (value: string) => encode(new Uint8Array(await tokenHash(value)));
const unique = (params: URLSearchParams) => new Set(params.keys()).size === [...params].length;

interface Config {
  principalId: string;
  inboxDigest: string;
  clientSecret: string;
  pairingCode: string;
  binding: string;
}

const configuration = async (secret: SecretsStoreSecret, origin: string, inboxDigest: string): Promise<Config | undefined> => {
  const raw = await secret.get();
  const value = JSON.parse(raw) as Config;
  const valid = (s: unknown) => typeof s === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(s);
  if (!valid(value.clientSecret) || !valid(value.pairingCode) || value.clientSecret === value.pairingCode ||
    typeof value.principalId !== "string" || !value.principalId || !/^[\w-]{43}$/.test(inboxDigest)) return undefined;
  return { ...value, inboxDigest, binding: await hash(origin + inboxDigest + raw) };
};

const form = async (request: Request) => {
  if (request.method !== "POST" || request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/x-www-form-urlencoded") return;
  const text = await readBounded(request, 8192);
  if (text === undefined) return;
  const params = new URLSearchParams(text);
  return unique(params) ? params : undefined;
};

const refused = async (request: Request, env: Env, response: Response) => {
  const ip = request.headers.get("cf-connecting-ip");
  if (ip && await failedAuthBlocked(env, ip, Date.now())) return tooManyRequestsResponse();
  return response;
};

const authorize = async (request: Request, url: URL, env: Env, config: Config) => {
  const q = url.searchParams;
  const challenge = q.get("code_challenge") ?? "";
  const state = q.get("state");
  if (!unique(q) || q.get("client_id") !== CLIENT || q.get("redirect_uri") !== REDIRECT ||
    q.get("response_type") !== "code" || q.get("resource") !== url.origin + DOT_PATH ||
    q.get("scope") !== DOT_SCOPE || q.get("code_challenge_method") !== "S256" ||
    !/^[\w-]{43}$/.test(challenge) || !state || state.length > 2048) return error();

  // No query values are interpolated. The browser posts to this same URL.
  if (request.method === "GET") return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect the inbox</title>
    <h1>Connect the inbox to ChatGPT</h1>
    <p>Allow ChatGPT to read delivered messages in the approved inbox.
    This replaces the previous connection for up to 30 days. Only continue if you started this connection.</p>
    <form method="post" autocomplete="off"><label>Private pairing code <input type="password" name="pairing" required></label>
    <button>Allow read access</button></form></html>`, { headers: {
    // Keep Origin on the same-origin consent POST, suppress cross-origin referrers.
    ...headers, "referrer-policy": "same-origin", "content-type": "text/html; charset=utf-8",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com",
  } });
  if (request.headers.get("origin") !== url.origin) return error();
  const body = await form(request);
  if (!body || !await tokenMatchesHash(body.get("pairing") ?? "", await tokenHash(config.pairingCode))) {
    return refused(request, env, error("access_denied", 403));
  }
  const code = random();
  await env.CONTROL.prepare(`INSERT OR REPLACE INTO dot_oauth(slot,binding,code_hash,challenge,expires_at)
    VALUES (1,?,?,?,?)`).bind(config.binding, await hash(code), challenge, Date.now() + 120_000).run();
  const callback = new URL(REDIRECT);
  callback.search = new URLSearchParams({ code, state, iss: url.origin }).toString();
  return new Response(null, { status: 303, headers: { ...headers, location: callback.href } });
};

const exchange = async (request: Request, url: URL, env: Env, config: Config) => {
  const expected = "Basic " + btoa(CLIENT + ":" + config.clientSecret);
  if (!await tokenMatchesHash(request.headers.get("authorization") ?? "", await tokenHash(expected))) {
    return refused(request, env, Response.json({ error: "invalid_client" }, {
      status: 401, headers: { ...headers, "www-authenticate": 'Basic realm="bnq-inbox-dot"' },
    }));
  }
  const p = await form(request);
  if (!p || (p.has("client_id") && p.get("client_id") !== CLIENT) || p.has("client_secret") ||
    (p.has("scope") && p.get("scope") !== DOT_SCOPE)) return error();
  const initial = p.get("grant_type") === "authorization_code";
  if (!initial && p.get("grant_type") !== "refresh_token") return error("unsupported_grant_type");
  if ((initial || p.has("resource")) && p.get("resource") !== url.origin + DOT_PATH) return error("invalid_target");
  const verifier = p.get("code_verifier") ?? "";
  if (initial && (p.get("redirect_uri") !== REDIRECT || !/^[\w.~-]{43,128}$/.test(verifier))) return error("invalid_grant");
  const presented = p.get(initial ? "code" : "refresh_token") ?? "";
  if (!/^[\w-]{43}$/.test(presented)) return error("invalid_grant");

  // Consume the code or rotate the refresh token in one conditional write.
  // Refreshes never extend the original session deadline.
  const access = random();
  const refresh = random();
  const now = Date.now();
  const condition = initial ? "code_hash = ?6 AND challenge = ?7" : "refresh_hash = ?6";
  const row = await env.CONTROL.prepare(`UPDATE dot_oauth SET code_hash = NULL, challenge = NULL,
    access_hash = ?1, refresh_hash = ?2, access_until = ?3 + 900000,
    expires_at = CASE WHEN code_hash IS NOT NULL THEN ?4 ELSE expires_at END
    WHERE slot = 1 AND binding = ?5 AND expires_at > ?3 AND ${condition}
    RETURNING expires_at`).bind(await hash(access), await hash(refresh), now, now + 30 * DAY_MS,
      config.binding, await hash(presented), ...(initial ? [await hash(verifier)] : [])).first<{ expires_at: number }>();
  if (!row) return error("invalid_grant");
  return Response.json({
    access_token: access, refresh_token: refresh, token_type: "Bearer", scope: DOT_SCOPE,
    expires_in: Math.min(900, Math.floor((row.expires_at - now) / 1000)),
  }, { headers });
};

const reader = async (env: Env, config: Config, token: string): Promise<AgentPrincipal | undefined> => {
  if (!/^[\w-]{43}$/.test(token)) return;
  const rows = await env.CONTROL.prepare(`SELECT p.organization_id, i.id FROM dot_oauth s
    JOIN principals p ON p.id = ?1 AND p.deleted_at IS NULL
    JOIN grants g ON g.principal_id = p.id
    JOIN inboxes i ON i.id = g.inbox_id AND i.organization_id = p.organization_id
    WHERE s.slot = 1 AND s.binding = ?2 AND s.access_hash = ?3 AND s.access_until > ?4 AND s.expires_at > ?4
      AND i.provisioned_at IS NOT NULL AND i.status != 'deleted'`)
    .bind(config.principalId, config.binding, await hash(token), Date.now())
    .all<{ organization_id: string; id: string }>();
  const first = rows.results.find(row => createHash("sha256").update(row.id).digest("base64url") === config.inboxDigest);
  if (!first) return;
  return {
    organizationId: first.organization_id, principalId: config.principalId, keyId: CLIENT,
    grants: [{ inboxId: first.id, scopes: ["read"] }],
  };
};

export const handleDot = async (request: Request, env: Env): Promise<Response> => {
  const url = new URL(request.url);
  const origin = "https://" + env.AGENT_HOSTNAME;
  const path = url.pathname;
  if (!env.DOT_OAUTH || !env.DOT_INBOX_DIGEST || url.origin !== origin || (request.headers.get("host") ?? url.host) !== env.AGENT_HOSTNAME) {
    return new Response(null, { status: 404 });
  }
  if (path === ISSUER && request.method === "GET") return Response.json({
    issuer: origin, authorization_endpoint: origin + AUTHORIZE, token_endpoint: origin + TOKEN,
    scopes_supported: [DOT_SCOPE], response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
    grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["client_secret_basic"],
    authorization_response_iss_parameter_supported: true,
  });
  if (path.startsWith(METADATA) && request.method === "GET") return Response.json({
    resource: origin + DOT_PATH, authorization_servers: [origin], scopes_supported: [DOT_SCOPE],
  });
  const ip = request.headers.get("cf-connecting-ip");
  if (ip && isBlocked(ip, Date.now())) return tooManyRequestsResponse();
  const config = await configuration(env.DOT_OAUTH, origin, env.DOT_INBOX_DIGEST).catch(() => undefined);
  if (!config) return error("temporarily_unavailable", 503);
  if (path === AUTHORIZE) return authorize(request, url, env, config);
  if (path === TOKEN) return exchange(request, url, env, config);
  if (path !== DOT_PATH) return error();
  const principal = await reader(env, config, bearerCredential(request.headers.get("authorization")));
  if (!principal) return refused(request, env, new Response(null, { status: 401, headers: {
    ...headers, "www-authenticate": `Bearer resource_metadata="${origin + METADATA + DOT_PATH}", scope="${DOT_SCOPE}"`,
  } }));
  return serveMcp(request, env, principal, true);
};
