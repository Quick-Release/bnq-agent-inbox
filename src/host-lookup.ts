/**
 * Is a name a host on the mail domain? (ADR 0001, amended 2026-12-08.) A host
 * is a name with its own DNS record (GLOSSARY.md), so the check asks the
 * Cloudflare DNS records API of the mail zone, not public DNS: a proxied
 * explicit record and a proxied wildcard answer alike over DNS, while the API
 * stores a wildcard under its own name (`*.<mail domain>`), which never
 * matches.
 *
 * A name is a host when the zone has a record of any type at `<name>` or at
 * any name below it (`….<name>`). Both questions ask for one record only, so an
 * empty answer never depends on paging.
 *
 * The API token is a Secrets Store secret with DNS Read on the mail zone only
 * (ADR 0008); the zone id is a plain variable. Tests bind `DNS_RECORDS_API`,
 * a fake of the API; without it the Worker calls `api.cloudflare.com`.
 */
import type { Env } from "./env.ts";

const API_ORIGIN = "https://api.cloudflare.com";
const LOOKUP_TIMEOUT_MS = 3_000;

/** The lookup could not give an answer; callers fail closed. */
export class HostLookupFailed extends Error {
  override readonly name = "HostLookupFailed";
}

export interface HostLookup {
  /** True when the zone has any record at `host` or below it. Throws `HostLookupFailed` when it cannot tell. */
  isHost(host: string): Promise<boolean>;
}

/** What the lookup calls the DNS records API through: `Fetcher.fetch`, or the global `fetch`. */
type DnsRecordsFetcher = Pick<Fetcher, "fetch">;

/** Does any record in the zone match `filter`? Asks for one record. */
const anyRecord = (fetcher: DnsRecordsFetcher, zoneId: string, token: string) => async (filter: Record<string, string>): Promise<boolean> => {
  const query = new URLSearchParams({ ...filter, per_page: "1" });
  const url = `${API_ORIGIN}/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records?${query}`;
  const label = `DNS records ${Object.entries(filter).map(([k, v]) => `${k}=${v}`).join(" ")}`;
  let body: unknown;
  try {
    const response = await fetcher.fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) throw new HostLookupFailed(`${label}: HTTP ${response.status}`);
    body = await response.json();
  } catch (error) {
    if (error instanceof HostLookupFailed) throw error;
    throw new HostLookupFailed(`${label}: ${String(error)}`);
  }
  const answer = body as { success?: unknown; result?: unknown } | null;
  if (answer?.success !== true || !Array.isArray(answer.result)) throw new HostLookupFailed(`${label}: unsuccessful answer`);
  return answer.result.length > 0;
};

/** What the lookup reads from the Worker's env; the API needs only `fetch`. */
export type HostLookupEnv = Pick<Env, "DNS_READ_TOKEN" | "MAIL_ZONE_ID"> & { readonly DNS_RECORDS_API?: DnsRecordsFetcher };

export const hostLookup = (env: HostLookupEnv): HostLookup => {
  const fetcher: DnsRecordsFetcher = env.DNS_RECORDS_API ?? { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init) };
  return {
    async isHost(host) {
      if (!env.MAIL_ZONE_ID) throw new HostLookupFailed("MAIL_ZONE_ID is not set");
      let token: string;
      try {
        token = await env.DNS_READ_TOKEN.get();
      } catch (error) {
        throw new HostLookupFailed(`DNS_READ_TOKEN: ${String(error)}`);
      }
      const name = host.toLowerCase();
      const ask = anyRecord(fetcher, env.MAIL_ZONE_ID, token);
      const answers = await Promise.allSettled([ask({ "name.exact": name }), ask({ "name.endswith": `.${name}` })]);
      // A record found is an answer even if the other question failed.
      if (answers.some((a) => a.status === "fulfilled" && a.value)) return true;
      const failed = answers.find((a): a is PromiseRejectedResult => a.status === "rejected");
      if (failed) throw failed.reason instanceof HostLookupFailed ? failed.reason : new HostLookupFailed(String(failed.reason));
      return false;
    },
  };
};
