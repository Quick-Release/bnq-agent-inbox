/**
 * A fake DNS-over-HTTPS server (JSON API, as `cloudflare-dns.com/dns-query`
 * answers it), bound as `DNS_RESOLVER` in `vitest.config.ts` so tests never
 * reach the network. It runs in Node, outside the Worker.
 *
 * The queried name picks the answer:
 * - `dns-a-*`: an A record; `dns-aaaa-*`: an AAAA record;
 * - `dns-cname-*`: a CNAME record, answered only to a CNAME query;
 * - `dns-down-*`: HTTP 503; `dns-servfail-*`: DNS status 2 (SERVFAIL);
 * - anything else: NXDOMAIN (status 3).
 */
const TYPES = { A: 1, AAAA: 28, CNAME: 5 } as const;

export const fakeDoh = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const name = url.searchParams.get("name") ?? "";
  const type = url.searchParams.get("type") as keyof typeof TYPES | null;
  if (request.headers.get("accept") !== "application/dns-json" || type === null || !(type in TYPES)) {
    return new Response("bad request", { status: 400 });
  }
  if (name.startsWith("dns-down-")) return new Response("unavailable", { status: 503 });
  const answer = (status: number, records: ReadonlyArray<{ type: number; data: string }> = []) =>
    Response.json(
      { Status: status, Question: [{ name, type: TYPES[type] }], Answer: records.map((r) => ({ name, TTL: 300, ...r })) },
      { headers: { "content-type": "application/dns-json" } },
    );
  if (name.startsWith("dns-servfail-")) return answer(2);
  if (name.startsWith("dns-a-") && type === "A") return answer(0, [{ type: TYPES.A, data: "192.0.2.1" }]);
  if (name.startsWith("dns-aaaa-") && type === "AAAA") return answer(0, [{ type: TYPES.AAAA, data: "2001:db8::1" }]);
  if (name.startsWith("dns-cname-") && type === "CNAME") return answer(0, [{ type: TYPES.CNAME, data: "elsewhere.example." }]);
  if (/^dns-(a|aaaa|cname)-/.test(name)) return answer(0);
  return answer(3);
};
