/**
 * Seam B of spec #195 (ADR 0017): an inbox Durable Object on an older schema.
 *
 * The inbox's numbered migrations are one record, `inboxMigrations`, read each
 * time the object migrates. These helpers narrow or extend it for the length
 * of a callback, so a test can create an inbox on the pre-feeds schema and then
 * show what a later deploy's migration does to it. The Durable Objects run in
 * the test's isolate, so they see the same record.
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { inboxMigrations } from "../src/inbox-do.ts";

type Migration = (typeof inboxMigrations)[string];

/** The migrations before feed items (ADR 0016): every inbox created before the feeds migration has only these. */
export const PRE_FEEDS_MIGRATIONS: ReadonlyArray<string> = ["1_init"];

/** Runs `fn` while `inboxMigrations` holds only `keep`; puts the others back afterwards. */
export const onSchema = async <A>(keep: ReadonlyArray<string>, fn: () => Promise<A>): Promise<A> => {
  const hidden = Object.entries(inboxMigrations).filter(([id]) => !keep.includes(id));
  for (const [id] of hidden) delete inboxMigrations[id];
  try {
    return await fn();
  } finally {
    Object.assign(inboxMigrations, Object.fromEntries(hidden));
  }
};

/** Runs `fn` on an inbox schema of `PRE_FEEDS_MIGRATIONS` only. */
export const onPreFeedsSchema = <A>(fn: () => Promise<A>): Promise<A> => onSchema(PRE_FEEDS_MIGRATIONS, fn);

/** Runs `fn` as if a deploy had added `migration` under `id` (which must sort after every real one). */
export const withLaterMigration = async <A>(id: string, migration: Migration, fn: () => Promise<A>): Promise<A> => {
  if (id in inboxMigrations) throw new Error(`migration ${id} already exists`);
  inboxMigrations[id] = migration;
  try {
    return await fn();
  } finally {
    delete inboxMigrations[id];
  }
};

/**
 * A later migration that adds a `migration_probe` table and records each run
 * in it and in `runs`, so a test can count how often it ran.
 */
export const probeMigration = (runs: { count: number }, onRun: () => void = () => {}): Migration =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    runs.count += 1;
    // Yield to the event loop, as a real migration's statements do, so concurrent calls get a chance to overlap.
    yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)));
    yield* sql`CREATE TABLE migration_probe (run INTEGER NOT NULL)`;
    yield* sql`INSERT INTO migration_probe (run) VALUES (${runs.count})`;
    onRun();
  });

/** The probe's id: after every real migration. */
export const PROBE_ID = "9000_probe";
