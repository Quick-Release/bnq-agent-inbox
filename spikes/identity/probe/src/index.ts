/**
 * Spike 0005 deployed probe (questions 6–10). Every route needs the probe key,
 * whose SHA-256 is the only thing in the Worker's config. Fake data only.
 */
import { DurableObject, WorkerEntrypoint, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

interface Env {
  readonly DB: D1Database;
  readonly DB_REPLICATED: D1Database;
  readonly MAIL: R2Bucket;
  readonly PROBE_DO: DurableObjectNamespace<ProbeDO>;
  readonly DELETE_INBOX: Workflow<{ readonly prefix: string }>;
  readonly CALLEE: Service<Callee>;
  readonly RL_READ: RateLimit;
  readonly RL_ACT: RateLimit;
  readonly RL_AUTH_FAIL: RateLimit;
  readonly RL_INGEST: RateLimit;
  readonly RL_SPARE: RateLimit;
  readonly PROBE_KEY_SHA256: string;
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value, null, 1), { status, headers: { "content-type": "application/json" } });

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

// ---------- Question 8: thrown errors across RPC ----------
export class Callee extends WorkerEntrypoint<Env> {
  throwPlain(): never {
    throw new Error("plain failure");
  }
  throwWithCode(): never {
    const error = new Error("coded failure") as Error & { code?: string; detail?: unknown };
    error.code = "INBOX_NOT_FOUND";
    error.detail = { inboxId: "x" };
    throw error;
  }
  throwTypeError(): never {
    throw new TypeError("type failure");
  }
  async rejectAsync(): Promise<never> {
    throw new RangeError("async failure");
  }
  returnValue() {
    return { ok: false as const, error: "inbox not found" };
  }
}

// ---------- Question 10: deleteAll() and a stray call ----------
export class ProbeDO extends DurableObject<Env> {
  private readonly guarded: boolean;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Mirrors InboxDO: migrations run in the constructor, unless guarded.
    this.guarded = ctx.id.name?.startsWith("guarded-") ?? false;
    if (!this.guarded) this.migrate();
  }
  private migrate() {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, body TEXT)");
  }
  private provisioned(): boolean {
    const t = this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'provisioned'").toArray();
    return t.length > 0 && this.ctx.storage.sql.exec("SELECT 1 FROM provisioned").toArray().length > 0;
  }
  initialise() {
    this.migrate();
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS provisioned (at INTEGER NOT NULL)");
    this.ctx.storage.sql.exec("INSERT INTO provisioned (at) VALUES (?)", Date.now());
    return this.state();
  }
  async write(n: number) {
    if (this.guarded && !this.provisioned()) return { refused: true, state: await this.state() };
    for (let i = 0; i < n; i++) this.ctx.storage.sql.exec("INSERT OR REPLACE INTO messages VALUES (?, ?)", crypto.randomUUID(), "x".repeat(1000));
    return { refused: false, state: await this.state() };
  }
  async setAlarm() {
    await this.ctx.storage.setAlarm(Date.now() + 3_600_000);
    return this.state();
  }
  async alarm() {}
  async wipe() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return this.state();
  }
  async state() {
    const tables = this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray().map((r) => r.name);
    const rows = tables.includes("messages") ? Number(this.ctx.storage.sql.exec("SELECT count(*) AS n FROM messages").one().n) : null;
    return { tables, rows, sqlBytes: this.ctx.storage.sql.databaseSize, alarm: await this.ctx.storage.getAlarm(), provisioned: tables.includes("provisioned") ? this.provisioned() : false };
  }
  abort() {
    this.ctx.abort("probe reset");
  }
}

// ---------- Question 9: deletion Workflow ----------
export class DeleteInbox extends WorkflowEntrypoint<Env, { readonly prefix: string }> {
  async run(event: WorkflowEvent<{ readonly prefix: string }>, step: WorkflowStep) {
    const started = Date.now();
    let batches = 0;
    let deleted = 0;
    for (;;) {
      // One step per batch: list 1,000 keys and delete them (2 subrequests).
      const result = await step.do(`batch-${batches}`, { retries: { limit: 5, delay: "5 seconds", backoff: "exponential" } }, async () => {
        const page = await this.env.MAIL.list({ prefix: event.payload.prefix, limit: 1000 });
        const keys = page.objects.map((o) => o.key);
        if (keys.length > 0) await this.env.MAIL.delete(keys);
        return { count: keys.length, more: page.truncated };
      });
      batches++;
      deleted += result.count;
      if (result.count === 0 || !result.more) break;
    }
    const left = await step.do("verify", async () => (await this.env.MAIL.list({ prefix: event.payload.prefix, limit: 1 })).objects.length);
    return { batches, deleted, left, wallMs: Date.now() - started };
  }
}

// ---------- Router ----------
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const key = request.headers.get("x-probe-key") ?? "";
    if (hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))) !== env.PROBE_KEY_SHA256) {
      return new Response("not found", { status: 404 });
    }
    const url = new URL(request.url);
    const q = (name: string) => url.searchParams.get(name) ?? "";
    const colo = (request as Request & { cf?: { colo?: string } }).cf?.colo;

    switch (url.pathname) {
      // Question 6: D1 credential lookup latency.
      case "/d1/seed": {
        const db = q("db") === "replicated" ? env.DB_REPLICATED : env.DB;
        await db.exec("CREATE TABLE IF NOT EXISTS credentials (key_id TEXT PRIMARY KEY, hash BLOB NOT NULL, principal_id TEXT NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER)");
        const n = Number(q("n") || "1000");
        const stmts = [];
        for (let i = 0; i < n; i++) {
          stmts.push(db.prepare("INSERT OR IGNORE INTO credentials VALUES (?, ?, ?, ?, NULL)").bind(`k${q("from")}-${i}`, new Uint8Array(32), `p${i % 500}`, Date.now() + 86_400_000));
        }
        await db.batch(stmts);
        const count = await db.prepare("SELECT count(*) AS n FROM credentials").first<{ n: number }>();
        return json({ count: count?.n });
      }
      case "/d1/lookup": {
        const mode = q("mode");
        const target = mode === "replicated-primary" || mode === "replicated-unconstrained" ? env.DB_REPLICATED : env.DB;
        const session = mode === "replicated-unconstrained" ? target.withSession("first-unconstrained") : mode === "replicated-primary" ? target.withSession("first-primary") : undefined;
        const t0 = performance.now();
        const stmt = (session ?? target).prepare("SELECT key_id, hash, principal_id, expires_at, revoked_at FROM credentials WHERE key_id = ?").bind(q("keyId") || "k0-1");
        const result = await stmt.run();
        const ms = performance.now() - t0;
        return json({ mode, ms, colo, servedByRegion: result.meta.served_by_region, servedByPrimary: result.meta.served_by_primary, sqlMs: result.meta.duration, rows: result.results.length });
      }
      // Question 7: five Rate Limiting bindings.
      case "/ratelimit": {
        const names = ["RL_READ", "RL_ACT", "RL_AUTH_FAIL", "RL_INGEST", "RL_SPARE"] as const;
        const which = q("binding");
        const out: Record<string, boolean> = {};
        for (const name of names) {
          if (which && which !== name) continue;
          out[name] = (await env[name].limit({ key: q("key") || "probe" })).success;
        }
        return json({ colo, out });
      }
      // Question 8: thrown errors across RPC.
      case "/rpc": {
        const methods = ["throwPlain", "throwWithCode", "throwTypeError", "rejectAsync", "returnValue"] as const;
        const out: Record<string, unknown> = {};
        for (const m of methods) {
          try {
            out[m] = { returned: await (env.CALLEE as any)[m]() };
          } catch (e) {
            const err = e as Error & Record<string, unknown>;
            out[m] = {
              thrown: true,
              ctor: err?.constructor?.name,
              name: err?.name,
              message: err?.message,
              code: err?.code,
              detail: err?.detail,
              ownKeys: err ? Object.getOwnPropertyNames(err) : [],
              remote: err?.remote,
              stackHasCallee: String(err?.stack ?? "").includes("Callee"),
            };
          }
        }
        return json(out);
      }
      // Question 9: seed R2 and run the deletion Workflow.
      case "/r2/seed": {
        const prefix = q("prefix");
        const from = Number(q("from"));
        const n = Number(q("n") || "500");
        const body = "x".repeat(1024);
        const puts = [];
        for (let i = from; i < from + n; i++) puts.push(env.MAIL.put(`${prefix}${String(i).padStart(6, "0")}/raw.eml`, body));
        await Promise.all(puts);
        return json({ put: n });
      }
      case "/r2/count": {
        let n = 0;
        let cursor: string | undefined;
        do {
          const page = await env.MAIL.list({ prefix: q("prefix"), cursor, limit: 1000 });
          n += page.objects.length;
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
        return json({ count: n });
      }
      case "/workflow/create": {
        try {
          const instance = await env.DELETE_INBOX.create({ id: q("id"), params: { prefix: q("prefix") } });
          return json({ created: instance.id });
        } catch (e) {
          return json({ error: String(e) }, 409);
        }
      }
      case "/workflow/status": {
        const instance = await env.DELETE_INBOX.get(q("id"));
        return json(await instance.status());
      }
      // Question 10: Durable Object after deleteAll().
      case "/do": {
        const stub = env.PROBE_DO.jurisdiction("eu").getByName(q("name"));
        const op = q("op");
        try {
          if (op === "initialise") return json(await stub.initialise());
          if (op === "write") return json(await stub.write(Number(q("n") || "100")));
          if (op === "alarm") return json(await stub.setAlarm());
          if (op === "wipe") return json(await stub.wipe());
          if (op === "state") return json(await stub.state());
          if (op === "abort") {
            try { await stub.abort(); } catch (e) { return json({ aborted: String(e) }); }
            return json({ aborted: "no error" });
          }
        } catch (e) {
          return json({ error: String(e) }, 500);
        }
        return json({ error: "op?" }, 400);
      }
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
