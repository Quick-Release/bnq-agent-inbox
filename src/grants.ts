/**
 * Grants in the control plane (ADR 0006): one principal's scopes on one
 * inbox. A write runs in one D1 batch with its audit row, and re-checks
 * inside the write that the principal and the inbox are live and of the same
 * organization, so a concurrent delete cannot leave a grant behind.
 */
import * as D1Client from "@effect/sql-d1/D1Client";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { GrantScopeV1 } from "./contract/provisioning.ts";
import { auditInsert, type AuditRow } from "./control.ts";

/**
 * Scopes as stored, a closed value (control migration 0016): space-separated
 * in `GRANT_SCOPES` order. `act` needs `read`, `delete` needs both (ADR 0018).
 */
export type StoredScopes = "read" | "read act" | "read act delete";

export interface GrantRow {
  readonly principal_id: string;
  readonly inbox_id: string;
  readonly scopes: StoredScopes;
  readonly created_at: number;
  readonly updated_at: number;
}

/** The stored value of a valid scope set: one that has `read`, and `read` and `act` when it has `delete`. */
export const storedScopes = (scopes: ReadonlySet<GrantScopeV1>): StoredScopes =>
  scopes.has("delete") ? "read act delete" : scopes.has("act") ? "read act" : "read";

export const scopeList = (stored: StoredScopes): ReadonlyArray<GrantScopeV1> =>
  stored === "read act delete" ? ["read", "act", "delete"] : stored === "read act" ? ["read", "act"] : ["read"];

const GRANT_COLUMNS = "g.principal_id, g.inbox_id, g.scopes, g.created_at, g.updated_at";

export const grantOf = (principalId: string, inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<GrantRow>`SELECT ${sql.literal(GRANT_COLUMNS)} FROM grants g
      WHERE g.principal_id = ${principalId} AND g.inbox_id = ${inboxId}`;
    return rows[0];
  });

/**
 * Creates or replaces the grant while the principal is not deleted and the
 * inbox is provisioned, active or paused and not attended, both of `organizationId`.
 * `undefined` when refused; then no audit row is written.
 */
export const setGrant = (
  grant: { readonly organizationId: string; readonly principalId: string; readonly inboxId: string; readonly scopes: StoredScopes; readonly now: number },
  audit: AuditRow,
) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const [written] = yield* d1.batch([
      d1<GrantRow>`INSERT INTO grants (principal_id, inbox_id, scopes, created_at, updated_at)
        SELECT ${grant.principalId}, ${grant.inboxId}, ${grant.scopes}, ${grant.now}, ${grant.now}
        WHERE EXISTS (SELECT 1 FROM principals WHERE id = ${grant.principalId}
            AND organization_id = ${grant.organizationId} AND deleted_at IS NULL)
          AND EXISTS (SELECT 1 FROM inboxes WHERE id = ${grant.inboxId} AND organization_id = ${grant.organizationId}
            AND provisioned_at IS NOT NULL AND status IN ('active', 'paused'))
          AND NOT EXISTS (SELECT 1 FROM attended_inboxes WHERE inbox_id = ${grant.inboxId})
        ON CONFLICT (principal_id, inbox_id) DO UPDATE SET scopes = excluded.scopes, updated_at = excluded.updated_at
        RETURNING principal_id, inbox_id, scopes, created_at, updated_at`,
      auditInsert(d1, audit, true),
    ]);
    return written[0] as GrantRow | undefined;
  });

/** False when there was no grant to remove; then no audit row is written here. */
export const removeGrant = (principalId: string, inboxId: string, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const [removed] = yield* d1.batch([
      d1<{ inbox_id: string }>`DELETE FROM grants WHERE principal_id = ${principalId} AND inbox_id = ${inboxId} RETURNING inbox_id`,
      auditInsert(d1, audit, true),
    ]);
    return removed.length === 1;
  });

/** Where a page of grants starts: after this grant in (created_at, principal_id, inbox_id) order. */
export interface GrantPosition {
  readonly createdAt: number;
  readonly principalId: string;
  readonly inboxId: string;
}

/**
 * One page of one principal's or one inbox's grants, oldest first; `limit + 1`
 * rows tell whether more follow. Grants of deleted principals and on deleted
 * or half-created inboxes are left out, though the deletes remove them anyway.
 *
 * The order is (created_at, principal_id, inbox_id): the pair is the primary
 * key, so the order is total, and `setGrant` keeps `created_at` when it
 * replaces scopes, so a grant does not move between pages.
 */
export const listGrants = (
  by: { readonly principalId: string } | { readonly inboxId: string },
  page: { readonly limit: number; readonly after?: GrantPosition },
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const filter = "principalId" in by ? sql`g.principal_id = ${by.principalId}` : sql`g.inbox_id = ${by.inboxId}`;
    const after = page.after;
    const createdAt = after?.createdAt ?? 0;
    const principalId = after?.principalId ?? "";
    return yield* sql<GrantRow>`SELECT ${sql.literal(GRANT_COLUMNS)} FROM grants g
      JOIN principals p ON p.id = g.principal_id
      JOIN inboxes i ON i.id = g.inbox_id
      WHERE ${filter} AND p.deleted_at IS NULL AND i.provisioned_at IS NOT NULL AND i.status != 'deleted'
        AND (${after === undefined ? 1 : 0} = 1 OR g.created_at > ${createdAt}
          OR (g.created_at = ${createdAt} AND (g.principal_id > ${principalId}
            OR (g.principal_id = ${principalId} AND g.inbox_id > ${after?.inboxId ?? ""}))))
      ORDER BY g.created_at, g.principal_id, g.inbox_id LIMIT ${page.limit + 1}`;
  });

/** How many grants a delete of this principal or inbox removes, for its audit row. */
export const grantCount = (by: { readonly principalId: string } | { readonly inboxId: string }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const filter = "principalId" in by ? sql`principal_id = ${by.principalId}` : sql`inbox_id = ${by.inboxId}`;
    const rows = yield* sql<{ n: number }>`SELECT count(*) AS n FROM grants WHERE ${filter}`;
    return rows[0]?.n ?? 0;
  });

/** The `DELETE` for a principal's grants, for the batch that deletes the principal. */
export const removePrincipalGrants = (d1: D1Client.D1Client, principalId: string) =>
  d1`DELETE FROM grants WHERE principal_id = ${principalId}`;
