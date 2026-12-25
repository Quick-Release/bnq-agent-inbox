/**
 * Addresses (ADR 0001). Recipient normalisation for incoming mail, and the
 * rules for what an inbox's address may be.
 */

/**
 * Email Routing passes the local part's case and any `+tag` through unchanged
 * (spike 0001), so the Worker lower-cases the local part and strips the tag
 * itself.
 */
export const normaliseRecipient = (
  to: string,
  mailDomain: string,
): { readonly localPart: string } | undefined => {
  const at = to.lastIndexOf("@");
  if (at <= 0) return undefined;
  const domain = to.slice(at + 1).toLowerCase();
  if (domain !== mailDomain.toLowerCase()) return undefined;
  const local = to.slice(0, at).toLowerCase();
  const plus = local.indexOf("+");
  const localPart = plus === -1 ? local : local.slice(0, plus);
  return localPart.length > 0 ? { localPart } : undefined;
};

/** Envelope identity, including its domain; registry ownership decides whether it is ours. */
export const recipientIdentity = (to: string, primaryDomain: string): { readonly localPart: string; readonly domain: string } | undefined => {
  const at = to.lastIndexOf("@");
  if (at <= 0 || to.indexOf("@") !== at || /\s/.test(to)) return undefined;
  const domain = to.slice(at + 1).toLowerCase();
  if (!isValidMailDomain(domain)) return undefined;
  const local = normaliseRecipient(to, domain);
  return local ? { ...local, domain: domain === primaryDomain.toLowerCase() ? "" : domain } : undefined;
};

/** Canonical ASCII DNS names only; international domains must use their A-label form. */
export const isValidMailDomain = (domain: string): boolean => domain.length <= 253 && domain.includes(".") &&
  domain === domain.toLowerCase() && domain.split(".").every((label) =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));

/**
 * Local parts an inbox may have: 3 to 40 characters of `a-z 0-9 . -`,
 * starting and ending with a letter or digit, no double dot. Callers
 * lower-case first.
 */
export const isValidLocalPart = (localPart: string): boolean =>
  /^[a-z0-9][a-z0-9.-]{1,38}[a-z0-9]$/.test(localPart) && !localPart.includes("..");

/**
 * Names no inbox may have (ADR 0001; research note
 * `identity-and-provisioning-contract.md` §6). Reviewed by hand; compared on
 * their skeleton, so list each name once in its plain spelling.
 */
const RESERVED_NAMES: ReadonlyArray<string> = [
  // CA/B Forum Baseline Requirements §3.2.2.4.4 "Email to a Constructed
  // Address": a CA may prove control of a domain by mail to these local parts.
  // Checked against BR version 2.3.2 (github.com/cabforum/servercert, tag
  // `BRs/v2.3.2`, published 2026-12-02). The method may not be relied on from
  // 2028-03-15, but other issuers may still use these names, so they stay.
  "admin", "administrator", "webmaster", "hostmaster", "postmaster",
  // RFC 2142 §3-§5 roles (postmaster is also required by RFC 5321 §4.5.1).
  "info", "marketing", "sales", "support", "abuse", "noc", "security",
  "usenet", "news", "www", "uucp", "ftp",
  // System and mail plumbing.
  "root", "mailer-daemon", "nobody", "noreply", "no-reply", "bounce", "bounces",
  "dmarc", "dmarc-reports", "tls-rpt", "mta-sts", "autoconfig", "autodiscover",
  "ssl-admin", "api", "mail", "smtp", "imap", "status",
  // Banquinha brand and roles, Portuguese and English.
  "banquinha", "bnq", "getquick", "quick-release", "staff", "equipa", "suporte",
  "ajuda", "contacto", "geral", "faturacao", "billing", "pagamentos",
  "financeiro", "contabilidade", "privacidade", "privacy", "dpo", "rgpd", "gdpr",
  "legal", "juridico", "seguranca",
  // Banquinha's own hosts on bnq.pt, from its repository at 8bc6480 (`my` is
  // too short to be a local part). The DNS check catches them too; listing
  // them keeps them reserved if a record is ever removed.
  "docs", "provider", "logs", "monitoring-issue-promoter", "unsafe",
  // This service's own planned hosts: the agent HTTP API and MCP endpoint
  // (`agent-inbox.bnq.pt`, spec #36). Reserved before the hostname is bound.
  "agent-inbox",
];

/**
 * Skeleton for comparing with reserved names (ADR 0001): `.` and `-` removed,
 * then ASCII look-alikes folded: `0`→`o`, `1` and `i`→`l`, `rn`→`m`, `vv`→`w`.
 * `i` joins `1` and `l` so that `adm1n` meets `admin`.
 */
export const addressSkeleton = (localPart: string): string =>
  localPart
    .replace(/[.-]/g, "")
    .replace(/0/g, "o")
    .replace(/[1i]/g, "l")
    .replace(/rn/g, "m")
    .replace(/vv/g, "w");

const RESERVED_SKELETONS: ReadonlySet<string> = new Set(RESERVED_NAMES.map(addressSkeleton));

/** True when the name's skeleton is a reserved name's skeleton. Comparison is with reserved names only. */
export const isReservedName = (localPart: string): boolean => RESERVED_SKELETONS.has(addressSkeleton(localPart));

/**
 * Reserved contact names an operator may still approve on an organization's
 * own domain (ADR 0019), where they impersonate nobody. Never the names a CA
 * or the mail system uses, and never on the shared domain.
 */
const CONTACT_NAMES: ReadonlySet<string> = new Set(["ajuda", "contacto", "geral", "privacidade", "suporte"]);

export const isOwnDomainContactName = (localPart: string): boolean => CONTACT_NAMES.has(localPart);
