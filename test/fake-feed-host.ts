/**
 * Seam A of spec #195: a scripted fake feed host. It is the test pool's one
 * outbound-fetch interception point (`outboundService` in `vitest.config.ts`),
 * so every `fetch()` the Worker makes to the internet lands here and never
 * reaches the network. Production code takes no injected fetcher.
 *
 * It runs in Node, outside workerd. Tests script it over the same outbound
 * path, by fetching the control origin `CONTROL_ORIGIN` (`test/feed-host.ts`
 * wraps that): `PUT /script` sets the response a feed URL answers until the
 * next script, `GET /requests?url=` returns the requests that URL received.
 * A script can drip a long body (`drip`), or hold its answer (`delayMs`).
 * A URL with no script answers 599, so a fetch the test did not expect fails
 * loudly. Tests use their own feed host names, so files running in parallel
 * never share a script.
 */

export const CONTROL_ORIGIN = "https://fake-feed-host.control";

export interface ScriptedResponse {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Answer only after this long, as a hung host would. */
  readonly delayMs?: number;
  /**
   * Stream `chunks` chunks of 64 KiB filled with `fill`, one every
   * `intervalMs`, ending early if the fetcher cancels. The bridge between
   * workerd and this host reads ahead, so a body is bounded by time, not
   * backpressure: a fetcher that read it whole would wait `chunks × intervalMs`.
   */
  readonly drip?: { readonly fill: string; readonly chunks: number; readonly intervalMs: number };
}

export interface SeenRequest {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
}

export const fakeFeedHost = () => {
  const scripts = new Map<string, ScriptedResponse>();
  const requests = new Map<string, SeenRequest[]>();

  const control = async (request: Request, url: URL): Promise<Response> => {
    if (request.method === "PUT" && url.pathname === "/script") {
      const { url: feedUrl, response } = (await request.json()) as { url: string; response: ScriptedResponse };
      scripts.set(feedUrl, response);
      return new Response(null, { status: 204 });
    }
    if (request.method === "GET" && url.pathname === "/requests") {
      return Response.json(requests.get(url.searchParams.get("url") ?? "") ?? []);
    }

    return new Response("unknown control request", { status: 400 });
  };

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.origin === CONTROL_ORIGIN) return control(request, url);
    const seen = requests.get(request.url) ?? [];
    seen.push({ method: request.method, headers: Object.fromEntries(request.headers) });
    requests.set(request.url, seen);
    const script = scripts.get(request.url);
    if (script === undefined) return new Response("fake feed host: no script for this URL", { status: 599 });
    if (script.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, script.delayMs));
    if (script.drip !== undefined) {
      const { fill, chunks, intervalMs } = script.drip;
      const chunk = new TextEncoder().encode(fill.repeat(Math.ceil(65_536 / fill.length)).slice(0, 65_536));
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull: async (controller) => {
          if (sent === chunks) return controller.close();
          await new Promise((resolve) => setTimeout(resolve, intervalMs));
          sent += 1;
          controller.enqueue(chunk);
        },
      });
      return new Response(body, { status: script.status, headers: script.headers ?? {} });
    }
    return new Response(script.body ?? null, { status: script.status, headers: script.headers ?? {} });
  };
};
