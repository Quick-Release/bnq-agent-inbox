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
 *
 * An erasure by sender also clears that address from the allowlist history
 * (`sender_policy_changes`), entry by entry; see `redactPolicyHistory`.
 */
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { AgentState } from "./message-view.ts";
import { normaliseAllowlistEntry } from "./sender-policy.ts";

export type FoundMessageKind = "delivered" | "quarantined" | "stub" | "pending_deletion";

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
  /** Current labels, by name; empty unless delivered (pending deletion included). */
  readonly labels: ReadonlyArray<string>;
  /** Who read the body or attachments; empty unless delivered (pending deletion included). */
  readonly readers: ReadonlyArray<FoundMessageReader>;
  /** How many decisions agents recorded; 0 unless delivered (pending deletion included). Never their text. */
  readonly decisions: number;
  /** Who deleted it and when, only for `pending_deletion` (ADR 0018). */
  readonly pendingDeletion?: { readonly principalId: string; readonly deletedAt: number };
}

export interface FoundMessageReader {
  readonly principalId: string;
  readonly firstAt: number;
  readonly lastAt: number;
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

/**
 * One erased agent deletion (ADR 0018) awaiting the erasure ledger: who
 * deleted it, and who had read it.
 */
export interface UnrecordedAgentDeletion {
  readonly messageId: string;
  readonly deletedBy: string;
  readonly readers: ReadonlyArray<FoundMessageReader>;
}

/** `column IN` the given ids, passed as one JSON parameter. */
const idIn = (sql: SqlClient.SqlClient, column: string, ids: ReadonlyArray<string>) =>
  sql`${sql(column)} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

const senderMatch = (sql: SqlClient.SqlClient, sender: string) => {
  const address = sender.trim().toLowerCase();
  // On an attended inbox (ADR 0019), also whoever an answer goes to, such as a form's visitor.
  return sql`(lower(envelope_from) = ${address} OR lower(author_mailbox) = ${address}
    OR id IN (SELECT message_id FROM attended_threads WHERE answer_to = ${address}))`;
};

/** One page of a sender's messages, oldest first by arrival, then id. */
export const findBySender = Effect.fnUntraced(function* (sender: string, limit: number, cursor: FoundMessageCursor | undefined) {
  const sql = yield* SqlClient.SqlClient;
  const after = cursor === undefined ? sql`1 = 1` : sql`(received_at, id) > (${cursor.receivedAt}, ${cursor.messageId})`;
  const rows = yield* sql<{
    id: string; received_at: number; delivered_at: number | null; state: "delivered" | "quarantined"; body_dropped: 0 | 1;
    raw_size: number; attachments: number; agent_state: AgentState; pending_deletion_at: number | null; pending_deletion_by: string | null;
  }>`SELECT id, received_at, delivered_at, state, body_dropped, raw_size, agent_state, pending_deletion_at, pending_deletion_by,
      (SELECT count(*) FROM attachments WHERE message_id = messages.id) AS attachments
    FROM messages WHERE ${senderMatch(sql, sender)} AND ${after}
    ORDER BY received_at, id LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  const delivered = page.filter((row) => row.state === "delivered").map(({ id }) => id);
  const labels = yield* labelsOf(delivered);
  const readers = new Map<string, Array<FoundMessageReader>>();
  for (const { messageId, ...reader } of yield* readersOf(delivered)) readers.set(messageId, [...(readers.get(messageId) ?? []), reader]);
  const decisions = yield* decisionCountsOf(delivered);
  const messages = page.map((row): FoundMessage => {
    const isDelivered = row.state === "delivered";
    // Both pending-deletion columns are set together (a CHECK in `5_agent_deletion`).
    const deletion = row.pending_deletion_at === null || row.pending_deletion_by === null
      ? undefined
      : { principalId: row.pending_deletion_by, deletedAt: row.pending_deletion_at };
    return {
      messageId: row.id,
      receivedAt: row.received_at,
      deliveredAt: row.delivered_at,
      kind: deletion ? "pending_deletion" : isDelivered ? "delivered" : row.body_dropped === 1 ? "stub" : "quarantined",
      rawSize: row.raw_size,
      attachments: row.attachments,
      state: isDelivered ? row.agent_state : null,
      labels: labels.get(row.id) ?? [],
      readers: readers.get(row.id) ?? [],
      decisions: decisions.get(row.id) ?? 0,
      ...deletion && { pendingDeletion: deletion },
    };
  });
  const last = messages.at(-1);
  return { messages, nextCursor: rows.length > limit && last ? { receivedAt: last.receivedAt, messageId: last.messageId } : null };
});

/** Each message's current labels, by name; removed labels are gone (only the act audit names them). */
const labelsOf = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;
  const byMessage = new Map<string, Array<string>>();
  if (ids.length === 0) return byMessage;
  const rows = yield* sql<{ message_id: string; label: string }>`SELECT message_id, label FROM message_labels
    WHERE ${idIn(sql, "message_id", ids)} ORDER BY message_id, label`;
  for (const { message_id, label } of rows) byMessage.set(message_id, [...(byMessage.get(message_id) ?? []), label]);
  return byMessage;
});

/** How many decisions each message has: a count, never their text. */
const decisionCountsOf = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;
  if (ids.length === 0) return new Map<string, number>();
  const rows = yield* sql<{ message_id: string; decisions: number }>`SELECT message_id, count(*) AS decisions FROM decisions
    WHERE ${idIn(sql, "message_id", ids)} GROUP BY message_id`;
  return new Map(rows.map(({ message_id, decisions }) => [message_id, decisions]));
});

/**
 * Undoes agent deletions (ADR 0018), inside the caller's transaction: clears
 * both pending-deletion columns of the given ids that are still pending, so
 * the maintenance call's erasure no longer selects them. Nothing else
 * changes: state, version, labels, decisions and the delivery sequence stay
 * as they were. Returns the restored ids and how many distinct given ids were
 * not pending (erased, unknown or never deleted).
 */
export const restorePending = Effect.fnUntraced(function* (messageIds: ReadonlyArray<string>) {
  const sql = yield* SqlClient.SqlClient;
  const requested = [...new Set(messageIds)];
  const rows = yield* sql<{ id: string }>`UPDATE messages SET pending_deletion_at = NULL, pending_deletion_by = NULL
    WHERE ${idIn(sql, "id", requested)} AND pending_deletion_at IS NOT NULL RETURNING id`;
  const restored = rows.map(({ id }) => id).sort();
  return { restored, skipped: requested.length - restored.length };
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

/** What an erased allowlist-history entry reads. */
export const ERASED_ENTRY = "<erased>";

/**
 * One allowlist-history entry: the policy change's id and the entry's
 * position in its list. The erasure ledger holds these, never the address.
 */
export type PolicyEntryRef = readonly [changeId: number, position: number];

/**
 * Replaces each given history entry with `<erased>` in place, leaving the
 * row's other entries, the list's length and order, and the rest of the row.
 * Refs that name no entry, or one already erased, change nothing. Returns
 * how many entries it erased.
 */
export const redactPolicyEntries = Effect.fnUntraced(function* (refs: ReadonlyArray<PolicyEntryRef>) {
  const sql = yield* SqlClient.SqlClient;
  let redacted = 0;
  for (const [changeId, position] of refs) {
    const path = `$.entries[${position}]`;
    const changed = yield* sql<{ id: number }>`UPDATE sender_policy_changes SET change = json_replace(change, ${path}, ${ERASED_ENTRY})
      WHERE id = ${changeId} AND json_type(change, ${path}) = 'text' AND json_extract(change, ${path}) != ${ERASED_ENTRY}
      RETURNING id`;
    redacted += changed.length;
  }
  return redacted;
});

/**
 * Erases one sender's address from the allowlist history (ADR 0010). The
 * sender is normalised as allowlist entries are (lower-case, nothing else)
 * and compared exactly: a `+tag` address is another entry, and a domain entry
 * never matches. The current allowlist is untouched. Idempotent; returns the
 * entries it erased.
 */
export const redactPolicyHistory = Effect.fnUntraced(function* (sender: string) {
  const sql = yield* SqlClient.SqlClient;
  const address = normaliseAllowlistEntry(sender);
  if (address === undefined || !address.includes("@")) return [];
  const rows = yield* sql<{ id: number; position: number }>`SELECT c.id AS id, entry.key AS position
    FROM sender_policy_changes c, json_each(c.change, '$.entries') entry
    WHERE entry.value = ${address} ORDER BY c.id, entry.key`;
  const refs = rows.map(({ id, position }): PolicyEntryRef => [id, position]);
  yield* redactPolicyEntries(refs);
  return refs;
});
