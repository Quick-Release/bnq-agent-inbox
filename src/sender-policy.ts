/**
 * The sender policy rule (ADR 0007, research note §2, spike 0004 question 4).
 * The rule uses only the top-level From fields and Cloudflare's results.
 */
import { addressParser } from "postal-mime";
import type { AuthResults, AuthResultsOutcome } from "./auth-results.ts";

/** Our own domain: organization sites on `*.bnq.pt` could produce a relaxed-aligned pass for it (RFC 9989 §11.8). */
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
  | { readonly action: "deliver"; readonly mailbox: string; readonly authorDomain: string; readonly verdict: AuthenticationVerdict }
  | { readonly action: "quarantine"; readonly reason: QuarantineReason; readonly mailbox: string | null; readonly verdict: AuthenticationVerdict | null };

export type AuthenticationVerdict = "dmarc_pass" | "aligned_no_dmarc";
export const policyModes = ["allowlist", "any_authenticated"] as const;
export type PolicyMode = typeof policyModes[number];

export interface PolicyInput {
  /** From `readCloudflareAuthResults` on the top-level header block. */
  readonly auth: AuthResultsOutcome;
  /** Every raw `From` field of the top-level header block (`headerFields(block, "from")`). */
  readonly fromFields: ReadonlyArray<string>;
  readonly mode: PolicyMode;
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
    const hostname = new URL(`http://${d}/`).hostname;
    if (hostname.length > 253 || /^(?:\d+\.){3}\d+$/.test(hostname)) return undefined;
    return hostname.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? hostname : undefined;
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

export const normaliseAllowlistEntry = (raw: string): string | undefined => {
  const entry = raw.trim();
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(entry)) return undefined;
  if (entry.startsWith("@") || !entry.includes("@")) return normaliseDomain(entry.replace(/^@/, ""));
  const mailbox = splitAddress(entry);
  if (!mailbox || !mailbox.local.split(".").every((atom) => /^[a-z0-9!#$%&'*+/=?^_`{|}~\u00a0-\u{10ffff}-]+$/u.test(atom))) {
    return undefined;
  }
  return `${mailbox.local}@${mailbox.domain}`;
};

export const matchesAllowlist = (mailbox: string, allowlist: ReadonlyArray<string>): boolean => {
  const domain = mailbox.slice(mailbox.lastIndexOf("@") + 1);
  return allowlist.some((raw) => {
    const entry = normaliseAllowlistEntry(raw);
    return entry === mailbox || entry === domain;
  });
};

const spfDomain = (mailfrom: string): string | undefined =>
  normaliseDomain(mailfrom.slice(mailfrom.lastIndexOf("@") + 1));

const hasExactAlignment = (auth: AuthResults, domain: string): boolean =>
  auth.dkim.some((result) => result.result === "pass" && result.domain !== undefined && normaliseDomain(result.domain) === domain) ||
  auth.spf.some((result) => result.result === "pass" && result.mailfrom !== undefined && spfDomain(result.mailfrom) === domain);

export const decideSenderPolicy = ({ auth, fromFields, mode, allowlist }: PolicyInput): PolicyDecision => {
  const author = fromFields.length === 1 ? singleMailbox(fromFields[0]!) : undefined;
  const mailbox = author ? `${author.local}@${author.domain}` : null;
  const quarantine = (reason: QuarantineReason, verdict: AuthenticationVerdict | null = null): PolicyDecision =>
    ({ action: "quarantine", reason, mailbox, verdict });

  if (!auth.ok) return quarantine("auth_unavailable");
  const dmarc = auth.results.dmarc;
  const headerFrom = dmarc?.headerFrom === undefined ? undefined : normaliseDomain(dmarc.headerFrom);
  const aligned = dmarc?.result === "none" && headerFrom !== undefined && author !== undefined &&
    hasExactAlignment(auth.results, author.domain);
  // A verdict says what the mail proved about its author domain, so without
  // `header.from` there is none, whatever the dmarc result.
  const verdict = headerFrom === undefined ? null : dmarc?.result === "pass" ? "dmarc_pass" : aligned ? "aligned_no_dmarc" : null;
  if (headerFrom === undefined || verdict === null) return quarantine("dmarc_not_pass", verdict);
  if (fromFields.length !== 1) return quarantine("from_field_count", verdict);
  if (!author || mailbox === null) return quarantine("from_mailbox_count", verdict);
  if (author.domain !== headerFrom) return quarantine("from_domain_mismatch", verdict);
  if (author.domain === OWN_DOMAIN || author.domain.endsWith(`.${OWN_DOMAIN}`)) return quarantine("own_domain", verdict);
  if (mode !== "any_authenticated" && !matchesAllowlist(mailbox, allowlist)) return quarantine("not_allowlisted", verdict);
  return { action: "deliver", mailbox, authorDomain: author.domain, verdict };
};
