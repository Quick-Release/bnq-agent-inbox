/**
 * The one `authenticate(token)` behind every agent front door (ADR 0006):
 * the HTTP API's bearer middleware now, MCP in the Agent API unit. One
 * uncached D1 read returns the credential, its principal and the principal's
 * grants. Failures are never cached, so a revocation or a new credential
 * takes effect on the next request. Callers report every failure the same
 * way; the reason is for logs only.
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { GrantScopeV1 } from "./contract/provisioning.ts";
import { ControlLayer } from "./control.ts";
import { scopeList, type StoredScopes } from "./grants.ts";
import { parseToken, tokenMatchesHash } from "./token.ts";

export type AuthFailure = "missing" | "malformed" | "unknown" | "expired" | "revoked";

export interface AgentGrant {
  readonly inboxId: string;
  readonly scopes: ReadonlyArray<GrantScopeV1>;
}

/** Who is calling, from the credential only; never from the request. */
export interface AgentPrincipal {
  readonly principalId: string;
  readonly organizationId: string;
  /** The credential's public key id, safe for logs and the audit. */
  readonly keyId: string;
  readonly grants: ReadonlyArray<AgentGrant>;
}

/** Why authentication failed; a known credential no longer valid adds its public key id, for logs. */
export type AuthFailureDetail =
  | { readonly reason: "missing" | "malformed" | "unknown" }
  | { readonly reason: "expired" | "revoked"; readonly keyId: string };

export type AuthResult =
  | { readonly ok: true; readonly principal: AgentPrincipal }
  | ({ readonly ok: false } & AuthFailureDetail);

interface CredentialLookupRow {
  readonly key_id: string;
  readonly principal_id: string;
  readonly token_hash: ArrayBuffer | ArrayBufferView | ReadonlyArray<number>;
  readonly expires_at: number;
  readonly revoked_at: number | null;
  readonly last_used_at: number | null;
  readonly organization_id: string;
  readonly principal_deleted_at: number | null;
  /** JSON array of `{ inboxId, scopes }`. */
  readonly grants: string;
}

/**
 * Grants count only on provisioned inboxes that are not deleted, and the
 * principal's own `deleted_at` is checked, so a grant left behind by a
 * concurrent delete never authorises.
 */
const lookup = (keyId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<CredentialLookupRow>`
      SELECT c.key_id, c.principal_id, c.token_hash, c.expires_at, c.revoked_at, c.last_used_at,
        p.organization_id, p.deleted_at AS principal_deleted_at,
        (SELECT json_group_array(json_object('inboxId', g.inbox_id, 'scopes', g.scopes))
          FROM grants g JOIN inboxes i ON i.id = g.inbox_id
          WHERE g.principal_id = c.principal_id AND i.organization_id = p.organization_id
            AND i.provisioned_at IS NOT NULL AND i.status != 'deleted') AS grants
      FROM credentials c JOIN principals p ON p.id = c.principal_id
      WHERE c.key_id = ${keyId}`;
    return rows[0];
  });

/** D1 hands BLOBs back as an array of byte values. */
const toArrayBuffer = (blob: CredentialLookupRow["token_hash"]): ArrayBuffer => {
  if (blob instanceof ArrayBuffer) return blob;
  const bytes = ArrayBuffer.isView(blob)
    ? new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength)
    : Uint8Array.from(blob as ReadonlyArray<number>);
  return bytes.slice().buffer;
};

export interface AuthenticateOptions {
  readonly now: number;
  readonly lastUsedWriteIntervalMs: number;
  /** Runs the `last_used_at` write after the response (`waitUntil`). */
  readonly background: (promise: Promise<unknown>) => void;
}

export const authenticate = async (db: D1Database, token: string, options: AuthenticateOptions): Promise<AuthResult> => {
  if (token.length === 0) return { ok: false, reason: "missing" };
  const parsed = parseToken(token);
  if (parsed === undefined) return { ok: false, reason: "malformed" };
  const row = await Effect.runPromise(lookup(parsed.keyId).pipe(Effect.provide(ControlLayer(db))));
  if (row === undefined || !(await tokenMatchesHash(token, toArrayBuffer(row.token_hash)))) {
    return { ok: false, reason: "unknown" };
  }
  const { now } = options;
  if (row.revoked_at !== null || row.principal_deleted_at !== null) return { ok: false, reason: "revoked", keyId: row.key_id };
  if (row.expires_at <= now) return { ok: false, reason: "expired", keyId: row.key_id };

  if (row.last_used_at === null || row.last_used_at <= now - options.lastUsedWriteIntervalMs) {
    // Cheap and best effort: at most one write per credential per interval,
    // and the condition stops concurrent requests from writing twice.
    options.background(
      db.prepare("UPDATE credentials SET last_used_at = ?1 WHERE key_id = ?2 AND (last_used_at IS NULL OR last_used_at <= ?3)")
        .bind(now, row.key_id, now - options.lastUsedWriteIntervalMs)
        .run()
        .catch(() => undefined),
    );
  }

  const grants = (JSON.parse(row.grants) as ReadonlyArray<{ inboxId: string; scopes: StoredScopes }>)
    .map(({ inboxId, scopes }) => ({ inboxId, scopes: scopeList(scopes) }));
  return {
    ok: true,
    principal: { principalId: row.principal_id, organizationId: row.organization_id, keyId: row.key_id, grants },
  };
};
