/**
 * Erasure inside one inbox Durable Object (ADR 0010): the lookup by sender
 * and the steps an erasure takes before the shared delete path
 * (`deleteMessages` in `inbox-do.ts`). Every step runs inside the caller's
 * transaction.
 *
 * A sender is one address, matched without regard to case against the
 * envelope sender and the `From:` author (`author_mailbox`, stored lower-case
 * when the `From:` field holds a single mailbox). The match reads the whole
 * inbox: there is no index on either address, and the lookup is rare.
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { AgentState } from "./message-view.ts";

export type FoundMessageKind = "delivered" | "quarantined" | "stub";

export interface FoundMessageCursor {
  readonly receivedAt: number;
  readonly messageId: string;
}

export interface FoundMessage {
  readonly messageId: string;
  readonly receivedAt: number;
  readonly deliveredAt: number | null;
  readonly kind: FoundMessageKind;
  readonly rawSize: number;
  readonly attachments: number;
  readonly state: AgentState | null;
}

export interface FoundMessagesPage {
  readonly messages: ReadonlyArray<FoundMessage>;
  readonly nextCursor: FoundMessageCursor | null;
}

/** What to erase: given ids, or one sender's messages. */
export type ErasureTarget = { readonly messageIds: ReadonlyArray<string> } | { readonly sender: string };

export interface MessageReader {
  readonly messageId: string;
  readonly principalId: string;
  readonly firstAt: number;
  readonly lastAt: number;
}

/** `column IN` the given ids, passed as one JSON parameter. */
const idIn = (sql: SqlClient.SqlClient, column: string, ids: ReadonlyArray<string>) =>
  sql`${sql(column)} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

const senderMatch = (sql: SqlClient.SqlClient, sender: string) => {
  const address = sender.trim().toLowerCase();
  return sql`(lower(envelope_from) = ${address} OR lower(author_mailbox) = ${address})`;
};

/** One page of a sender's messages, oldest first by arrival, then id. */
export const findBySender = Effect.fnUntraced(function* (sender: string, limit: number, cursor: FoundMessageCursor | undefined) {
  const sql = yield* SqlClient.SqlClient;
  const after = cursor === undefined ? sql`1 = 1` : sql`(received_at, id) > (${cursor.receivedAt}, ${cursor.messageId})`;
  const rows = yield* sql<{
    id: string; received_at: number; delivered_at: number | null; state: "delivered" | "quarantined"; body_dropped: 0 | 1;
    raw_size: number; attachments: number; agent_state: AgentState;
  }>`SELECT id, received_at, delivered_at, state, body_dropped, raw_size, agent_state,
      (SELECT count(*) FROM attachments WHERE message_id = messages.id) AS attachments
    FROM messages WHERE ${senderMatch(sql, sender)} AND ${after}
    ORDER BY received_at, id LIMIT ${limit + 1}`;
  const messages = rows.slice(0, limit).map((row): FoundMessage => ({
    messageId: row.id,
    receivedAt: row.received_at,
    deliveredAt: row.delivered_at,
    kind: row.state === "delivered" ? "delivered" : row.body_dropped === 1 ? "stub" : "quarantined",
    rawSize: row.raw_size,
    attachments: row.attachments,
    state: row.state === "delivered" ? row.agent_state : null,
  }));
  const last = messages.at(-1);
  return { messages, nextCursor: rows.length > limit && last ? { receivedAt: last.receivedAt, messageId: last.messageId } : null };
});

/**
 * The stored messages the target names, at most `batch`: for a sender, its
 * oldest, and whether more remain. Given ids that name no message are skipped.
 */
export const erasableMessages = Effect.fnUntraced(function* (target: ErasureTarget, batch: number) {
  const sql = yield* SqlClient.SqlClient;
  if ("messageIds" in target) {
    const requested = [...new Set(target.messageIds)];
    const rows = yield* sql<{ id: string }>`SELECT id FROM messages WHERE ${idIn(sql, "id", requested)} LIMIT ${batch}`;
    return { ids: rows.map(({ id }) => id), skipped: requested.length - rows.length, more: false };
  }
  const rows = yield* sql<{ id: string }>`SELECT id FROM messages WHERE ${senderMatch(sql, target.sender)}
    ORDER BY received_at, id LIMIT ${batch + 1}`;
  return { ids: rows.slice(0, batch).map(({ id }) => id), skipped: 0, more: rows.length > batch };
});

/** Who read each message's body or attachments, first and last time over both. */
export const readersOf = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;
  if (ids.length === 0) return [];
  return yield* sql<MessageReader>`SELECT message_id AS messageId, principal_id AS principalId,
      min(first_at) AS firstAt, max(last_at) AS lastAt
    FROM message_access WHERE ${idIn(sql, "message_id", ids)}
    GROUP BY message_id, principal_id ORDER BY message_id, principal_id`;
});

/**
 * Empties the label names in the messages' act-audit details (label edits and
 * decisions alike): a label can name the person. The rows themselves stay.
 */
export const clearAuditLabels = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;
  if (ids.length === 0) return;
  yield* sql`UPDATE act_audit
    SET details = json_set(details, '$.labels_added', json('[]'), '$.labels_removed', json('[]'))
    WHERE ${idIn(sql, "message_id", ids)} AND json_type(details, '$.labels_added') IS NOT NULL`;
});
