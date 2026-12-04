/**
 * Spike 0006 deployed probe (questions 7–13). `workers.dev` only. Routes:
 * - `/probe/*`: need the probe key (`x-probe-key`), whose SHA-256 is the only
 *   value in the config. Seeding, timings, flags, the request log.
 * - `/mcp`: MCP behind the product's `authenticate()` (question 13).
 * - `/v1/...attachments/:index`: Effect `HttpApi` raw download (question 9).
 * Every non-probe request is logged (no token, no body) to D1 `probe_requests`
 * and Workers Logs, so we can see what MCP clients send. Synthetic data only.
 */
import { authenticate } from "../../../../src/authenticate.ts";
import { newToken, tokenHash } from "../../../../src/token.ts";
import { attachmentResponse, handleAttachmentApi } from "./attachment.ts";
import { inboxes, json, type Env } from "./env.ts";
import { handleMcp, type RequestLog } from "./mcp.ts";

export { ProbeInbox } from "./inbox.ts";

const ORG = "org_spike0006";
const PRINCIPAL = "prn_spike0006";
export const INBOX_A = "ibx_spike0006_a";
export const INBOX_B = "ibx_spike0006_b";

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

const PROBE_TABLES = [
  "CREATE TABLE IF NOT EXISTS probe_flags (name TEXT PRIMARY KEY, value TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS probe_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, ip TEXT, asn INTEGER, as_org TEXT, country TEXT, colo TEXT,
    http_method TEXT, path TEXT, ua TEXT, origin TEXT, accept TEXT, content_type TEXT,
    h_protocol_version TEXT, h_mcp_method TEXT, h_mcp_name TEXT, h_session TEXT,
    rpc_method TEXT, rpc_id TEXT, rpc_tool TEXT, rpc_meta TEXT, rpc_init TEXT,
    auth TEXT, era TEXT, tool TEXT, als_ok INTEGER, status INTEGER, resp_type TEXT, ms REAL
  )`,
];

const loadFlags = async (env: Env) => {
  try {
    const { results } = await env.CONTROL.prepare("SELECT name, value FROM probe_flags").all<{ name: string; value: string }>();
    return new Map(results.map((r) => [r.name, r.value]));
  } catch {
    return new Map<string, string>();
  }
};

/** What an MCP client sent, without the token or message contents. */
const describeBody = async (request: Request) => {
  if (request.method !== "POST") return {};
  try {
    const body = JSON.parse(await request.clone().text()) as Record<string, any>;
    const params = (body?.params ?? {}) as Record<string, any>;
    const init = body?.method === "initialize"
      ? JSON.stringify({ protocolVersion: params.protocolVersion, clientInfo: params.clientInfo, capabilities: params.capabilities }).slice(0, 1000)
      : null;
    return {
      rpc_method: Array.isArray(body) ? "[batch]" : String(body?.method ?? (body?.result !== undefined ? "(result)" : "?")),
      rpc_id: body?.id === undefined ? null : String(body.id),
      rpc_tool: params.name ? String(params.name).slice(0, 100) : null,
      rpc_meta: params._meta ? JSON.stringify(params._meta).slice(0, 1000) : null,
      rpc_init: init,
    };
  } catch {
    return { rpc_method: "(unparsed)" };
  }
};

const logRequest = (env: Env, ctx: ExecutionContext, request: Request, started: number, response: Response, log: RequestLog, body: Record<string, unknown>) => {
  const cf = (request as Request & { cf?: Record<string, unknown> }).cf ?? {};
  const h = (name: string) => request.headers.get(name);
  const row = {
    at: Date.now(),
    ip: h("cf-connecting-ip"),
    asn: (cf.asn as number) ?? null,
    as_org: (cf.asOrganization as string) ?? null,
    country: (cf.country as string) ?? null,
    colo: (cf.colo as string) ?? null,
    http_method: request.method,
    path: new URL(request.url).pathname,
    ua: h("user-agent")?.slice(0, 200) ?? null,
    origin: h("origin"),
    accept: h("accept"),
    content_type: h("content-type"),
    h_protocol_version: h("mcp-protocol-version"),
    h_mcp_method: h("mcp-method"),
    h_mcp_name: h("mcp-name"),
    h_session: h("mcp-session-id") ? "present" : null,
    rpc_method: (body.rpc_method as string) ?? null,
    rpc_id: (body.rpc_id as string) ?? null,
    rpc_tool: (body.rpc_tool as string) ?? null,
    rpc_meta: (body.rpc_meta as string) ?? null,
    rpc_init: (body.rpc_init as string) ?? null,
    auth: log.auth ?? null,
    era: log.era ?? null,
    tool: log.tool ?? null,
    als_ok: log.alsOk === undefined ? null : log.alsOk ? 1 : 0,
    status: response.status,
    resp_type: response.headers.get("content-type"),
    ms: performance.now() - started,
  };
  console.log(JSON.stringify({ event: "probe_request", ...row }));
  const cols = Object.keys(row);
  ctx.waitUntil(
    env.CONTROL.prepare(`INSERT INTO probe_requests (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
      .bind(...Object.values(row))
      .run()
      .catch((e) => console.log("probe_requests insert failed", String(e))),
  );
};

/** Question 7: auth (D1), then the inbox DO, then R2 time to first byte. */
const timedRead = async (request: Request, env: Env, ctx: ExecutionContext, doName: string, messageId: string, accounting: "none" | "upsert" | "throttled") => {
  const header = request.headers.get("authorization") ?? "";
  const token = /^bearer /i.test(header) ? header.slice(7).trim() : "";
  const t0 = performance.now();
  const auth = await authenticate(env.CONTROL, token, { now: Date.now(), lastUsedWriteIntervalMs: 300_000, background: (p) => ctx.waitUntil(p) });
  const t1 = performance.now();
  if (!auth.ok) return json({ error: auth.reason }, 401);
  const read = await inboxes(env).getByName(doName).getMessage(messageId, auth.principal.principalId, accounting);
  const t2 = performance.now();
  let r2Ttfb: number | null = null;
  let r2Body: number | null = null;
  let bytes = 0;
  if (read.message !== undefined) {
    const object = await env.MAIL.get(String(read.message.r2_key));
    const t3 = performance.now();
    r2Ttfb = t3 - t2;
    if (object !== null) bytes = (await object.arrayBuffer()).byteLength;
    r2Body = performance.now() - t3;
  }
  const t4 = performance.now();
  const colo = (request as Request & { cf?: { colo?: string } }).cf?.colo;
  return json(
    { colo, authMs: t1 - t0, doMs: t2 - t1, r2TtfbMs: r2Ttfb, r2BodyMs: r2Body, totalMs: t4 - t0, bytes, found: read.message !== undefined, counts: read.counts },
    200,
    { "server-timing": `auth;dur=${(t1 - t0).toFixed(1)}, do;dur=${(t2 - t1).toFixed(1)}, r2;dur=${(r2Ttfb ?? 0).toFixed(1)}` },
  );
};

const probe = async (request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> => {
  const q = (name: string) => url.searchParams.get(name) ?? "";
  const num = (name: string, fallback: number) => (url.searchParams.has(name) ? Number(q(name)) : fallback);
  const colo = (request as Request & { cf?: { colo?: string } }).cf?.colo;
  switch (url.pathname) {
    case "/probe/setup": {
      for (const s of PROBE_TABLES) await env.CONTROL.prepare(s).run();
      const now = Date.now();
      await env.CONTROL.batch([
        env.CONTROL.prepare("INSERT OR IGNORE INTO inboxes (id, organization_id, status, purpose, created_at, created_request_id, provisioned_at) VALUES (?, ?, 'active', ?, ?, ?, ?)")
          .bind(INBOX_A, ORG, "Spike 0006 inbox A (read)", now, "req-a", now),
        env.CONTROL.prepare("INSERT OR IGNORE INTO inboxes (id, organization_id, status, purpose, created_at, created_request_id, provisioned_at) VALUES (?, ?, 'active', ?, ?, ?, ?)")
          .bind(INBOX_B, ORG, "Spike 0006 inbox B (act later)", now + 1, "req-b", now),
        env.CONTROL.prepare("INSERT OR IGNORE INTO addresses (local_part, inbox_id) VALUES ('spike0006-a', ?)").bind(INBOX_A),
        env.CONTROL.prepare("INSERT OR IGNORE INTO addresses (local_part, inbox_id) VALUES ('spike0006-b', ?)").bind(INBOX_B),
        env.CONTROL.prepare("INSERT OR IGNORE INTO principals (id, organization_id, name, created_at, created_request_id) VALUES (?, ?, 'spike-0006 test agent', ?, 'req-p')")
          .bind(PRINCIPAL, ORG, now),
        env.CONTROL.prepare("INSERT OR IGNORE INTO grants (principal_id, inbox_id, scopes, created_at, updated_at) VALUES (?, ?, 'read', ?, ?)").bind(PRINCIPAL, INBOX_A, now, now),
        env.CONTROL.prepare("INSERT OR IGNORE INTO grants (principal_id, inbox_id, scopes, created_at, updated_at) VALUES (?, ?, 'read', ?, ?)").bind(PRINCIPAL, INBOX_B, now, now),
      ]);
      return json({ ok: true });
    }
    // The test credential: returned once, in the body only, for Sigillo.
    case "/probe/credential": {
      if (request.method !== "POST") return json({ error: "POST" }, 405);
      const live = await env.CONTROL.prepare("SELECT count(*) AS n FROM credentials WHERE principal_id = ? AND revoked_at IS NULL").bind(PRINCIPAL).first<{ n: number }>();
      if ((live?.n ?? 0) > 0) return json({ error: "a credential already exists; revoke first" }, 409);
      const { token, keyId } = newToken();
      const now = Date.now();
      await env.CONTROL.prepare("INSERT INTO credentials (key_id, principal_id, token_hash, label, created_at, expires_at) VALUES (?, ?, ?, 'spike-0006', ?, ?)")
        .bind(keyId, PRINCIPAL, new Uint8Array(await tokenHash(token)), now, now + 48 * 3_600_000).run();
      return new Response(token, { headers: { "content-type": "text/plain", "x-key-id": keyId } });
    }
    // Moves the credential's expiry: `at` in ms since epoch (0 = now).
    case "/probe/credential/expiry": {
      const at = num("at", 0) || Date.now();
      const r = await env.CONTROL.prepare("UPDATE credentials SET expires_at = ? WHERE principal_id = ? AND revoked_at IS NULL").bind(at, PRINCIPAL).run();
      return json({ expiresAt: new Date(at).toISOString(), changed: r.meta.changes });
    }
    case "/probe/credential/revoke": {
      const r = await env.CONTROL.prepare("UPDATE credentials SET revoked_at = ? WHERE principal_id = ? AND revoked_at IS NULL").bind(Date.now(), PRINCIPAL).run();
      return json({ revoked: r.meta.changes });
    }
    case "/probe/grant": {
      const scopes = q("scopes") === "read act" ? "read act" : "read";
      const now = Date.now();
      await env.CONTROL.prepare("INSERT INTO grants (principal_id, inbox_id, scopes, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (principal_id, inbox_id) DO UPDATE SET scopes = excluded.scopes, updated_at = excluded.updated_at")
        .bind(PRINCIPAL, q("inbox"), scopes, now, now).run();
      const { results } = await env.CONTROL.prepare("SELECT inbox_id, scopes FROM grants WHERE principal_id = ?").bind(PRINCIPAL).all();
      return json({ grants: results });
    }
    case "/probe/flags": {
      if (url.searchParams.has("name")) {
        await env.CONTROL.prepare("INSERT INTO probe_flags (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value").bind(q("name"), q("value")).run();
      }
      return json(Object.fromEntries(await loadFlags(env)));
    }
    case "/probe/requests": {
      const { results } = await env.CONTROL.prepare("SELECT * FROM probe_requests WHERE id > ? ORDER BY id LIMIT ?").bind(num("since", 0), num("limit", 500)).all();
      return json(results);
    }
    // Seeds `n` synthetic messages into a DO, and optionally their raw objects in R2.
    case "/probe/seed": {
      const stub = inboxes(env).getByName(q("do"));
      const from = num("from", 0);
      const n = num("n", 1000);
      const result = await stub.seed(from, n, q("readable") === "1");
      if (q("r2") === "1") {
        const id = env.LOCAL_TEST === "1" ? env.INBOX.idFromName(q("do")) : env.INBOX.jurisdiction("eu").idFromName(q("do"));
        const puts = [];
        for (let i = from; i < from + n; i++) {
          const mid = `m${String(i).padStart(6, "0")}`;
          puts.push(env.MAIL.put(`${id.toString()}/${mid}/raw.eml`, `From: sender@example.test\r\nSubject: synthetic ${i}\r\n\r\n${"x".repeat(2048)}`));
        }
        await Promise.all(puts);
      }
      return json(result);
    }
    case "/probe/where":
      return json({ workerColo: colo, inbox: await inboxes(env).getByName(q("do")).where() });
    case "/probe/ping": {
      const t0 = performance.now();
      await inboxes(env).getByName(q("do")).ping();
      return json({ colo, doMs: performance.now() - t0 });
    }
    case "/probe/read":
      return timedRead(request, env, ctx, q("do"), q("id") || "m000000", (q("accounting") || "none") as "none");
    // Question 8: new objects with and without a location hint, in the EU namespace.
    case "/probe/location": {
      const hint = q("hint");
      const out = [];
      for (let i = 0; i < num("n", 3); i++) {
        const ns = inboxes(env);
        try {
          const id = ns.idFromName(`loc-${hint || "none"}-${crypto.randomUUID()}`);
          const stub = hint ? ns.get(id, { locationHint: hint as DurableObjectLocationHint }) : ns.get(id);
          const t0 = performance.now();
          const where = await stub.where();
          out.push({ ok: true, colo: where.colo, firstCallMs: performance.now() - t0 });
        } catch (error) {
          out.push({ ok: false, error: String(error) });
        }
      }
      return json({ hint: hint || null, workerColo: colo, out });
    }
    // Question 9: one synthetic attachment of `mb` MiB on a message.
    case "/probe/attachment/seed": {
      const size = Math.round(num("mb", 15) * 1024 * 1024);
      const key = `attachments/${q("do")}/${q("id")}/0`;
      const stream = new FixedLengthStream(size);
      const put = env.MAIL.put(key, stream.readable);
      const writer = stream.writable.getWriter();
      const chunk = new Uint8Array(65536);
      for (let written = 0; written < size; written += chunk.length) {
        crypto.getRandomValues(chunk);
        await writer.write(chunk.slice(0, Math.min(chunk.length, size - written)));
      }
      await writer.close();
      await put;
      await inboxes(env).getByName(q("do")).addAttachment(q("id"), key, size);
      return json({ key, size });
    }
    // Question 9: the same download without Effect, for comparison.
    case "/probe/attachment/plain":
      return attachmentResponse(env, request, q("do"), q("id"), 0);
    // Question 10.
    case "/probe/search": {
      const stub = inboxes(env).getByName(q("do"));
      const order = q("order") === "newest" ? "newest" : "rank";
      const t0 = performance.now();
      const only = await stub.searchOnly(q("match"), order, num("limit", 20));
      const ms = performance.now() - t0;
      const full = await stub.search(q("match"), order, num("limit", 20));
      return json({ order, match: q("match"), searchOnly: only.counts, rpcMs: ms, totalMatches: full.totalMatches, withCount: full.counts });
    }
    // Question 11: one act (state + two labels + decision + idempotency + budget + activity + sweep).
    case "/probe/act": {
      const stub = inboxes(env).getByName(q("do"));
      if (num("expired", 0) > 0) await stub.seedExpiredKeys(num("expired", 0), PRINCIPAL);
      const t0 = performance.now();
      const result = await stub.act(
        { principalId: PRINCIPAL, keyId: "probekeyid00", requestId: request.headers.get("cf-ray") ?? "" },
        q("key") || crypto.randomUUID(),
        q("id") || "m000001",
        {
          operation: q("op") === "set_state" ? "set_state" : "record_decision",
          state: (q("state") || "processed") as "processed",
          labelsAdd: q("labels") === "0" ? [] : ["invoice", "supplier:acme"],
          summary: "Paid on time; no action needed.",
          sweep: q("sweep") !== "0",
        },
      );
      return json({ ms: performance.now() - t0, status: result.status, replayed: result.replayed, counts: result.counts });
    }
    // Question 12: `delta` on the Rate Limiting binding.
    case "/probe/ratelimit": {
      const out = [];
      for (const d of q("deltas").split(",").map(Number)) {
        out.push({ delta: d, success: (await env.RL_DELTA.limit({ key: q("key"), delta: d })).success });
      }
      return json({ colo, out });
    }
    // Teardown: empty the bucket before `alchemy destroy`.
    case "/probe/r2/empty": {
      let deleted = 0;
      for (;;) {
        const page = await env.MAIL.list({ limit: 1000 });
        if (page.objects.length === 0) break;
        await env.MAIL.delete(page.objects.map((o) => o.key));
        deleted += page.objects.length;
        if (deleted > 20_000) break;
      }
      const left = (await env.MAIL.list({ limit: 1 })).objects.length;
      return json({ deleted, left });
    }
  }
  return json({ error: "unknown probe route" }, 404);
};

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/probe/")) {
      const key = request.headers.get("x-probe-key") ?? "";
      if (hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))) !== env.PROBE_KEY_SHA256) {
        return new Response("not found", { status: 404 });
      }
      return probe(request, env, ctx, url);
    }
    const started = performance.now();
    const log: RequestLog = {};
    const body = await describeBody(request);
    let response: Response;
    if (url.pathname === "/mcp") {
      response = await handleMcp(request, env, ctx, await loadFlags(env), log);
    } else if (url.pathname.startsWith("/v1/")) {
      response = await handleAttachmentApi(request, env);
    } else {
      response = new Response("not found", { status: 404 });
    }
    logRequest(env, ctx, request, started, response, log, body);
    return response;
  },
} satisfies ExportedHandler<Env>;
