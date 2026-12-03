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

/** Scopes as stored: `read` first, space-separated. */
export type StoredScopes = "read" | "read act";

export interface GrantRow {
  readonly principal_id: string;
  readonly inbox_id: string;
  readonly scopes: StoredScopes;
  readonly created_at: number;
  readonly updated_at: number;
}

export const storedScopes = (scopes: ReadonlySet<GrantScopeV1>): StoredScopes => scopes.has("act") ? "read act" : "read";

export const scopeList = (stored: StoredScopes): ReadonlyArray<GrantScopeV1> => stored === "read act" ? ["read", "act"] : ["read"];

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
 * inbox is provisioned, active or paused, both of `organizationId`.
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

/**
 * One principal's or one inbox's grants, oldest first. Grants of deleted
 * principals and on deleted or half-created inboxes are left out, though the
 * deletes remove them anyway.
 */
export const listGrants = (by: { readonly principalId: string } | { readonly inboxId: string }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const filter = "principalId" in by ? sql`g.principal_id = ${by.principalId}` : sql`g.inbox_id = ${by.inboxId}`;
    return yield* sql<GrantRow>`SELECT ${sql.literal(GRANT_COLUMNS)} FROM grants g
      JOIN principals p ON p.id = g.principal_id
      JOIN inboxes i ON i.id = g.inbox_id
      WHERE ${filter} AND p.deleted_at IS NULL AND i.provisioned_at IS NOT NULL AND i.status != 'deleted'
      ORDER BY g.created_at, g.principal_id, g.inbox_id`;
  });

/** The `DELETE` for a principal's grants, for the batch that deletes the principal. */
export const removePrincipalGrants = (d1: D1Client.D1Client, principalId: string) =>
  d1`DELETE FROM grants WHERE principal_id = ${principalId}`;
