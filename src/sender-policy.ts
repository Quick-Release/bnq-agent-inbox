/**
 * The sender policy rule (ADR 0007, research note §2, spike 0004 question 4).
 * Pure: no I/O. Not wired into ingestion yet.
 *
 * Deliver only if Cloudflare's result is available, `dmarc=pass`, there is
 * exactly one `From` field holding exactly one mailbox, that mailbox's domain
 * equals `header.from`, the domain is not `bnq.pt` or a subdomain of it, and
 * the mailbox matches the inbox allowlist. Anything else is quarantined, with
 * the first failing check as the reason.
 */
import { addressParser } from "postal-mime";
import type { AuthResultsOutcome } from "./auth-results.ts";

/** Our own domain: client sites on `*.bnq.pt` could produce a relaxed-aligned pass for it (RFC 9989 §11.8). */
const OWN_DOMAIN = "bnq.pt";

export type QuarantineReason =
  | "auth_unavailable"
  | "dmarc_not_pass"
  | "from_field_count"
  | "from_mailbox_count"
  | "from_domain_mismatch"
  | "own_domain"
  | "not_allowlisted";

export type PolicyDecision =
  | { readonly action: "deliver"; readonly mailbox: string; readonly authorDomain: string }
  | { readonly action: "quarantine"; readonly reason: QuarantineReason };

export interface PolicyInput {
  /** From `readCloudflareAuthResults` on the top-level header block. */
  readonly auth: AuthResultsOutcome;
  /** Every raw `From` field of the top-level header block (`headerFields(block, "from")`). */
  readonly fromFields: ReadonlyArray<string>;
  /**
   * Full addresses (`alice@corp.example`) or domains (`corp.example`,
   * `@corp.example`). A domain entry matches that exact domain, not its
   * subdomains. An address entry proves only its domain (research note §2).
   */
  readonly allowlist: ReadonlyArray<string>;
}

/** Lower-cased A-label form, or undefined if it is not a valid host name. */
const normaliseDomain = (domain: string): string | undefined => {
  const d = domain.trim().replace(/\.$/, "");
  if (d === "" || /[\s/?#@:\\[\]%]/.test(d)) return undefined;
  try {
    return new URL(`http://${d}/`).hostname;
  } catch {
    return undefined;
  }
};

interface Mailbox {
  readonly local: string;
  readonly domain: string;
}

const splitAddress = (address: string): Mailbox | undefined => {
  const at = address.lastIndexOf("@");
  if (at <= 0 || address.indexOf("@") !== at) return undefined;
  const domain = normaliseDomain(address.slice(at + 1));
  return domain ? { local: address.slice(0, at).toLowerCase(), domain } : undefined;
};

/** The single mailbox of a `From` field, or undefined for zero, several, a group, or a name with no address. */
const singleMailbox = (field: string): Mailbox | undefined => {
  const entries = addressParser(field.replace(/\r?\n(?=[ \t])/g, ""));
  if (entries.length !== 1) return undefined;
  const entry = entries[0]!;
  if ("group" in entry && entry.group !== undefined) return undefined;
  return "address" in entry && entry.address ? splitAddress(entry.address) : undefined;
};

const allowlisted = (mailbox: Mailbox, allowlist: ReadonlyArray<string>): boolean =>
  allowlist.some((raw) => {
    const entry = raw.trim();
    if (entry.startsWith("@") || !entry.includes("@")) return normaliseDomain(entry.replace(/^@/, "")) === mailbox.domain;
    const allowed = splitAddress(entry);
    return allowed !== undefined && allowed.domain === mailbox.domain && allowed.local === mailbox.local;
  });

const quarantine = (reason: QuarantineReason): PolicyDecision => ({ action: "quarantine", reason });

export const decideSenderPolicy = ({ auth, fromFields, allowlist }: PolicyInput): PolicyDecision => {
  if (!auth.ok) return quarantine("auth_unavailable");
  const dmarc = auth.results.dmarc;
  const headerFrom = dmarc?.headerFrom === undefined ? undefined : normaliseDomain(dmarc.headerFrom);
  if (dmarc?.result !== "pass" || headerFrom === undefined) return quarantine("dmarc_not_pass");
  if (fromFields.length !== 1) return quarantine("from_field_count");
  const mailbox = singleMailbox(fromFields[0]!);
  if (!mailbox) return quarantine("from_mailbox_count");
  if (mailbox.domain !== headerFrom) return quarantine("from_domain_mismatch");
  if (mailbox.domain === OWN_DOMAIN || mailbox.domain.endsWith(`.${OWN_DOMAIN}`)) return quarantine("own_domain");
  if (!allowlisted(mailbox, allowlist)) return quarantine("not_allowlisted");
  return { action: "deliver", mailbox: `${mailbox.local}@${mailbox.domain}`, authorDomain: mailbox.domain };
};
