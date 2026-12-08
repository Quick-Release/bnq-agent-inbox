import { type FakeDnsRecord, fakeDnsRecordsApi } from "./fake-dns-records.ts";

/**
 * A fake of the parts of the Cloudflare API the DNS-read token rotation uses
 * (`scripts/dns-read-rotation.ts`), so its tests never reach Cloudflare:
 *
 * - account tokens: `GET …/tokens/permission_groups`, `POST …/tokens`,
 *   `DELETE …/tokens/{id}`, only with the token manager's value;
 * - Secrets Store: list stores, list secrets, create and replace a secret,
 *   only with a live token holding `Secrets Store Write`;
 * - the DNS records list of one zone, only with a live token holding
 *   `DNS Read` on that zone (served by `fakeDnsRecordsApi`).
 *
 * Tests read the account's state directly (`tokens`, `storeValue`) to see
 * what the rotation left behind. `failNext` makes the next matching call fail.
 */
export interface FakeToken {
  readonly id: string;
  readonly value: string;
  readonly name: string;
  readonly expiresOn: string | undefined;
  readonly accountGroups: ReadonlyArray<string>;
  readonly zoneGroups: ReadonlyArray<string>;
  readonly zoneId: string | undefined;
  revoked: boolean;
}

const GROUPS = ["DNS Read", "DNS Write", "Secrets Store Read", "Secrets Store Write", "Workers Scripts Write"].map((name, i) => ({ id: `pg-${i}`, name }));

const ok = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result });
const failure = (status: number, message: string) =>
  Response.json({ success: false, errors: [{ code: status, message }], messages: [], result: null }, { status });

export interface FakeCloudflareAccountOptions {
  readonly accountId: string;
  readonly managerToken: string;
  readonly zoneId: string;
  readonly records: ReadonlyArray<FakeDnsRecord>;
}

export const fakeCloudflareAccount = ({ accountId, managerToken, zoneId, records }: FakeCloudflareAccountOptions) => {
  const tokens: FakeToken[] = [];
  const store = { id: "store-1", name: "default_secrets_store", secrets: new Map<string, { id: string; value: string }>() };
  const failures: Array<{ method: string; path: RegExp; skip: number }> = [];
  let serial = 0;

  const bearer = (request: Request) => request.headers.get("authorization")?.replace(/^Bearer /, "");
  const live = (value: string | undefined) => tokens.find((t) => t.value === value && !t.revoked);
  const can = (request: Request, group: string) => live(bearer(request))?.accountGroups.includes(group) ?? false;

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace("/client/v4", "");
    const failAt = failures.findIndex((f) => f.method === request.method && f.path.test(path));
    const failing = failures[failAt];
    if (failing && failing.skip > 0) failing.skip -= 1;
    else if (failing) {
      failures.splice(failAt, 1);
      return failure(500, "injected failure");
    }

    const account = `/accounts/${accountId}`;
    if (path.startsWith(`${account}/tokens`)) {
      if (bearer(request) !== managerToken) return failure(403, "Authentication error");
      if (request.method === "GET" && path === `${account}/tokens/permission_groups`) return ok(GROUPS);
      if (request.method === "POST" && path === `${account}/tokens`) {
        const body = (await request.json()) as {
          name: string;
          expires_on?: string;
          policies: Array<{ resources: Record<string, string>; permission_groups: Array<{ id: string }> }>;
        };
        const named = (ids: Array<{ id: string }>) => ids.map(({ id }) => GROUPS.find((g) => g.id === id)?.name ?? "?");
        const accountPolicy = body.policies.find((p) => `com.cloudflare.api.account.${accountId}` in p.resources);
        const zonePolicy = body.policies.find((p) => Object.keys(p.resources).some((r) => r.startsWith("com.cloudflare.api.account.zone.")));
        serial += 1;
        const token: FakeToken = {
          id: `tok-${serial}`,
          value: `secret-value-${serial}-${crypto.randomUUID()}`,
          name: body.name,
          expiresOn: body.expires_on,
          accountGroups: accountPolicy ? named(accountPolicy.permission_groups) : [],
          zoneGroups: zonePolicy ? named(zonePolicy.permission_groups) : [],
          zoneId: zonePolicy ? Object.keys(zonePolicy.resources)[0]?.replace("com.cloudflare.api.account.zone.", "") : undefined,
          revoked: false,
        };
        tokens.push(token);
        return ok({ id: token.id, value: token.value, name: token.name });
      }
      const revoke = path.match(new RegExp(`^${account}/tokens/([^/]+)$`));
      if (request.method === "DELETE" && revoke) {
        const token = tokens.find((t) => t.id === revoke[1] && !t.revoked);
        if (!token) return failure(404, "token not found");
        token.revoked = true;
        return ok({ id: token.id });
      }
      return failure(404, "no route");
    }

    if (path.startsWith(`${account}/secrets_store/stores`)) {
      if (!can(request, "Secrets Store Write")) return failure(403, "Authentication error");
      if (request.method === "GET" && path === `${account}/secrets_store/stores`) return ok([{ id: store.id, name: store.name }]);
      const secretsPath = `${account}/secrets_store/stores/${store.id}/secrets`;
      if (request.method === "GET" && path === secretsPath) {
        const search = url.searchParams.get("search") ?? "";
        return ok([...store.secrets].filter(([name]) => name.includes(search)).map(([name, { id }]) => ({ id, name })));
      }
      if (request.method === "POST" && path === secretsPath) {
        const [created] = (await request.json()) as Array<{ name: string; value: string }>;
        if (!created || store.secrets.has(created.name)) return failure(409, "secret exists");
        const id = `sec-${store.secrets.size + 1}`;
        store.secrets.set(created.name, { id, value: created.value });
        return ok([{ id, name: created.name }]);
      }
      const patch = path.match(new RegExp(`^${secretsPath}/([^/]+)$`));
      if (request.method === "PATCH" && patch) {
        const entry = [...store.secrets.values()].find((s) => s.id === patch[1]);
        if (!entry) return failure(404, "secret not found");
        entry.value = ((await request.json()) as { value: string }).value;
        return ok({ id: entry.id });
      }
      return failure(404, "no route");
    }

    if (path === `/zones/${zoneId}/dns_records`) {
      const token = live(bearer(request));
      if (!token || token.zoneId !== zoneId || !token.zoneGroups.includes("DNS Read")) return failure(403, "Authentication error");
      return fakeDnsRecordsApi({ zoneId, token: token.value, records })(request);
    }
    return failure(404, "no route");
  };

  return {
    /** The Cloudflare API, as the rotation's `cloudflare` port. */
    api: { fetch: (input: string, init?: RequestInit) => handle(new Request(input, init)) },
    tokens,
    /** Adds a live token, as if minted earlier (the stage's current DNS-read token). */
    existingToken(fields: Partial<FakeToken> = {}): FakeToken {
      serial += 1;
      const token: FakeToken = {
        id: `tok-${serial}`,
        value: `secret-value-${serial}-${crypto.randomUUID()}`,
        name: "existing",
        expiresOn: undefined,
        accountGroups: [],
        zoneGroups: ["DNS Read"],
        zoneId,
        revoked: false,
        ...fields,
      };
      tokens.push(token);
      return token;
    },
    storeValue: (name: string) => store.secrets.get(name)?.value,
    putStoreValue: (name: string, value: string) => store.secrets.set(name, { id: `sec-${store.secrets.size + 1}`, value }),
    /** A `method` call whose API path (after `/client/v4`) matches `path` fails with a 500: the next one, or the one after `skip` matching calls. */
    failNext: (method: string, path: RegExp, skip = 0) => failures.push({ method, path, skip }),
  };
};
