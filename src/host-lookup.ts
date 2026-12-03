/**
 * Is a name a host on the mail domain? (ADR 0001.) Organization sites on `bnq.pt`
 * exist only as DNS records, so an inbox name is checked with a
 * DNS-over-HTTPS query for `<name>.<mail domain>` before it is used.
 *
 * The resolver is injected through the environment (`DNS_RESOLVER`, a
 * `Fetcher` that answers the DoH JSON API); tests bind a fake. Without it the
 * Worker asks Cloudflare's public resolver.
 */
import type { Env } from "./env.ts";

const PUBLIC_DOH = "https://cloudflare-dns.com/dns-query";
const LOOKUP_TIMEOUT_MS = 3_000;

/** DNS record types that make a name a host: A, AAAA, CNAME (RFC 1035, RFC 3596). */
const HOST_TYPES = { A: 1, AAAA: 28, CNAME: 5 } as const;
const NOERROR = 0;
const NXDOMAIN = 3;

/** The lookup could not give an answer; callers fail closed. */
export class HostLookupFailed extends Error {
  override readonly name = "HostLookupFailed";
}

export interface HostLookup {
  /** True when any A, AAAA or CNAME record exists. Throws `HostLookupFailed` when it cannot tell. */
  hasRecords(host: string): Promise<boolean>;
}

const queryType = async (fetcher: Pick<Fetcher, "fetch">, host: string, type: keyof typeof HOST_TYPES): Promise<boolean> => {
  const url = `${PUBLIC_DOH}?${new URLSearchParams({ name: host, type })}`;
  let body: unknown;
  try {
    const response = await fetcher.fetch(url, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) throw new HostLookupFailed(`DoH ${type} ${host}: HTTP ${response.status}`);
    body = await response.json();
  } catch (error) {
    if (error instanceof HostLookupFailed) throw error;
    throw new HostLookupFailed(`DoH ${type} ${host}: ${String(error)}`);
  }
  const answer = body as { Status?: unknown; Answer?: ReadonlyArray<{ type?: unknown }> } | null;
  if (answer?.Status === NXDOMAIN) return false;
  if (answer?.Status !== NOERROR) throw new HostLookupFailed(`DoH ${type} ${host}: status ${String(answer?.Status)}`);
  const hostTypes: ReadonlyArray<unknown> = Object.values(HOST_TYPES);
  return (answer.Answer ?? []).some((record) => hostTypes.includes(record.type));
};

export const hostLookup = (env: Pick<Env, "DNS_RESOLVER">): HostLookup => {
  const fetcher = env.DNS_RESOLVER ?? { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init) };
  return {
    async hasRecords(host) {
      const answers = await Promise.allSettled(
        (Object.keys(HOST_TYPES) as Array<keyof typeof HOST_TYPES>).map((type) => queryType(fetcher, host, type)),
      );
      // A record found is an answer even if another query failed.
      if (answers.some((a) => a.status === "fulfilled" && a.value)) return true;
      const failed = answers.find((a): a is PromiseRejectedResult => a.status === "rejected");
      if (failed) throw failed.reason instanceof HostLookupFailed ? failed.reason : new HostLookupFailed(String(failed.reason));
      return false;
    },
  };
};
