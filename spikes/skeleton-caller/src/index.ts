// POST { "as": "a" | "b", "method": "...", "args": [...] } with
// Authorization: Bearer $CALLER_TOKEN. Forwards to the provisioning RPC.
interface Env {
  readonly CLIENT_A: Record<string, (...args: unknown[]) => Promise<unknown>>;
  readonly CLIENT_B: Record<string, (...args: unknown[]) => Promise<unknown>>;
  readonly CALLER_TOKEN: string;
}

const METHODS = new Set(["whoAmI", "createInbox", "listMessages", "searchMessages", "deadLetters"]);

const timingSafeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const auth = request.headers.get("authorization") ?? "";
    if (!env.CALLER_TOKEN || !timingSafeEqual(auth, `Bearer ${env.CALLER_TOKEN}`)) {
      return new Response("unauthorized", { status: 401 });
    }
    if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
    const { as, method, args = [] } = (await request.json()) as { as: string; method: string; args?: unknown[] };
    if (!METHODS.has(method)) return Response.json({ error: "unknown method" }, { status: 400 });
    const target = as === "b" ? env.CLIENT_B : env.CLIENT_A;
    const started = Date.now();
    try {
      const result = await target[method]!(...args);
      return Response.json({ ok: true, ms: Date.now() - started, result });
    } catch (error) {
      return Response.json({ ok: false, ms: Date.now() - started, error: String(error) }, { status: 500 });
    }
  },
};
