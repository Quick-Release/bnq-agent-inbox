/**
 * The live deletion check's caller Worker (#70). Throwaway: deployed with
 * Wrangler by `scripts/run-deletion-check.mjs` from the configuration in
 * `callerWranglerConfig` (`scripts/deletion-check.ts`), never part of the
 * Alchemy stack, and deleted through the API when the check ends.
 *
 * It stands in for Banquinha on the provisioning service binding (ADR 0004),
 * as `spikes/deploy-smoke-caller/` does, and also reads the stage's mail
 * bucket, control database and `InboxDO` namespace for the check's evidence.
 *
 * POST JSON with `Authorization: Bearer <probe key>` (its SHA-256 is set at
 * deploy; the key is never stored):
 * - `{ "op": "rpc", "method": "...", "ctx": {...}, "input": {...} }`
 * - `{ "op": "evidence", "inboxId": "..." }`
 * - `{ "op": "seed", "inboxId": "..." }`
 */
import type { InboxDO } from "../src/inbox-do.ts";
import { collectEvidence, seedLeftovers } from "./deletion-check-evidence.ts";

interface Env {
  readonly PROVISIONING: Record<string, (ctx: unknown, input: unknown) => Promise<unknown>>;
  readonly PROBE_KEY_SHA256: string;
  readonly MAIL: R2Bucket;
  readonly CONTROL: D1Database;
  readonly INBOX: DurableObjectNamespace<InboxDO>;
}

/** Only what the check calls. */
const METHODS: ReadonlySet<string> = new Set([
  "createInbox", "addAllowlistEntries", "getInbox", "deleteInbox",
  "createPrincipal", "setGrant", "issueCredential", "revokeCredential", "deletePrincipal",
]);

const sha256Hex = async (value: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

const sameHex = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const auth = request.headers.get("authorization") ?? "";
    const key = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!env.PROBE_KEY_SHA256 || !key || !sameHex(await sha256Hex(key), env.PROBE_KEY_SHA256)) {
      return new Response("unauthorized", { status: 401 });
    }
    if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
    let body: { op?: unknown; method?: unknown; ctx?: unknown; input?: unknown; inboxId?: unknown };
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "invalid JSON" }, { status: 400 });
    }
    try {
      if (body.op === "rpc") {
        const target = typeof body.method === "string" && METHODS.has(body.method) ? env.PROVISIONING[body.method] : undefined;
        if (typeof target !== "function") return Response.json({ error: "unknown method" }, { status: 400 });
        return Response.json({ result: await target(body.ctx, body.input) });
      }
      if (typeof body.inboxId !== "string") return Response.json({ error: "inboxId required" }, { status: 400 });
      const inboxId = body.inboxId;
      if (body.op === "evidence") {
        const ns = env.INBOX.jurisdiction("eu");
        return Response.json({
          evidence: await collectEvidence({ mail: env.MAIL, control: env.CONTROL, inbox: (id) => ns.get(ns.idFromName(id)) }, inboxId),
        });
      }
      if (body.op === "seed") {
        await seedLeftovers(env.CONTROL, inboxId, Date.now());
        return Response.json({ seeded: true });
      }
      return Response.json({ error: "unknown op" }, { status: 400 });
    } catch (error) {
      // The error's name only: a message could carry data.
      return Response.json({ thrown: error instanceof Error ? error.name : "unknown" }, { status: 500 });
    }
  },
};
