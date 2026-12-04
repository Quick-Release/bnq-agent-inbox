/**
 * Agent principals and credentials in the control plane (ADR 0006). Each write
 * runs in one D1 batch with its audit row, and the limits are checked inside
 * the write itself, so concurrent calls cannot pass them. Reads here never
 * select `token_hash`: it leaves D1 only for `authenticate()`.
 */
import * as D1Client from "@effect/sql-d1/D1Client";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { auditInsert, type AuditRow } from "./control.ts";
import { removePrincipalGrants } from "./grants.ts";

export interface PrincipalRow {
  readonly id: string;
  readonly organization_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly created_at: number;
  readonly deleted_at: number | null;
}

export interface CredentialRow {
  readonly key_id: string;
  readonly principal_id: string;
  readonly label: string | null;
  readonly created_at: number;
  readonly expires_at: number;
  readonly revoked_at: number | null;
  readonly last_used_at: number | null;
}

/** A credential with its principal's organization, for ownership checks. */
export interface OwnedCredentialRow extends CredentialRow {
  readonly organization_id: string;
}

export const isLive = (row: CredentialRow, now: number) => row.revoked_at === null && row.expires_at > now;

const PRINCIPAL_COLUMNS = "id, organization_id, name, description, created_at, deleted_at";
const CREDENTIAL_COLUMNS = "c.key_id, c.principal_id, c.label, c.created_at, c.expires_at, c.revoked_at, c.last_used_at";

/**
 * Creates a principal unless the organization is at a limit, idempotent per
 * (organization, request id). Both limits are checked in the insert itself,
 * so concurrent creates cannot pass them. `created` is false for a retry,
 * which returns the first call's principal; when nothing was stored and no
 * earlier call made one, `principal` is undefined and `limit` says which
 * limit was reached.
 */
export const createPrincipal = (
  input: {
    readonly id: string;
    readonly organizationId: string;
    readonly name: string;
    readonly description: string | null;
    readonly requestId: string;
    readonly now: number;
    /** Principals not deleted, and creates in the last `dayMs`, per organization. */
    readonly limits: { readonly principals: number; readonly createsPerDay: number; readonly dayMs: number };
  },
  audit: AuditRow,
) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const { organizationId: org, limits } = input;
    const since = input.now - limits.dayMs;
    const [inserted, , existing, counts] = yield* d1.batch([
      d1<{ id: string }>`
        INSERT INTO principals (id, organization_id, name, description, created_at, created_request_id)
        SELECT ${input.id}, ${org}, ${input.name}, ${input.description}, ${input.now}, ${input.requestId}
        WHERE (SELECT count(*) FROM principals WHERE organization_id = ${org} AND deleted_at IS NULL) < ${limits.principals}
          AND (SELECT count(*) FROM principals WHERE organization_id = ${org} AND created_at > ${since}) < ${limits.createsPerDay}
        ON CONFLICT (organization_id, created_request_id) DO NOTHING
        RETURNING id`,
      auditInsert(d1, audit, true),
      d1<PrincipalRow>`SELECT ${d1.literal(PRINCIPAL_COLUMNS)} FROM principals
        WHERE organization_id = ${org} AND created_request_id = ${input.requestId}`,
      d1<{ live: number }>`SELECT count(*) AS live FROM principals WHERE organization_id = ${org} AND deleted_at IS NULL`,
    ]);
    const principal = existing[0] as PrincipalRow | undefined;
    const limit = principal !== undefined ? undefined
      : (counts[0]?.live ?? 0) >= limits.principals ? "principals" as const : "createsPerDay" as const;
    return { created: inserted.length === 1, principal, limit };
  });

/** One page of an organization's principals, oldest first; `limit + 1` rows tell whether more follow. */
export const listPrincipals = (
  organizationId: string,
  page: { readonly limit: number; readonly after?: { readonly createdAt: number; readonly principalId: string }; readonly includeDeleted: boolean },
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const after = page.after;
    return yield* sql<PrincipalRow>`SELECT ${sql.literal(PRINCIPAL_COLUMNS)} FROM principals
      WHERE organization_id = ${organizationId} ${sql.literal(page.includeDeleted ? "" : "AND deleted_at IS NULL")}
        AND (${after === undefined ? 1 : 0} = 1 OR created_at > ${after?.createdAt ?? 0}
          OR (created_at = ${after?.createdAt ?? 0} AND id > ${after?.principalId ?? ""}))
      ORDER BY created_at, id LIMIT ${page.limit + 1}`;
  });

export const principalById = (principalId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<PrincipalRow>`SELECT ${sql.literal(PRINCIPAL_COLUMNS)} FROM principals WHERE id = ${principalId}`;
    return rows[0];
  });

/**
 * Marks the principal deleted, revokes its credentials and removes its grants
 * in one batch, with the audit row. False when it was already deleted; then
 * no audit row is written here.
 */
export const deletePrincipal = (principalId: string, now: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const [deleted] = yield* d1.batch([
      d1<{ id: string }>`UPDATE principals SET deleted_at = ${now} WHERE id = ${principalId} AND deleted_at IS NULL RETURNING id`,
      auditInsert(d1, audit, true),
      d1`UPDATE credentials SET revoked_at = ${now} WHERE principal_id = ${principalId} AND revoked_at IS NULL`,
      removePrincipalGrants(d1, principalId),
    ]);
    return deleted.length === 1;
  });

/** The principal's credentials not yet revoked, for the audit of its deletion. */
export const unrevokedCredentialCount = (principalId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ n: number }>`SELECT count(*) AS n FROM credentials WHERE principal_id = ${principalId} AND revoked_at IS NULL`;
    return rows[0]?.n ?? 0;
  });

/** One page of a principal's credentials, oldest first; `limit + 1` rows tell whether more follow. */
export const credentialsOf = (
  principalId: string,
  page: { readonly limit: number; readonly after?: { readonly createdAt: number; readonly keyId: string } },
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const after = page.after;
    return yield* sql<CredentialRow>`SELECT ${sql.literal(CREDENTIAL_COLUMNS)} FROM credentials c
      WHERE c.principal_id = ${principalId}
        AND (${after === undefined ? 1 : 0} = 1 OR c.created_at > ${after?.createdAt ?? 0}
          OR (c.created_at = ${after?.createdAt ?? 0} AND c.key_id > ${after?.keyId ?? ""}))
      ORDER BY c.created_at, c.key_id LIMIT ${page.limit + 1}`;
  });

export const credentialByKeyId = (keyId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<OwnedCredentialRow>`SELECT ${sql.literal(CREDENTIAL_COLUMNS)}, p.organization_id
      FROM credentials c JOIN principals p ON p.id = c.principal_id WHERE c.key_id = ${keyId}`;
    return rows[0];
  });

export interface NewCredential {
  readonly keyId: string;
  readonly principalId: string;
  readonly hash: ArrayBuffer;
  readonly label: string | null;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** Counts the principal's live credentials, leaving one key id out. */
const liveCount = (d1: D1Client.D1Client, principalId: string, now: number, except: string) => d1`
  (SELECT count(*) FROM credentials WHERE principal_id = ${principalId} AND key_id != ${except}
    AND revoked_at IS NULL AND expires_at > ${now})`;

const insertCredential = (d1: D1Client.D1Client, credential: NewCredential) => d1`
  INSERT INTO credentials (key_id, principal_id, token_hash, label, created_at, expires_at)
  SELECT ${credential.keyId}, ${credential.principalId}, ${new Uint8Array(credential.hash)}, ${credential.label},
    ${credential.createdAt}, ${credential.expiresAt}`;

/**
 * Stores a new credential unless its principal is deleted or already has
 * `cap` live credentials. False when refused; then no audit row is written.
 */
export const issueCredential = (credential: NewCredential, cap: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const now = credential.createdAt;
    const [inserted] = yield* d1.batch([
      d1<{ key_id: string }>`${insertCredential(d1, credential)}
        WHERE EXISTS (SELECT 1 FROM principals WHERE id = ${credential.principalId} AND deleted_at IS NULL)
          AND ${liveCount(d1, credential.principalId, now, credential.keyId)} < ${cap}
        RETURNING key_id`,
      auditInsert(d1, audit, true),
    ]);
    return inserted.length === 1;
  });

/**
 * Stores the replacement and shortens the old credential's expiry to
 * `min(its expiry, overlapEnd)`, only while the old one is live and the
 * principal stays within `cap` live credentials once the rotation is done.
 * False when refused; then nothing changes and no audit row is written.
 */
export const rotateCredential = (oldKeyId: string, overlapEnd: number, replacement: NewCredential, cap: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const now = replacement.createdAt;
    const [inserted] = yield* d1.batch([
      d1<{ key_id: string }>`${insertCredential(d1, replacement)}
        WHERE EXISTS (SELECT 1 FROM credentials WHERE key_id = ${oldKeyId} AND revoked_at IS NULL AND expires_at > ${now})
          AND ${liveCount(d1, replacement.principalId, now, oldKeyId)}
            + (SELECT CASE WHEN min(expires_at, ${overlapEnd}) > ${now} THEN 1 ELSE 0 END FROM credentials WHERE key_id = ${oldKeyId})
            < ${cap}
        RETURNING key_id`,
      d1`UPDATE credentials SET expires_at = min(expires_at, ${overlapEnd})
        WHERE key_id = ${oldKeyId} AND EXISTS (SELECT 1 FROM credentials WHERE key_id = ${replacement.keyId})`,
      auditInsert(d1, audit, true),
    ]);
    return inserted.length === 1;
  });

/** False when the credential was already revoked; then no audit row is written here. */
export const revokeCredential = (keyId: string, now: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const [revoked] = yield* d1.batch([
      d1<{ key_id: string }>`UPDATE credentials SET revoked_at = ${now} WHERE key_id = ${keyId} AND revoked_at IS NULL RETURNING key_id`,
      auditInsert(d1, audit, true),
    ]);
    return revoked.length === 1;
  });
