/** Operator-only registration and disable. All live target checks finish before the first write. */
import { isOwnDomainContactName, isReservedName, isValidLocalPart, isValidMailDomain } from "../src/address.ts";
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
  /** Reserved contact names among the recipients, confirmed on purpose (ADR 0019). */
  readonly contactNamesConfirmed?: ReadonlyArray<string>;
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

/** Disable needs no zone access, so it still works when the zone is unreachable. */
export type DisableMailDomainPorts = Pick<CustomMailDomainPorts, "database" | "worker" | "registrations" | "query" | "now"> & {
  /** Method of the newest operator audit row for this domain, if any. */
  lastOperatorDecision(domain: string): Promise<string | undefined>;
};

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
  // A reserved contact name (`suporte`) needs naming twice, on purpose (ADR 0019).
  const contactNames: ReadonlyArray<unknown> = Array.isArray(row.contactNamesConfirmed) ? row.contactNamesConfirmed : [];
  const refused = (local: string) => isReservedName(local) && !(isOwnDomainContactName(local) && contactNames.includes(local));
  if (!Array.isArray(row.recipients) || row.recipients.length === 0 || row.recipients.length > 50 ||
    row.recipients.some((local) => typeof local !== "string" || !isValidLocalPart(local) || refused(local)) ||
    new Set(row.recipients).size !== row.recipients.length) throw new Error("recipients must be distinct, valid, non-reserved local parts");
  const recipients = row.recipients.map((local): string => {
    if (typeof local !== "string") throw new Error("invalid recipient");
    return local;
  });
  return { stage: row.stage, domain: row.domain, accountId, zoneId, databaseId, organizationId, operatorUserId, recipients, recipientInventoryConfirmed: true,
    // Kept, so parsing a parsed input again accepts it: the command does both.
    ...(contactNames.length > 0 ? { contactNamesConfirmed: recipients.filter((local) => contactNames.includes(local)) } : {}) };
};

/** The stage's control database and the Worker bound to it, exactly as configured. */
export const checkDeployedTarget = async (config: Pick<CustomMailDomainInput, "stage" | "databaseId">, ports: Pick<CustomMailDomainPorts, "database" | "worker">) => {
  const workerName = `bnq-agent-inbox-${config.stage}`;
  if ((await ports.database(config.databaseId)).name !== `${workerName}-control`) throw new Error("control database mismatch");
  const worker = await ports.worker(workerName);
  if (worker.controlDatabaseId !== config.databaseId || worker.primaryDomain !== primaryDomain[config.stage]) throw new Error("deployed Worker target mismatch");
  return worker;
};

/**
 * Does not change MX, routing, sender policies, grants or existing inboxes.
 * Applying it to a disabled registration re-enables it, with a new audit row.
 */
export const registerCustomMailDomain = async (input: unknown, ports: CustomMailDomainPorts, apply = false) => {
  const config = parseCustomMailDomainInput(input);
  const zone = await ports.zone(config.zoneId);
  if (zone.name !== config.domain || zone.accountId !== config.accountId || zone.status !== "active") throw new Error("zone name, account or active status mismatch");
  const worker = await checkDeployedTarget(config, ports);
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

/**
 * Stops intake on a registered domain: new mail to it is refused and new
 * inboxes on it are `unavailable`. Keeps the registration, recipient approvals,
 * inboxes, stored mail and address tombstones; changes no DNS or routing.
 * Disables first, then audits, so intake stops even if the audit write fails;
 * a rerun then writes only the missing audit row.
 */
export const disableCustomMailDomain = async (input: unknown, ports: DisableMailDomainPorts, apply = false) => {
  const config = parseCustomMailDomainInput(input);
  await checkDeployedTarget(config, ports);
  const registrations = await ports.registrations(config.domain, config.organizationId);
  const registration = registrations[0];
  if (registrations.length !== 1 || registration?.domain !== config.domain || registration.organization_id !== config.organizationId ||
    registration.zone_id !== config.zoneId) throw new Error("domain is not registered to this organization and zone");
  const wasEnabled = registration.enabled === 1;
  if (!wasEnabled && (await ports.lastOperatorDecision(config.domain)) === "disableMailDomain") {
    return { applied: false, alreadyDisabled: true, stage: config.stage };
  }
  if (!apply) return { applied: false, alreadyDisabled: false, stage: config.stage, wasEnabled };
  const now = ports.now();
  if (wasEnabled) {
    await ports.query("UPDATE mail_domains SET enabled = 0 WHERE domain = ? AND organization_id = ? AND zone_id = ?", [config.domain, config.organizationId, config.zoneId]);
  }
  await ports.query("INSERT INTO control_audit (at, organization_id, actor_user_id, caller, method, target_type, target_id, outcome, details) VALUES (?, ?, ?, 'operator', 'disableMailDomain', 'mail_domain', ?, 'approved', ?)",
    [now, config.organizationId, config.operatorUserId, config.domain, JSON.stringify({ wasEnabled })]);
  return { applied: true, alreadyDisabled: false, stage: config.stage };
};
