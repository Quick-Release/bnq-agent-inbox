/**
 * Operator-only: makes an inbox attended (ADR 0019), or changes who is told
 * that mail waits. Checks the live target and the inbox before the first
 * write. The people's addresses never appear in the output or the audit row.
 */
import { SAFE_ID_PATTERN } from "../src/contract/provisioning.ts";
import { normaliseAllowlistEntry } from "../src/sender-policy.ts";
import { assistedAddressesOf, attendedAddressesOf } from "../stages.ts";
import { checkDeployedTarget, type CustomMailDomainPorts } from "./custom-mail-domain.ts";

export interface AttendedInboxInput {
  readonly stage: "skeleton" | "production";
  readonly databaseId: string;
  readonly inboxId: string;
  readonly organizationId: string;
  readonly operatorUserId: string;
  /** Who gets the contentless alerts: 1 to 5 addresses. */
  readonly alertAddresses: ReadonlyArray<string>;
  readonly senderName: string;
  /** Needed to switch the assistant on: the published privacy notice already tells the people who write that an AI reads their mail. */
  readonly noticePublished?: true;
}

export interface AttendedInboxPorts extends Pick<CustomMailDomainPorts, "database" | "worker" | "now"> {
  /** The inbox with its own-domain address, if it has one, how many agent grants it has, and its current alert addresses. */
  inbox(id: string): Promise<{
    readonly organization_id: string; readonly status: string; readonly provisioned_at: number | null;
    readonly local_part: string; readonly domain: string; readonly grants: number; readonly sender_name: string | null; readonly assisted_since: number | null; readonly alert_addresses: ReadonlyArray<string>;
  } | undefined>;
  query(sql: string, params: ReadonlyArray<string | number>): Promise<void>;
}

const ID = new RegExp(SAFE_ID_PATTERN);

export const parseAttendedInboxInput = (input: unknown): AttendedInboxInput => {
  const row = (input ?? {}) as Record<string, unknown>;
  if (row.stage !== "skeleton" && row.stage !== "production") throw new Error("explicit known stage is required");
  const id = (key: string): string => {
    const value = row[key];
    if (typeof value !== "string" || !ID.test(value)) throw new Error(`invalid ${key}`);
    return value;
  };
  const given: ReadonlyArray<unknown> = Array.isArray(row.alertAddresses) ? row.alertAddresses : [];
  const alertAddresses = given.map((address) => {
    const known = typeof address === "string" && /^[^@]+@[^@]+$/.test(address) ? normaliseAllowlistEntry(address) : undefined;
    if (known === undefined) throw new Error("invalid alertAddresses");
    return known;
  }).sort();
  if (alertAddresses.length < 1 || alertAddresses.length > 5 || new Set(alertAddresses).size !== alertAddresses.length) {
    throw new Error("alertAddresses must be 1 to 5 distinct addresses");
  }
  if (typeof row.senderName !== "string" || !/^[\p{L}\p{N}][\p{L}\p{N} .&-]{0,59}$/u.test(row.senderName)) throw new Error("invalid senderName");
  return {
    stage: row.stage, databaseId: id("databaseId"), inboxId: id("inboxId"), organizationId: id("organizationId"),
    operatorUserId: id("operatorUserId"), alertAddresses, senderName: row.senderName,
    ...(row.noticePublished === true ? { noticePublished: true } : {}),
  };
};

export const attendInbox = async (input: unknown, ports: AttendedInboxPorts, apply = false) => {
  const config = parseAttendedInboxInput(input);
  await checkDeployedTarget(config, ports);
  const inbox = await ports.inbox(config.inboxId);
  if (!inbox || inbox.organization_id !== config.organizationId) throw new Error("inbox not found in this organization");
  if (inbox.status === "deleted" || inbox.provisioned_at === null) throw new Error("inbox is not in use");
  if (inbox.domain === "") throw new Error("only an inbox on the organization's own domain can be attended");
  if (!attendedAddressesOf(config.stage).includes(`${inbox.local_part}@${inbox.domain}`)) throw new Error("add the address to the stage's attendedAddresses and deploy first");
  // Mail to the inbox's own domain comes back into the service.
  if (config.alertAddresses.some((address) => address.endsWith(`@${inbox.domain}`))) throw new Error("alerts must go to another domain");
  if (inbox.grants > 0) throw new Error("remove the inbox's agent grants first");
  const unchanged = inbox.sender_name === config.senderName && inbox.alert_addresses.join() === config.alertAddresses.join();
  const summary = { stage: config.stage, alertAddresses: config.alertAddresses.length };
  if (!apply || unchanged) return { applied: false, alreadyAttended: unchanged, ...summary };
  const now = ports.now();
  // The audit first: if a later write fails, a rerun repeats them all.
  await ports.query("INSERT INTO control_audit (at, organization_id, actor_user_id, caller, method, target_type, target_id, outcome, details) VALUES (?, ?, ?, 'operator', 'attendInbox', 'inbox', ?, 'approved', ?)",
    [now, config.organizationId, config.operatorUserId, config.inboxId, JSON.stringify({ alertAddresses: config.alertAddresses.length })]);
  await ports.query("INSERT INTO attended_inboxes (inbox_id, sender_name, attended_since) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM grants WHERE inbox_id = ?) ON CONFLICT (inbox_id) DO UPDATE SET sender_name = excluded.sender_name",
    [config.inboxId, config.senderName, now, config.inboxId]);
  // A grant that won the race leaves no attended row, so the recipients' foreign key stops the run here.
  await ports.query("DELETE FROM attended_alert_recipients WHERE inbox_id = ? AND address NOT IN (SELECT value FROM json_each(?))",
    [config.inboxId, JSON.stringify(config.alertAddresses)]);
  await ports.query("INSERT INTO attended_alert_recipients (inbox_id, address) SELECT ?, value FROM json_each(?) WHERE true ON CONFLICT DO NOTHING",
    [config.inboxId, JSON.stringify(config.alertAddresses)]);
  return { applied: true, alreadyAttended: false, ...summary };
};

/**
 * Gives an attended inbox back: its organization can then pause or delete it,
 * and nobody reads it in Banquinha any more. Waiting mail stays stored, so
 * answer or close it first; attending the inbox again shows it.
 */
export const releaseInbox = async (input: unknown, ports: AttendedInboxPorts, apply = false) => {
  const config = parseAttendedInboxInput(input);
  await checkDeployedTarget(config, ports);
  const inbox = await ports.inbox(config.inboxId);
  if (!inbox || inbox.organization_id !== config.organizationId) throw new Error("inbox not found in this organization");
  const attended = inbox.sender_name !== null;
  if (!apply || !attended) return { applied: false, attended, stage: config.stage };
  await ports.query("INSERT INTO control_audit (at, organization_id, actor_user_id, caller, method, target_type, target_id, outcome, details) VALUES (?, ?, ?, 'operator', 'releaseInbox', 'inbox', ?, 'approved', NULL)",
    [ports.now(), config.organizationId, config.operatorUserId, config.inboxId]);
  await ports.query("DELETE FROM assisted_inboxes WHERE inbox_id = ?", [config.inboxId]);
  await ports.query("DELETE FROM attended_alert_recipients WHERE inbox_id = ?", [config.inboxId]);
  await ports.query("DELETE FROM attended_inboxes WHERE inbox_id = ?", [config.inboxId]);
  return { applied: true, attended: false, stage: config.stage };
};

/**
 * Switches an attended inbox's assistant on or off (ADR 0020). On: only mail
 * that arrives from now on is read. Off takes effect before the next message.
 */
export const assistInbox = async (input: unknown, on: boolean, ports: AttendedInboxPorts, apply = false) => {
  const config = parseAttendedInboxInput(input);
  await checkDeployedTarget(config, ports);
  const inbox = await ports.inbox(config.inboxId);
  if (!inbox || inbox.organization_id !== config.organizationId) throw new Error("inbox not found in this organization");
  if (inbox.sender_name === null) throw new Error("inbox is not attended");
  const isOn = inbox.assisted_since !== null;
  if (on && !assistedAddressesOf(config.stage).includes(`${inbox.local_part}@${inbox.domain}`)) throw new Error("this address may not have an assistant");
  if (on && config.noticePublished !== true) throw new Error("publish the privacy notice first, then set noticePublished: true");
  if (!apply || isOn === on) return { applied: false, assistant: isOn ? "on" : "off", stage: config.stage };
  const now = ports.now();
  await ports.query("INSERT INTO control_audit (at, organization_id, actor_user_id, caller, method, target_type, target_id, outcome, details) VALUES (?, ?, ?, 'operator', ?, 'inbox', ?, 'approved', NULL)",
    [now, config.organizationId, config.operatorUserId, on ? "assistInbox" : "unassistInbox", config.inboxId]);
  if (on) await ports.query("INSERT INTO assisted_inboxes (inbox_id, since) VALUES (?, ?)", [config.inboxId, now]);
  else await ports.query("DELETE FROM assisted_inboxes WHERE inbox_id = ?", [config.inboxId]);
  return { applied: true, assistant: on ? "on" : "off", stage: config.stage };
};
