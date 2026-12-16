/** Operator-verified custom domains. No browser or provisioning RPC writes these rows. */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

export interface MailDomainRow {
  readonly domain: string;
  readonly enabled: 0 | 1;
}

/** Includes disabled registrations: never silently falls back to the shared domain. */
export const organizationMailDomain = (organizationId: string) => Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<MailDomainRow>`SELECT domain, enabled FROM mail_domains WHERE organization_id = ${organizationId}`;
  return rows[0];
});

/** Approval follows an operator's DNS collision check; it grants no access to other names. */
export const customRecipientApproved = (organizationId: string, domain: string, localPart: string) => Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ n: number }>`SELECT count(*) AS n FROM mail_domains d
    JOIN mail_domain_recipients r ON r.domain = d.domain
    WHERE d.domain = ${domain} AND d.organization_id = ${organizationId} AND d.enabled = 1 AND r.local_part = ${localPart}`;
  return rows[0]?.n === 1;
});

export interface MailDomainRecipientRow {
  readonly domain: string;
  readonly enabled: 0 | 1;
  readonly verified_at: number;
  /** `null` on the one row of a registration with no recipients. */
  readonly local_part: string | null;
  readonly approved_at: number | null;
  /** `null` while the recipient was never used. */
  readonly address_inbox_id: string | null;
  readonly tombstoned_at: number | null;
  /** `null` while the inbox is still being created. */
  readonly provisioned_at: number | null;
}

/**
 * The organization's registrations with each approved recipient and the
 * address that uses it, if any; ordered by domain, then local part. A
 * registration without recipients (the operator tool never writes one) still
 * gets a row. The zone id is never read: it is an operator detail.
 */
export const organizationMailDomainRecipients = (organizationId: string) => Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<MailDomainRecipientRow>`SELECT d.domain, d.enabled, d.verified_at, r.local_part, r.approved_at,
      a.inbox_id AS address_inbox_id, a.tombstoned_at, i.provisioned_at
    FROM mail_domains d
    LEFT JOIN mail_domain_recipients r ON r.domain = d.domain
    LEFT JOIN addresses a ON a.domain = r.domain AND a.local_part = r.local_part
    LEFT JOIN inboxes i ON i.id = a.inbox_id
    WHERE d.organization_id = ${organizationId}
    ORDER BY d.domain, r.local_part`;
});
