/** Operator-only registration. All live target checks finish before the first write. */
import { isReservedName, isValidLocalPart, isValidMailDomain } from "../src/address.ts";
import { SAFE_ID_PATTERN } from "../src/contract/provisioning.ts";

export interface CustomMailDomainInput {
  readonly stage: "skeleton" | "production";
  readonly accountId: string;
  readonly databaseId: string;
  readonly zoneId: string;
  readonly domain: string;
  readonly organizationId: string;
  readonly operatorUserId: string;
  readonly recipients: ReadonlyArray<string>;
  readonly recipientInventoryConfirmed: true;
}

export interface DomainRegistration {
  readonly domain: string;
  readonly organization_id: string;
  readonly zone_id: string;
  readonly enabled: number;
}

export interface CustomMailDomainPorts {
  zone(id: string): Promise<{ readonly name: string; readonly accountId: string; readonly status: string }>;
  database(id: string): Promise<{ readonly name: string }>;
  worker(name: string): Promise<{ readonly controlDatabaseId: string; readonly primaryDomain: string; readonly customMailDomainsVersion?: string }>;
  isHost(zoneId: string, host: string): Promise<boolean>;
  registrations(domain: string, organizationId: string): Promise<ReadonlyArray<DomainRegistration>>;
  approvedRecipients(domain: string): Promise<ReadonlyArray<string>>;
  /** Parameterized statements on the already-verified database. */
  query(sql: string, params: ReadonlyArray<string | number>): Promise<void>;
  now(): number;
}

const primaryDomain = { skeleton: "quickcloud.dev", production: "bnq.pt" } as const;
const ID = new RegExp(SAFE_ID_PATTERN);

/** Treats JSON input as untrusted; no inferred stage or production fallback. */
export const parseCustomMailDomainInput = (input: unknown): CustomMailDomainInput => {
  if (!input || typeof input !== "object") throw new Error("registration input is required");
  const row = input as Record<string, unknown>;
  if (row.stage !== "skeleton" && row.stage !== "production") throw new Error("explicit known stage is required");
  const identifier = (key: string, pattern: RegExp): string => {
    const value = row[key];
    if (typeof value !== "string" || !pattern.test(value)) throw new Error(`invalid ${key}`);
    return value;
  };
  const accountId = identifier("accountId", /^[a-f0-9]{32}$/);
  const zoneId = identifier("zoneId", /^[a-f0-9]{32}$/);
  const databaseId = identifier("databaseId", /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
  const organizationId = identifier("organizationId", ID);
  const operatorUserId = identifier("operatorUserId", ID);
  if (typeof row.domain !== "string" || !isValidMailDomain(row.domain) || Object.values(primaryDomain).some((domain) => domain === row.domain)) throw new Error("invalid custom domain");
  if (row.recipientInventoryConfirmed !== true) throw new Error("recipient inventory must be confirmed");
  if (!Array.isArray(row.recipients) || row.recipients.length === 0 || row.recipients.length > 50 ||
    row.recipients.some((local) => typeof local !== "string" || !isValidLocalPart(local) || isReservedName(local)) ||
    new Set(row.recipients).size !== row.recipients.length) throw new Error("recipients must be distinct, valid, non-reserved local parts");
  const recipients = row.recipients.map((local): string => {
    if (typeof local !== "string") throw new Error("invalid recipient");
    return local;
  });
  return { stage: row.stage, domain: row.domain, accountId, zoneId, databaseId, organizationId, operatorUserId, recipients, recipientInventoryConfirmed: true };
};

/** Does not change MX, routing, sender policies, grants or existing inboxes. */
export const registerCustomMailDomain = async (input: unknown, ports: CustomMailDomainPorts, apply = false) => {
  const config = parseCustomMailDomainInput(input);
  const workerName = `bnq-agent-inbox-${config.stage}`;
  const zone = await ports.zone(config.zoneId);
  if (zone.name !== config.domain || zone.accountId !== config.accountId || zone.status !== "active") throw new Error("zone name, account or active status mismatch");
  if ((await ports.database(config.databaseId)).name !== `${workerName}-control`) throw new Error("control database mismatch");
  const worker = await ports.worker(workerName);
  if (worker.controlDatabaseId !== config.databaseId || worker.primaryDomain !== primaryDomain[config.stage]) throw new Error("deployed Worker target mismatch");
  if (worker.customMailDomainsVersion !== "1") throw new Error("deploy custom-domain support before registration");
  const registrations = await ports.registrations(config.domain, config.organizationId);
  if (registrations.some((row) => row.domain !== config.domain || row.organization_id !== config.organizationId || row.zone_id !== config.zoneId)) throw new Error("domain or organization already registered differently");
  const approved = await ports.approvedRecipients(config.domain);
  if (approved.some((local) => !config.recipients.includes(local))) throw new Error("existing recipients missing from confirmed inventory");
  for (const local of config.recipients) {
    if (await ports.isHost(config.zoneId, `${local}.${config.domain}`)) throw new Error("recipient collides with a DNS host");
  }
  const complete = registrations[0]?.enabled === 1 && approved.length === config.recipients.length;
  if (registrations[0]?.enabled === 1 && !complete) throw new Error("disable domain before extending its recipient approvals");
  if (!apply || complete) return { applied: false, alreadyRegistered: complete, stage: config.stage, recipientCount: config.recipients.length };
  const now = ports.now();
  // Fail closed on partial failure: insert disabled, approve exact names,
  // record the operator decision, enable last. A retry finishes safely.
  await ports.query("INSERT INTO mail_domains (domain, organization_id, zone_id, verified_at) VALUES (?, ?, ?, ?) ON CONFLICT (domain) DO UPDATE SET organization_id = excluded.organization_id, zone_id = excluded.zone_id",
    [config.domain, config.organizationId, config.zoneId, now]);
  for (const local of config.recipients) {
    await ports.query("INSERT INTO mail_domain_recipients (domain, local_part, approved_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [config.domain, local, now]);
  }
  await ports.query("INSERT INTO control_audit (at, organization_id, actor_user_id, caller, method, target_type, target_id, outcome, details) VALUES (?, ?, ?, 'operator', 'registerMailDomain', 'mail_domain', ?, 'approved', ?)",
    [now, config.organizationId, config.operatorUserId, config.domain, JSON.stringify({ recipientCount: config.recipients.length })]);
  await ports.query("UPDATE mail_domains SET enabled = 1 WHERE domain = ? AND organization_id = ? AND zone_id = ?", [config.domain, config.organizationId, config.zoneId]);
  return { applied: true, alreadyRegistered: false, stage: config.stage, recipientCount: config.recipients.length };
};
