/**
 * A fake of the Cloudflare DNS records list API
 * (`GET /client/v4/zones/{zone_id}/dns_records`), so tests never reach the
 * network. It serves one zone's records and honours the filters the host check
 * uses: `name.exact`, `name.endswith` (both case-insensitive), `match`
 * (`all` by default) and `page`/`per_page`. Anything else it refuses with 400,
 * so a query the real API would read differently fails the test.
 *
 * It runs both inside the Worker (host-lookup tests) and in Node, bound as
 * `DNS_RECORDS_API` in `vitest.config.ts` over `test/dns-zone.ts`
 * (provisioning tests). The first label of the queried name can make it fail:
 * `dns-down-*` answers 503, `dns-ratelimit-*` 429, `dns-error-*` an API error
 * in a 200, and `dns-slow-*` never answers.
 */
export interface FakeDnsRecord {
  readonly name: string;
  readonly type: string;
}

export interface FakeDnsRecordsOptions {
  readonly zoneId: string;
  readonly token: string;
  readonly records: ReadonlyArray<FakeDnsRecord>;
}

const KNOWN_PARAMS = new Set(["name.exact", "name.endswith", "match", "page", "per_page"]);

const failure = (status: number, code: number, message: string) =>
  Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });

export const fakeDnsRecordsApi = ({ zoneId, token, records }: FakeDnsRecordsOptions) => async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== "https://api.cloudflare.com") return failure(400, 7000, "bad request");
  if (request.headers.get("authorization") !== `Bearer ${token}`) return failure(403, 10000, "Authentication error");
  if (url.pathname !== `/client/v4/zones/${zoneId}/dns_records`) return failure(404, 7003, "Could not route to zone");
  for (const key of url.searchParams.keys()) if (!KNOWN_PARAMS.has(key)) return failure(400, 9000, `unknown parameter ${key}`);

  const queried = (url.searchParams.get("name.exact") ?? url.searchParams.get("name.endswith") ?? "").replace(/^\./, "");
  if (queried.startsWith("dns-down-")) return failure(503, 10000, "service unavailable");
  if (queried.startsWith("dns-ratelimit-")) return failure(429, 10000, "rate limited");
  if (queried.startsWith("dns-error-")) return Response.json({ success: false, errors: [{ code: 1000, message: "internal" }], messages: [], result: null });
  if (queried.startsWith("dns-slow-")) {
    return new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason)));
  }

  const exact = url.searchParams.get("name.exact")?.toLowerCase();
  const endsWith = url.searchParams.get("name.endswith")?.toLowerCase();
  const tests = [
    ...(exact === undefined ? [] : [(name: string) => name === exact]),
    ...(endsWith === undefined ? [] : [(name: string) => name.endsWith(endsWith)]),
  ];
  const any = url.searchParams.get("match") === "any";
  const matching = records.filter(({ name }) => {
    const lower = name.toLowerCase();
    return tests.length === 0 || (any ? tests.some((t) => t(lower)) : tests.every((t) => t(lower)));
  });

  const page = Number(url.searchParams.get("page") ?? "1");
  const perPage = Number(url.searchParams.get("per_page") ?? "100");
  const result = matching.slice((page - 1) * perPage, page * perPage).map((record, i) => ({ id: `rec-${i}`, ...record, content: "" }));
  return Response.json({
    success: true,
    errors: [],
    messages: [],
    result,
    result_info: { page, per_page: perPage, count: result.length, total_count: matching.length, total_pages: Math.ceil(matching.length / perPage) },
  });
};
