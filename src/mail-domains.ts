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
