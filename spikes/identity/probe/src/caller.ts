/** Spike 0005, question 8: the same RPC error probe from a separate Worker. */
import type { Callee } from "./index.ts";

interface Env {
  readonly CALLEE: Service<Callee>;
  readonly PROBE_KEY_SHA256: string;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const key = request.headers.get("x-probe-key") ?? "";
    if (hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))) !== env.PROBE_KEY_SHA256) {
      return new Response("not found", { status: 404 });
    }
    const out: Record<string, unknown> = {};
    for (const m of ["throwPlain", "throwWithCode", "throwTypeError", "rejectAsync", "returnValue"] as const) {
      try {
        out[m] = { returned: await (env.CALLEE as any)[m]() };
      } catch (e) {
        const err = e as Error & Record<string, unknown>;
        out[m] = { thrown: true, ctor: err?.constructor?.name, message: err?.message, code: err?.code, detail: err?.detail, remote: err?.remote };
      }
    }
    return new Response(JSON.stringify(out, null, 1), { headers: { "content-type": "application/json" } });
  },
} satisfies ExportedHandler<Env>;
