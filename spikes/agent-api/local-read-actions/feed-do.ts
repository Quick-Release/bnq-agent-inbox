// Question 3: the product InboxDO plus the proposed feed read (agent-read-api.md §3).
// The feed runs on the object's own SQL runtime (same client, same connection
// semaphore, same storage), exactly as a product method would.
import { Effect, type ManagedRuntime } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { InboxDO } from "../../../src/inbox-do.ts";

export interface FeedPage {
  readonly items: ReadonlyArray<{ readonly id: string; readonly seq: number }>;
  readonly cursor: number;
  readonly hasMore: boolean;
  /** The delivery counter when the page was read (instrumentation only). */
  readonly head: number;
}

const feedQuery = (after: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: string; delivery_sequence: number }>`
      SELECT id, delivery_sequence FROM messages
      WHERE state = 'delivered' AND delivery_sequence > ${after}
      ORDER BY delivery_sequence LIMIT ${limit + 1}`;
    const [counter] = yield* sql<{ last_value: number }>`SELECT last_value FROM delivery_counter WHERE id = 1`;
    const items = rows.slice(0, limit).map((r) => ({ id: r.id, seq: r.delivery_sequence }));
    return { items, cursor: items.at(-1)?.seq ?? after, hasMore: rows.length > limit, head: counter!.last_value };
  });

export class FeedInboxDO extends InboxDO {
  #runtime(): ManagedRuntime.ManagedRuntime<SqlClient.SqlClient, never> {
    // The product field is TypeScript-private; it is a plain property at run time.
    return (this as unknown as { runtime: ManagedRuntime.ManagedRuntime<SqlClient.SqlClient, never> }).runtime;
  }

  /** Oldest first after `after`; one snapshot (inside a storage transaction), as the note recommends. */
  feed(after: number, limit: number): Promise<FeedPage> {
    return this.#runtime().runPromise(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.withTransaction(feedQuery(after, limit));
    }));
  }

  /** The same read without a transaction (two statements, as the counter is instrumentation). */
  feedPlain(after: number, limit: number): Promise<FeedPage> {
    return this.#runtime().runPromise(feedQuery(after, limit));
  }

  /** Every delivered message with its sequence, and the counter's high-water mark. */
  delivered(): { readonly rows: ReadonlyArray<{ id: string; seq: number }>; readonly counter: number } {
    const sql = this.ctx.storage.sql;
    const rows = sql.exec<{ id: string; seq: number }>(
      "SELECT id, delivery_sequence AS seq FROM messages WHERE state = 'delivered' ORDER BY delivery_sequence",
    ).toArray();
    const [counter] = sql.exec<{ last_value: number }>("SELECT last_value FROM delivery_counter WHERE id = 1").toArray();
    return { rows, counter: counter!.last_value };
  }
}
