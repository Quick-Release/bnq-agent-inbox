/**
 * Rotates a stage's DNS-read token (ADR 0008, amended): the one
 * non-expiring Cloudflare token, with DNS Read on the stage's mail zone only,
 * that the host check (`src/host-lookup.ts`) uses at runtime.
 *
 * The steps, in order:
 * 1. mint the new token with no expiry;
 * 2. save it in Sigillo and copy it to Secrets Store;
 * 3. check one address lookup with it, through the host check's own code;
 * 4. revoke the old token, by the id kept in Sigillo;
 * 5. record the new id and the date in Sigillo;
 * 6. open a reminder issue due in 11 months.
 *
 * Every external system is a port, so tests run the rotation against fakes
 * (`test/dns-read-rotation.test.ts`); `scripts/rotate-dns-read-token.mjs`
 * wires the real ones. No token value is ever logged, put in an error message
 * or in the issue.
 */
import { HostLookupFailed, hostLookup } from "../src/host-lookup.ts";
import { HOUR_MS } from "../src/time.ts";
import { SECRETS_STORE } from "../state-store.ts";

/** The Cloudflare API (`api.cloudflare.com`), as `fetch`. */
export interface CloudflareApi {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

/** The stage's Sigillo env. `get` throws when the secret is missing. */
export interface Vault {
  get(name: string): Promise<string>;
  set(name: string, value: string): Promise<void>;
}

export interface IssueTracker {
  /** Opens an issue and returns its URL. */
  open(title: string, body: string): Promise<string>;
}

export interface RotationPorts {
  readonly cloudflare: CloudflareApi;
  readonly vault: Vault;
  readonly issues: IssueTracker;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
}

export interface RotationRequest {
  readonly stage: string;
  readonly accountId: string;
  /** The stage's mail zone. */
  readonly zoneId: string;
  /** A name the mail zone has a record at, such as the mail domain itself; the check must find it. */
  readonly checkHost: string;
  /** The token manager's value (docs/agents/cloudflare-credentials.md), which mints and revokes. */
  readonly managerToken: string;
  readonly today: Date;
}

/** Where a stage's token lives: Sigillo and Secrets Store share the value's name. */
export const dnsReadTokenNames = (stage: string) => {
  if (!/^[a-z][a-z0-9]*$/.test(stage)) throw new Error(`not a stage name: ${stage}`);
  const value = `BNQ_AGENT_INBOX_${stage.toUpperCase()}_DNS_READ_TOKEN`;
  return { value, id: `${value}_ID`, createdOn: `${value}_CREATED_ON` } as const;
};

const isoDate = (date: Date) => date.toISOString().slice(0, 10);

/** Eleven calendar months after `date` (UTC), on the same day or the month's last day. */
export const reminderDueDate = (date: Date): string => {
  const due = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 11, 1));
  const lastDay = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth() + 1, 0)).getUTCDate();
  due.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return isoDate(due);
};

const API = "https://api.cloudflare.com/client/v4";

/** Calls the Cloudflare API; a failure names the call and Cloudflare's errors, never a token. */
const caller = (api: CloudflareApi, token: string) => async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const response = await api.fetch(API + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = (await response.json().catch(() => null)) as { success?: boolean; result?: T; errors?: unknown } | null;
  if (!response.ok || answer?.success !== true) throw new Error(`${method} ${path} failed (${response.status}): ${JSON.stringify(answer?.errors ?? [])}`);
  return answer.result as T;
};

/** Creates or replaces one secret in the account's Secrets Store, as `scripts/put-store-secret.mjs` does. */
const copyToSecretsStore = async (storeApi: ReturnType<typeof caller>, accountId: string, name: string, value: string) => {
  const base = `/accounts/${accountId}/secrets_store/stores`;
  const store = (await storeApi<Array<{ id: string; name: string }>>("GET", `${base}?per_page=100`)).find((s) => s.name === SECRETS_STORE);
  if (!store) throw new Error(`no Secrets Store named ${SECRETS_STORE}`);
  const secrets = await storeApi<Array<{ id: string; name: string }>>("GET", `${base}/${store.id}/secrets?search=${encodeURIComponent(name)}&per_page=100`);
  const existing = secrets.find((s) => s.name === name);
  if (existing) await storeApi("PATCH", `${base}/${store.id}/secrets/${existing.id}`, { value });
  else await storeApi("POST", `${base}/${store.id}/secrets`, [{ name, value, scopes: ["workers"], comment: "bnq-agent-inbox, from Sigillo" }]);
};

/** How long the Worker's isolates take to read a replaced Secrets Store value (about 4 s in ADR 0008's probe), with a margin. */
export const STORE_PROPAGATION_MS = 60_000;
/** A new token can take a few seconds before every API accepts it; the check retries a failed lookup this often. */
const CHECK_ATTEMPTS = 6;
const CHECK_RETRY_MS = 5_000;

export const rotateDnsReadToken = async (request: RotationRequest, ports: RotationPorts): Promise<void> => {
  const { stage, accountId, zoneId, checkHost, today } = request;
  const { cloudflare, vault, issues, sleep, log } = ports;
  const names = dnsReadTokenNames(stage);
  const manager = caller(cloudflare, request.managerToken);
  const tokens = `/accounts/${accountId}/tokens`;
  const revoke = (id: string) => manager("DELETE", `${tokens}/${id}`);

  // Read before minting anything: without them there is nothing to revoke or to roll back to.
  const oldId = await vault.get(names.id);
  const oldValue = await vault.get(names.value);

  const groups = await manager<Array<{ id: string; name: string }>>("GET", `${tokens}/permission_groups`);
  const group = (name: string) => {
    const found = groups.find((g) => g.name === name);
    if (!found) throw new Error(`unknown permission group: ${name}`);
    return { id: found.id };
  };

  // Secrets Store writes use their own token, minted first so that a failure here leaves nothing behind.
  // It expires in an hour and is revoked once the copy (or its undoing) is done.
  const expiresOn = new Date(today.getTime() + HOUR_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
  const storeWriter = await manager<{ id: string; value: string }>("POST", tokens, {
    name: `bnq-agent-inbox ${stage} dns read rotation, secrets store (${isoDate(today)})`,
    expires_on: expiresOn,
    policies: [{ effect: "allow", resources: { [`com.cloudflare.api.account.${accountId}`]: "*" }, permission_groups: [group("Secrets Store Read"), group("Secrets Store Write")] }],
  });
  const copy = (value: string) => copyToSecretsStore(caller(cloudflare, storeWriter.value), accountId, names.value, value);

  let minted: { id: string; value: string };
  try {
    minted = await manager<{ id: string; value: string }>("POST", tokens, {
      name: `bnq-agent-inbox ${stage} dns read (${isoDate(today)})`,
      policies: [{ effect: "allow", resources: { [`com.cloudflare.api.account.zone.${zoneId}`]: "*" }, permission_groups: [group("DNS Read")] }],
    });
    log(`1/6 minted the new ${stage} DNS-read token ${minted.id}, never expires`);
    const fresh = minted;

    try {
      await vault.set(names.value, fresh.value);
      await copy(fresh.value);
      log(`2/6 saved it in Sigillo and copied it to Secrets Store as ${names.value}`);

      await checkLookup(cloudflare, zoneId, fresh.value, checkHost, sleep);
      log(`3/6 the host check found ${checkHost} with the new token`);
    } catch (error) {
      // The old token is still live: put it back everywhere, then drop the new one.
      // Both puts run even if one fails; the new token is revoked only once neither
      // Secrets Store (which the Worker reads) nor Sigillo still holds it.
      log(`failed before revoking anything: ${message(error)}; putting the old token back`);
      const undo: Array<[string, () => Promise<unknown>]> = [
        [`set ${names.value} in Sigillo back to the old value`, () => vault.set(names.value, oldValue)],
        ["copy the old value back to Secrets Store", () => copy(oldValue)],
      ];
      const left: string[] = [];
      for (const [what, run] of undo) await run().catch((undoError: unknown) => void left.push(`${what} (${message(undoError)})`));
      if (left.length) left.push(`then revoke the new token ${fresh.id}`);
      else await revoke(fresh.id).catch((undoError: unknown) => void left.push(`revoke the new token ${fresh.id} (${message(undoError)})`));
      if (left.length) throw new Error(`${message(error)}. Rolling back failed; still to do by hand: ${left.join("; ")}.`, { cause: error });
      log(`rolled back: the old token ${oldId} is in Sigillo and Secrets Store again, the new token ${fresh.id} is revoked`);
      throw error;
    }
  } finally {
    await revoke(storeWriter.id).catch((error: unknown) => log(`could not revoke the Secrets Store token ${storeWriter.id} (${message(error)}); it expires at ${expiresOn}`));
  }

  // From here the new token is in use; a failure leaves it in place and names what is left to do by hand.
  const due = reminderDueDate(today);
  const todo = [
    `revoke the old token ${oldId} (DELETE /accounts/<account>/tokens/${oldId} with the token manager)`,
    `set ${names.id} to ${minted.id} and ${names.createdOn} to ${isoDate(today)} in Sigillo`,
    `open the issue "${reminderTitle(stage, due)}"`,
  ];
  const step = async (index: number, run: () => Promise<string>) => {
    try {
      log(await run());
    } catch (error) {
      throw new Error(`${message(error)}. The new token ${minted.id} is in Sigillo and Secrets Store. Still to do: ${todo.slice(index).join("; ")}.`, { cause: error });
    }
  };

  await step(0, async () => {
    // Let every isolate of the Worker read the new value before the old one stops working.
    await sleep(STORE_PROPAGATION_MS);
    await revoke(oldId);
    return `4/6 revoked the old token ${oldId}`;
  });
  await step(1, async () => {
    await vault.set(names.id, minted.id);
    await vault.set(names.createdOn, isoDate(today));
    return `5/6 recorded ${names.id} and ${names.createdOn} in Sigillo`;
  });
  await step(2, async () => `6/6 opened the reminder ${await issues.open(reminderTitle(stage, due), reminderBody(stage, today))}`);
};

const reminderTitle = (stage: string, due: string) => `Rotate the ${stage} DNS-read token by ${due}`;

const reminderBody = (stage: string, rotated: Date) => `The \`${stage}\` DNS-read token (ADR 0008) was rotated on ${isoDate(rotated)} and never expires, so it is rotated yearly.

Rotate it with \`scripts/rotate-dns-read-token.mjs --stage ${stage}\`, following "DNS-read token lifecycle" in \`docs/agents/cloudflare-credentials.md\`. The rotation opens the next reminder; close this one then.
`;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Asks the host check's own code, with the new token, whether `host` is a host; it must be. */
const checkLookup = async (api: CloudflareApi, zoneId: string, token: string, host: string, sleep: (ms: number) => Promise<void>) => {
  const lookup = hostLookup({ DNS_RECORDS_API: api, DNS_READ_TOKEN: { get: async () => token }, MAIL_ZONE_ID: zoneId });
  for (let attempt = 1; ; attempt++) {
    try {
      if (await lookup.isHost(host)) return;
      throw new Error(`the check found no record at ${host}; pass a name the mail zone has a record at`);
    } catch (error) {
      if (!(error instanceof HostLookupFailed) || attempt >= CHECK_ATTEMPTS) throw error;
      await sleep(CHECK_RETRY_MS);
    }
  }
};
