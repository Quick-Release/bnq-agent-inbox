import { describe, expect, it } from "vitest";
import { hostLookup, HostLookupFailed } from "../src/host-lookup.ts";
import { type FakeDnsRecord, fakeDnsRecordsApi } from "./fake-dns-records.ts";

/**
 * The host check (ADR 0001, amended 2026-12-08): a name is a host when the
 * mail zone has a record of any type at it or below it, asked of the
 * Cloudflare DNS records API. A wildcard record never makes a name a host.
 */

const ZONE_ID = "zone-under-test";
const TOKEN = "dns-read-token";
const secret = (value: string) => ({ get: async () => value });

const lookupOver = (records: ReadonlyArray<FakeDnsRecord>) =>
  hostLookup({
    DNS_RECORDS_API: { fetch: (input, init) => fakeDnsRecordsApi({ zoneId: ZONE_ID, token: TOKEN, records })(new Request(input, init)) },
    DNS_READ_TOKEN: secret(TOKEN),
    MAIL_ZONE_ID: ZONE_ID,
  });

describe("host lookup over the Cloudflare DNS records API", () => {
  it("does not count a name covered only by a wildcard record", async () => {
    const lookup = lookupOver([{ name: "*.example.test", type: "A" }, { name: "example.test", type: "MX" }]);
    expect(await lookup.isHost("fresh-name.example.test")).toBe(false);
  });

  it("counts an explicit record of any type at the name, under a wildcard too", async () => {
    for (const type of ["A", "AAAA", "CNAME", "MX", "TXT", "HTTPS", "CAA"]) {
      const lookup = lookupOver([{ name: "*.example.test", type: "A" }, { name: "site.example.test", type }]);
      expect(await lookup.isHost("site.example.test"), type).toBe(true);
      expect(await lookup.isHost("Site.Example.Test"), type).toBe(true);
    }
  });

  it("counts a record below the name, a wildcard below it included", async () => {
    for (const name of ["_dmarc.send.example.test", "a.b.send.example.test", "*.send.example.test"]) {
      expect(await lookupOver([{ name, type: "TXT" }]).isHost("send.example.test"), name).toBe(true);
    }
  });

  it("does not count a name that merely ends with the same letters", async () => {
    const lookup = lookupOver([{ name: "presend.example.test", type: "A" }, { name: "x.presend.example.test", type: "A" }]);
    expect(await lookup.isHost("send.example.test")).toBe(false);
  });
});

describe("host lookup fails closed", () => {
  const lookupAnswering = (answer: (request: Request) => Promise<Response>, token = secret(TOKEN)) =>
    hostLookup({ DNS_RECORDS_API: { fetch: (input, init) => answer(new Request(input, init)) }, DNS_READ_TOKEN: token, MAIL_ZONE_ID: ZONE_ID });

  it("throws HostLookupFailed on non-2xx answers, rate limiting included", async () => {
    for (const status of [400, 403, 404, 429, 500, 503]) {
      const lookup = lookupAnswering(async () => Response.json({ success: false, errors: [{ code: 10000, message: "no" }], result: null }, { status }));
      await expect(lookup.isHost("name.example.test"), String(status)).rejects.toBeInstanceOf(HostLookupFailed);
    }
  });

  it("throws HostLookupFailed on an API error in a 200, or an answer it cannot read", async () => {
    for (const body of [
      JSON.stringify({ success: false, errors: [{ code: 1000, message: "error" }], result: [] }),
      JSON.stringify({ success: true, result: null }),
      JSON.stringify(null),
      "not json",
    ]) {
      const lookup = lookupAnswering(async () => new Response(body, { status: 200 }));
      await expect(lookup.isHost("name.example.test"), body).rejects.toBeInstanceOf(HostLookupFailed);
    }
  });

  it("throws HostLookupFailed when the token is refused", async () => {
    const lookup = hostLookup({
      DNS_RECORDS_API: { fetch: (input, init) => fakeDnsRecordsApi({ zoneId: ZONE_ID, token: TOKEN, records: [] })(new Request(input, init)) },
      DNS_READ_TOKEN: secret("some-other-token"),
      MAIL_ZONE_ID: ZONE_ID,
    });
    await expect(lookup.isHost("name.example.test")).rejects.toBeInstanceOf(HostLookupFailed);
  });

  it("throws HostLookupFailed when the network fails or the API does not answer in time", async () => {
    const neverAnswers = (request: Request) =>
      new Promise<Response>((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason)));
    for (const answer of [async () => { throw new TypeError("network down"); }, neverAnswers]) {
      await expect(lookupAnswering(answer).isHost("name.example.test")).rejects.toBeInstanceOf(HostLookupFailed);
    }
  });

  it("throws HostLookupFailed when the token secret cannot be read", async () => {
    const missing = { get: async (): Promise<string> => { throw new Error('Secret "DNS_READ_TOKEN" not found'); } };
    await expect(lookupAnswering(async () => Response.json({ success: true, result: [] }), missing).isHost("name.example.test"))
      .rejects.toBeInstanceOf(HostLookupFailed);
  });

  it("still answers true when one question finds a record and the other fails", async () => {
    const lookup = lookupAnswering(async (request) =>
      new URL(request.url).searchParams.has("name.exact")
        ? Response.json({ success: true, result: [{ name: "name.example.test", type: "A" }] })
        : new Response("unavailable", { status: 503 }));
    expect(await lookup.isHost("name.example.test")).toBe(true);
  });
});
