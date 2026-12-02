/**
 * Control plane in D1 (ADR 0002), through Effect's own D1 client (ADR 0003).
 */
import * as D1Client from "@effect/sql-d1/D1Client";
import { Data, Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { QuotaState } from "./inbox-do.ts";

export class AddressTaken extends Data.TaggedError("AddressTaken")<{ readonly localPart: string }> {}

export const ControlLayer = (db: D1Database) => D1Client.layer({ db }).pipe(Layer.orDie);

/**
 * `@effect/sql-d1` classifies every driver error as `UnknownError` (Effect's
 * `UniqueViolation` reason is not produced by this driver), and keeps the D1
 * error at `reason.cause`. So a unique-constraint violation is recognised by
 * the D1 message (spike 0002).
 */
const isUniqueViolation = (error: SqlError): boolean => {
  const reason = (error as { reason?: { _tag?: string; cause?: unknown } }).reason;
  if (reason?._tag === "UniqueViolation") return true;
  const message = (reason?.cause as { message?: unknown } | undefined)?.message;
  return /UNIQUE constraint failed/i.test(String(message ?? ""));
};

export interface AddressRow {
  readonly inbox_id: string;
  readonly status: string;
  readonly over_quota: 0 | 1;
}

export const lookupAddress = (localPart: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<AddressRow>`
      SELECT a.inbox_id, i.status, i.over_quota
      FROM addresses a JOIN inboxes i ON i.id = a.inbox_id
      WHERE a.local_part = ${localPart} AND a.tombstoned_at IS NULL`;
    return rows[0];
  });

export const createInbox = (input: { readonly id: string; readonly clientId: string; readonly localPart: string }) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const now = Date.now();
    // D1 has no interactive transactions; a batch is atomic (ADR 0003).
    yield* d1
      .batch([
        d1`INSERT INTO inboxes (id, client_id, created_at) VALUES (${input.id}, ${input.clientId}, ${now})`,
        d1`INSERT INTO addresses (local_part, inbox_id) VALUES (${input.localPart}, ${input.id})`,
      ])
      .pipe(
        Effect.catchTag("SqlError", (error): Effect.Effect<never, AddressTaken | SqlError> =>
          isUniqueViolation(error) ? Effect.fail(new AddressTaken({ localPart: input.localPart })) : Effect.fail(error),
        ),
      );
    return { inboxId: input.id, localPart: input.localPart, createdAt: now };
  });

export const inboxOwner = (inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ client_id: string; status: string; quota_revision: number }>`
      SELECT client_id, status, quota_revision FROM inboxes WHERE id = ${inboxId}`;
    return rows[0];
  });

export const reconciliationCursor = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ cursor: string | null }>`SELECT cursor FROM reconciliation_sweep WHERE id = 1`;
  return row!.cursor;
});

export const advanceReconciliationCursor = (previous: string | null, next: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // An overlapping run must not overwrite progress made since it listed its page.
    yield* sql`UPDATE reconciliation_sweep SET cursor = ${next} WHERE id = 1 AND cursor IS ${previous}`;
  });

export const publishInboxQuota = async (db: D1Database, inboxId: string, knownRevision: number, quota: QuotaState) => {
  if (quota.revision <= knownRevision) return;
  await Effect.runPromise(Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Both the consumer and provisioning can publish. An older response can arrive last.
    yield* sql`UPDATE inboxes SET over_quota = ${quota.overQuota ? 1 : 0}, quota_revision = ${quota.revision}
      WHERE id = ${inboxId} AND quota_revision < ${quota.revision}`;
  }).pipe(Effect.provide(ControlLayer(db))));
};

export const recordDeadLetter = (queue: string, body: unknown, attempts: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO dead_letters (queue, body, attempts, received_at)
      VALUES (${queue}, ${JSON.stringify(body)}, ${attempts}, ${Date.now()})`;
  });

export const deadLetters = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ id: number; queue: string; body: string; attempts: number; received_at: number }>`
    SELECT * FROM dead_letters ORDER BY id DESC LIMIT 20`;
});
