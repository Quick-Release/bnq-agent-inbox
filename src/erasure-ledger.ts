/**
 * The erasure ledger in D1 (ADR 0010): ids only, never an address. Every
 * erasure (`message`), every inbox purge (`inbox`) and every erasure of a
 * sender from an allowlist history (`allowlist`) writes one entry after its
 * deletion commits, so a restore from recovery copies can be followed by
 * removing the same data again. Kept `erasureLedgerDays`, then pruned by the
 * scheduled run.
 */
import * as D1Client from "@effect/sql-d1/D1Client";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ControlLayer } from "./control.ts";
import type { Env } from "./env.ts";
import type { PolicyEntryRef } from "./inbox-erasure.ts";
import { DAY_MS } from "./time.ts";

interface ErasureEntryBase {
  readonly at: number;
  readonly organizationId: string;
  readonly inboxId: string;
}

export type ErasureEntry = ErasureEntryBase & (
  | { readonly kind: "message"; readonly messageIds: ReadonlyArray<string> }
  | { readonly kind: "inbox" }
  /** Allowlist-history entries as `[changeId, position]` pairs (`redactPolicyEntries`). */
  | { readonly kind: "allowlist"; readonly entries: ReadonlyArray<PolicyEntryRef> }
);

/**
 * The statement that writes one entry, for a caller's own batch; with
 * `onlyIfChanged`, only when the batch's previous statement changed one row.
 */
export const erasureInsert = (sql: SqlClient.SqlClient, entry: ErasureEntry, onlyIfChanged = false) => sql`
  INSERT INTO erasure_ledger (at, organization_id, inbox_id, kind, message_ids, entries)
  SELECT ${entry.at}, ${entry.organizationId}, ${entry.inboxId}, ${entry.kind},
    ${JSON.stringify(entry.kind === "message" ? entry.messageIds : [])}, ${JSON.stringify(entry.kind === "allowlist" ? entry.entries : [])}
  ${sql.literal(onlyIfChanged ? "WHERE changes() = 1" : "")}`;

/**
 * Writes the entries in one atomic batch (D1 has no interactive
 * transactions); a failure is the caller's to surface, so the erasure is
 * repeated.
 */
export const recordErasures = (entries: ReadonlyArray<ErasureEntry>) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    if (entries.length > 0) yield* d1.batch(entries.map((entry) => erasureInsert(d1, entry)));
  });

/** Deletes the oldest entries before `cutoff`, at most `limit`; returns how many. */
export const pruneErasureLedger = (cutoff: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const pruned = yield* sql<{ id: number }>`DELETE FROM erasure_ledger WHERE id IN (
        SELECT id FROM erasure_ledger WHERE at < ${cutoff} ORDER BY at LIMIT ${limit})
      RETURNING id`;
    return pruned.length;
  });

/**
 * The scheduled run's ledger job, run on its own: entries older than
 * `erasureLedgerDays` before `now` go, at most `rowsPerRun` per run like the
 * other retention steps.
 */
export const pruneExpiredErasures = (now: number, env: Env): Promise<number> =>
  Effect.runPromise(
    pruneErasureLedger(now - env.RETENTION_LIMITS.erasureLedgerDays * DAY_MS, env.RETENTION_LIMITS.rowsPerRun)
      .pipe(Effect.provide(ControlLayer(env.CONTROL))),
  );
