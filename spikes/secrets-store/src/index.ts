interface Env {
  readonly PROBE: { get(): Promise<string> };
}

export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const started = Date.now();
    const value = await env.PROBE.get();
    const ms = Date.now() - started;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    const prefix = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
    return Response.json({ sha256Prefix: prefix, getMs: ms });
  },
};
