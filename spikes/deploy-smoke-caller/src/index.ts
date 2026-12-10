// POST { "method": "...", "ctx": {...}, "input": {...} } with
// `Authorization: Bearer <probe key>`. Forwards one provisioning RPC call
// (ADR 0004) through the service binding and answers its result as JSON.
interface Env {
  readonly PROVISIONING: Record<string, (ctx: unknown, input: unknown) => Promise<unknown>>;
  /** Hex SHA-256 of the probe key; the key is never in config. */
  readonly PROBE_KEY_SHA256: string;
}

const METHODS = new Set([
  "createInbox", "getInbox", "listInboxes", "updateInbox", "isAddressAvailable", "getSenderPolicy",
  "listQuarantine", "findMessages", "eraseMessages", "getInboxStatus", "pauseInbox", "resumeInbox", "deleteInbox", "setPolicyMode",
  "addAllowlistEntries", "removeAllowlistEntries", "createPrincipal", "listPrincipals", "deletePrincipal",
  "issueCredential", "rotateCredential", "revokeCredential", "listCredentials", "setGrant", "removeGrant", "listGrants",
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
    let body: { method?: unknown; ctx?: unknown; input?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "invalid JSON" }, { status: 400 });
    }
    const { method, ctx, input } = body;
    if (typeof method !== "string" || !METHODS.has(method)) return Response.json({ error: "unknown method" }, { status: 400 });
    const target = env.PROVISIONING[method];
    if (typeof target !== "function") return Response.json({ error: "method not bound" }, { status: 400 });
    const started = Date.now();
    try {
      const result = await target(ctx, input);
      return Response.json({ ms: Date.now() - started, result });
    } catch (error) {
      return Response.json({ ms: Date.now() - started, thrown: String(error) }, { status: 500 });
    }
  },
};
