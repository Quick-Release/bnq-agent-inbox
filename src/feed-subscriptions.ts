/**
 * Feed subscriptions in the control plane (ADR 0014). Each write runs in one
 * D1 batch with its audit row; the add checks the inbox's state and the
 * per-inbox limit inside its own insert, so a concurrent delete, pause or add
 * cannot slip past them.
 */
import * as D1Client from "@effect/sql-d1/D1Client";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { FeedErrorReasonV1, FeedSubscriptionStatusV1 } from "./contract/provisioning.ts";
import { auditInsert, type AuditRow } from "./control.ts";

export interface FeedSubscriptionRow {
  readonly id: string;
  readonly inbox_id: string;
  readonly url: string;
  readonly status: FeedSubscriptionStatusV1;
  readonly last_fetched_at: number | null;
  readonly last_success_at: number | null;
  readonly last_error: FeedErrorReasonV1 | null;
  readonly moved_to: string | null;
  readonly created_at: number;
  /** Set once Banquinha removed it; such a row only answers a late retry of its add. */
  readonly removed_at: number | null;
}

const COLUMNS = "id, inbox_id, url, status, last_fetched_at, last_success_at, last_error, moved_to, created_at, removed_at";

/** The subscription an (organization, request id) added, removed or not, until the scheduled run deletes a removed one. */
export const subscriptionByRequest = (organizationId: string, requestId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<FeedSubscriptionRow>`SELECT ${sql.literal(COLUMNS)} FROM feed_subscriptions
      WHERE organization_id = ${organizationId} AND created_request_id = ${requestId}`;
    return rows[0];
  });

/** The inbox's live subscriptions, oldest first. */
export const inboxSubscriptions = (inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<FeedSubscriptionRow>`SELECT ${sql.literal(COLUMNS)} FROM feed_subscriptions
      WHERE inbox_id = ${inboxId} AND removed_at IS NULL ORDER BY created_at, id`;
  });

/** One live subscription of the inbox. */
export const subscriptionOf = (inboxId: string, subscriptionId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<FeedSubscriptionRow>`SELECT ${sql.literal(COLUMNS)} FROM feed_subscriptions
      WHERE id = ${subscriptionId} AND inbox_id = ${inboxId} AND removed_at IS NULL`;
    return rows[0];
  });

/** Every organization's custom mail domains: no feed URL may name one. */
export const customMailDomains = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (yield* sql<{ domain: string }>`SELECT domain FROM mail_domains`).map(({ domain }) => domain);
});

export interface NewFeedSubscription {
  readonly id: string;
  readonly organizationId: string;
  readonly inboxId: string;
  /** Normalised by `checkFeedUrl`. */
  readonly url: string;
  readonly createdBy: string;
  readonly requestId: string;
  readonly now: number;
  /** Subscriptions per inbox. */
  readonly limit: number;
}

/** Why nothing was stored, when no earlier call with the request id added one. */
export type AddRefusal = "inbox_not_active" | "duplicate" | "limit";

/**
 * Stores the subscription, due for its first fetch at once, with its audit
 * row. Inserted only while the inbox is the organization's, provisioned and
 * active, under the limit of live subscriptions, and neither the URL (among
 * the inbox's live subscriptions) nor the request id (in this organization)
 * is taken. `created` is false for a
 * retry, which returns the first call's subscription; when nothing was
 * stored and no earlier call added one, `refusal` says why.
 */
export const addSubscription = (input: NewFeedSubscription, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const { inboxId, organizationId: org } = input;
    const [inserted, , existing, inbox, duplicate, count] = yield* d1.batch([
      d1<{ id: string }>`
        INSERT INTO feed_subscriptions (id, organization_id, inbox_id, url, next_fetch_at, created_at, created_by, created_request_id)
        SELECT ${input.id}, ${org}, ${inboxId}, ${input.url}, ${input.now}, ${input.now}, ${input.createdBy}, ${input.requestId}
        WHERE EXISTS (SELECT 1 FROM inboxes WHERE id = ${inboxId} AND organization_id = ${org}
            AND status = 'active' AND provisioned_at IS NOT NULL)
          AND (SELECT count(*) FROM feed_subscriptions WHERE inbox_id = ${inboxId} AND removed_at IS NULL) < ${input.limit}
        ON CONFLICT DO NOTHING
        RETURNING id`,
      auditInsert(d1, audit, true),
      d1<FeedSubscriptionRow>`SELECT ${d1.literal(COLUMNS)} FROM feed_subscriptions
        WHERE organization_id = ${org} AND created_request_id = ${input.requestId}`,
      d1<{ status: string }>`SELECT status FROM inboxes WHERE id = ${inboxId}`,
      d1<{ id: string }>`SELECT id FROM feed_subscriptions WHERE inbox_id = ${inboxId} AND url = ${input.url} AND removed_at IS NULL`,
      d1<{ n: number }>`SELECT count(*) AS n FROM feed_subscriptions WHERE inbox_id = ${inboxId} AND removed_at IS NULL`,
    ]);
    const subscription = existing[0] as FeedSubscriptionRow | undefined;
    const refusal: AddRefusal | undefined = subscription !== undefined ? undefined
      : (inbox[0] as { status: string } | undefined)?.status !== "active" ? "inbox_not_active"
      : duplicate.length > 0 ? "duplicate"
      : ((count[0] as { n: number } | undefined)?.n ?? 0) >= input.limit ? "limit"
      : undefined;
    return { created: inserted.length === 1, subscription, refusal };
  });

/**
 * Marks the subscription removed, with its audit row; false (and no row)
 * when it was not live. It is no longer listed, fetched or counted.
 */
export const removeSubscription = (inboxId: string, subscriptionId: string, now: number, audit: AuditRow) =>
  Effect.gen(function* () {
    const d1 = yield* D1Client.D1Client;
    const [removed] = yield* d1.batch([
      d1<{ id: string }>`UPDATE feed_subscriptions SET removed_at = ${now}
        WHERE id = ${subscriptionId} AND inbox_id = ${inboxId} AND removed_at IS NULL RETURNING id`,
      auditInsert(d1, audit, true),
    ]);
    return removed.length === 1;
  });

/** Deletes subscriptions removed before `before`, at most `limit`; returns how many. */
export const pruneRemovedSubscriptions = (before: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: string }>`DELETE FROM feed_subscriptions WHERE id IN (
        SELECT id FROM feed_subscriptions WHERE removed_at IS NOT NULL AND removed_at < ${before} ORDER BY removed_at LIMIT ${limit})
      RETURNING id`;
    return rows.length;
  });

/**
 * Due subscriptions, oldest due first, at most `limit`: live, `active` or
 * `failing`, of an inbox that is active, provisioned and not over quota.
 * Removed subscriptions (kept a day for a late retry of their add) are never
 * due. The conditions repeat `feed_subscriptions_due`'s literally.
 */
export const dueSubscriptions = (now: number, limit: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ id: string; inbox_id: string }>`SELECT s.id, s.inbox_id FROM feed_subscriptions s
      JOIN inboxes i ON i.id = s.inbox_id
      WHERE s.status IN ('active', 'failing') AND s.removed_at IS NULL AND s.next_fetch_at <= ${now}
        AND i.status = 'active' AND i.provisioned_at IS NOT NULL AND i.over_quota = 0
      ORDER BY s.next_fetch_at, s.id LIMIT ${limit}`;
  });

/** Sets when the subscriptions are next due: once sent for fetching, a subscription waits its interval. */
export const scheduleNextFetch = (ids: ReadonlyArray<string>, nextFetchAt: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    if (ids.length === 0) return;
    yield* sql`UPDATE feed_subscriptions SET next_fetch_at = ${nextFetchAt}
      WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
  });

/** The subscription a feed-fetch message names, if it may still be fetched: live, `active` or `failing`, of an active inbox. */
export const fetchableSubscription = (subscriptionId: string, inboxId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: string; url: string; quota_revision: number }>`SELECT s.id, s.url, i.quota_revision
      FROM feed_subscriptions s JOIN inboxes i ON i.id = s.inbox_id
      WHERE s.id = ${subscriptionId} AND s.inbox_id = ${inboxId} AND s.removed_at IS NULL AND s.status IN ('active', 'failing')
        AND i.status = 'active' AND i.provisioned_at IS NOT NULL`;
    return rows[0];
  });

/**
 * Records a failed fetch: its reason, and one more consecutive failure since
 * the first. A `moved` or removed subscription is left alone.
 */
export const recordFetchFailure = (subscriptionId: string, now: number, reason: FeedErrorReasonV1) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE feed_subscriptions SET last_fetched_at = ${now}, last_error = ${reason},
        consecutive_failures = consecutive_failures + 1, first_failure_at = coalesce(first_failure_at, ${now})
      WHERE id = ${subscriptionId} AND removed_at IS NULL AND status IN ('active', 'failing')`;
  });

/**
 * Adopts the URL a permanent redirect within the feed's host led to. Kept
 * as it was when the inbox already follows that URL through another live
 * subscription. Returns whether it changed.
 */
export const updateSubscriptionUrl = (subscriptionId: string, url: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ id: string }>`UPDATE feed_subscriptions SET url = ${url}
      WHERE id = ${subscriptionId} AND removed_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM feed_subscriptions other WHERE other.inbox_id = feed_subscriptions.inbox_id
          AND other.url = ${url} AND other.removed_at IS NULL)
      RETURNING id`;
    return rows.length === 1;
  });

/**
 * Sets the subscription `moved` to `movedTo` (checked by `checkFeedUrl`):
 * no longer fetched until Banquinha adds the new URL as a subscription.
 */
export const markSubscriptionMoved = (subscriptionId: string, now: number, movedTo: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE feed_subscriptions SET status = 'moved', moved_to = ${movedTo}, last_fetched_at = ${now}
      WHERE id = ${subscriptionId} AND removed_at IS NULL AND status IN ('active', 'failing')`;
  });

/** Records a fetch whose feed was read and stored. */
export const recordFetchSuccess = (subscriptionId: string, now: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE feed_subscriptions SET last_fetched_at = ${now}, last_success_at = ${now}, last_error = NULL
      WHERE id = ${subscriptionId}`;
  });
