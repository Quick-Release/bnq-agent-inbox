import type { FakeDnsRecord } from "./fake-dns-records.ts";

/**
 * The mail zone every test runs against, served by the fake DNS records API
 * bound as `DNS_RECORDS_API` (`vitest.config.ts`). It has a wildcard record,
 * as `quickcloud.dev` does, so every inbox the suite creates proves a
 * wildcard-only name is not a host (ADR 0001, amended 2026-12-08).
 *
 * Names starting `dns-down-`, `dns-ratelimit-`, `dns-error-` or `dns-slow-`
 * make the fake answer 503, 429, an API error, or nothing (the lookup times out).
 */
export const TEST_ZONE_ID = "test-zone-id";
/** Placeholder value of the local `DNS_READ_TOKEN` secret, seeded in `test/setup.ts`. */
export const TEST_DNS_READ_TOKEN = "local-test-dns-read-token";

export const TEST_ZONE_RECORDS: ReadonlyArray<FakeDnsRecord> = [
  { name: "example.test", type: "MX" },
  { name: "example.test", type: "TXT" },
  { name: "*.example.test", type: "A" },
  { name: "*.example.test", type: "AAAA" },
  { name: "host-site.example.test", type: "A" },
  { name: "host-cms.example.test", type: "CNAME" },
  { name: "host-verify.example.test", type: "TXT" },
  { name: "host-mail.example.test", type: "MX" },
  { name: "_dmarc.host-below.example.test", type: "TXT" },
  { name: "*.host-wild.example.test", type: "A" },
];
