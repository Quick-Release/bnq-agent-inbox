/**
 * Feed subscriptions through Banquinha (ADR 0014, #196): add, list and remove
 * over the real provisioning binding. Nothing is fetched yet, so a new
 * subscription is `active` with no fetch history.
 */
import { createScheduledController, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { freshOrganization, ok } from "./agent-test-helpers.ts";
import worker from "../src/index.ts";
import { inboxIdOf } from "./mail-test-helpers.ts";
import { forbidden, notFound } from "./provisioning-test-helpers.ts";

const freshLocalPart = (stem: string) => `${stem}-${crypto.randomUUID().slice(0, 8)}`;

const newInbox = async (org = freshOrganization()) => ({ org, inboxId: inboxIdOf(await org.createInbox(freshLocalPart("feeds"))) });

const auditRows = async (organizationId: string, method: string) =>
  (await env.CONTROL.prepare(
    "SELECT actor_user_id, actor_role, target_type, target_id, outcome, details FROM control_audit WHERE organization_id = ? AND method = ? ORDER BY id",
  ).bind(organizationId, method).all<{
    actor_user_id: string | null; actor_role: string | null; target_type: string | null; target_id: string | null; outcome: string; details: string | null;
  }>()).results;

const refused = (code: string) => ({ ok: false, error: { code } });

describe("addFeedSubscription", () => {
  it("adds an active subscription with no fetch history, listed with its normalised URL", async () => {
    const { org, inboxId } = await newInbox();
    const before = Date.now();
    const { subscription } = ok(await org.addFeedSubscription(inboxId, "https://Blog.Example.com:443/feed.xml?format=rss#top"));
    expect(subscription).toEqual({
      subscriptionId: expect.any(String),
      inboxId,
      url: "https://blog.example.com/feed.xml?format=rss",
      status: "active",
      lastFetchedAt: null,
      lastSuccessAt: null,
      lastError: null,
      createdAt: expect.any(Number),
    });
    expect(subscription.createdAt).toBeGreaterThanOrEqual(before);
    expect(await org.listFeedSubscriptions(inboxId)).toEqual({ ok: true, subscriptions: [subscription] });
  });

  it.each([
    ["http scheme", "http://blog.example.com/feed"],
    ["another scheme", "ftp://blog.example.com/feed"],
    ["not a URL", "blog.example.com/feed"],
    ["user info", "https://user:secret@blog.example.com/feed"],
    ["user name only", "https://user@blog.example.com/feed"],
    ["non-default port", "https://blog.example.com:8443/feed"],
    ["port 80", "https://blog.example.com:80/feed"],
    ["IPv4 literal", "https://192.0.2.1/feed"],
    ["IPv4 in hex", "https://0xC0.0.2.1/feed"],
    ["IPv4 as one number", "https://3221225985/feed"],
    ["IPv4 shortened", "https://127.1/feed"],
    ["IPv4 in octal", "https://0300.0.02.01/feed"],
    ["IPv6 literal", "https://[2001:db8::1]/feed"],
    ["IPv4-mapped IPv6", "https://[::ffff:127.0.0.1]/feed"],
    ["localhost", "https://localhost/feed"],
    ["localhost with a trailing dot", "https://localhost./feed"],
    ["a localhost subdomain", "https://feeds.localhost/feed"],
    ["single-label host", "https://intranet/feed"],
    ["the stage mail domain", "https://example.test/feed"],
    ["the stage mail domain, upper case with a trailing dot", "https://EXAMPLE.test./feed"],
    ["the agent host", "https://agents.example.test/feed"],
    ["the production mail domain", "https://bnq.pt/feed"],
    ["the production agent host", "https://agent-inbox.bnq.pt/feed"],
    ["the skeleton mail domain", "https://quickcloud.dev/feed"],
    ["an over-long URL", `https://blog.example.com/${"a".repeat(2_100)}`],
    ["an over-long host label", `https://${"a".repeat(64)}.example.com/feed`],
    ["white space", "https://blog.example.com/ feed\n"],
    ["empty", ""],
  ])("refuses %s as invalid_input", async (_name, url) => {
    const { org, inboxId } = await newInbox();
    expect(await org.addFeedSubscription(inboxId, url)).toMatchObject(refused("invalid_input"));
    expect(await org.listFeedSubscriptions(inboxId)).toEqual({ ok: true, subscriptions: [] });
  });

  it("refuses any organization's custom mail domain", async () => {
    const { org, inboxId } = await newInbox();
    const domain = `mail-${crypto.randomUUID().slice(0, 8)}.example.org`;
    await env.CONTROL.prepare("INSERT INTO mail_domains (domain, organization_id, zone_id, verified_at, enabled) VALUES (?, ?, 'test-zone', ?, 1)")
      .bind(domain, `org-${crypto.randomUUID()}`, Date.now()).run();
    expect(await org.addFeedSubscription(inboxId, `https://${domain}/feed`)).toMatchObject(refused("invalid_input"));
    expect(await org.addFeedSubscription(inboxId, `https://${domain.toUpperCase()}./feed`)).toMatchObject(refused("invalid_input"));
  });

  it("refuses a URL the inbox already follows after normalisation; another inbox may follow it", async () => {
    const { org, inboxId } = await newInbox();
    ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed"));
    for (const same of ["https://blog.example.com/feed", "https://BLOG.example.com:443/feed#x", "https://blog.example.com./feed"]) {
      expect(await org.addFeedSubscription(inboxId, same), same).toMatchObject(refused("invalid_input"));
    }
    ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed?page=2"));
    const other = await newInbox(org);
    ok(await org.addFeedSubscription(other.inboxId, "https://blog.example.com/feed"));
    expect(ok(await org.listFeedSubscriptions(inboxId)).subscriptions).toHaveLength(2);
  });

  it("refuses an 11th subscription with limit_reached, and takes one again after a removal", async () => {
    const { org, inboxId } = await newInbox();
    const limit = env.FEED_LIMITS.subscriptionsPerInbox;
    expect(limit).toBe(10);
    const added = [];
    for (let i = 0; i < limit; i++) added.push(ok(await org.addFeedSubscription(inboxId, `https://blog${i}.example.com/feed`)).subscription);
    expect(await org.addFeedSubscription(inboxId, "https://one-more.example.com/feed")).toMatchObject(refused("limit_reached"));
    ok(await org.removeFeedSubscription(inboxId, added[0]!.subscriptionId));
    ok(await org.addFeedSubscription(inboxId, "https://one-more.example.com/feed"));
  });

  it("returns the first call's subscription to a retry with the same requestId, whatever its input", async () => {
    const { org, inboxId } = await newInbox();
    const requestId = crypto.randomUUID();
    const first = ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed", requestId));
    expect(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed", requestId)).toEqual(first);
    expect(await org.addFeedSubscription(inboxId, "https://other.example.com/feed", requestId)).toEqual(first);
    expect(ok(await org.listFeedSubscriptions(inboxId)).subscriptions).toEqual([first.subscription]);
    const concurrent = crypto.randomUUID();
    const results = await Promise.all([
      org.addFeedSubscription(inboxId, "https://race.example.com/feed", concurrent),
      org.addFeedSubscription(inboxId, "https://race.example.com/feed", concurrent),
    ]);
    expect(results[1]).toEqual(ok(results[0]!));
  });

  it("answers a retry of an add whose subscription was removed with invalid_state, and adds nothing", async () => {
    const { org, inboxId } = await newInbox();
    const requestId = crypto.randomUUID();
    const { subscription } = ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed", requestId));
    ok(await org.removeFeedSubscription(inboxId, subscription.subscriptionId));
    expect(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed", requestId)).toEqual({
      ok: false, error: { code: "invalid_state", message: "the subscription this request added was removed" },
    });
    expect(await org.listFeedSubscriptions(inboxId)).toEqual({ ok: true, subscriptions: [] });
    // The removed feed can be followed again with a new request.
    ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed"));
  });

  it("forgets a removed subscription once its period has passed, through the scheduled run", async () => {
    const { org, inboxId } = await newInbox();
    const { subscriptionId } = ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed")).subscription;
    ok(await org.removeFeedSubscription(inboxId, subscriptionId));
    const left = async () =>
      (await env.CONTROL.prepare("SELECT count(*) AS n FROM feed_subscriptions WHERE id = ?").bind(subscriptionId).first<{ n: number }>())?.n;
    const periodMs = env.RETENTION_LIMITS.servicePeriodsDays.removedFeedSubscriptions * 24 * 60 * 60 * 1000;
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now() + periodMs - 60_000 }), env);
    expect(await left()).toBe(1);
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now() + periodMs + 60_000 }), env);
    expect(await left()).toBe(0);
  });

  it("refuses a paused or deleted inbox with invalid_state, and takes subscriptions again after a resume", async () => {
    const { org, inboxId } = await newInbox();
    ok(await org.pauseInbox(inboxId));
    expect(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed")).toMatchObject(refused("invalid_state"));
    ok(await org.resumeInbox(inboxId));
    ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed"));
    ok(await org.deleteInbox(inboxId));
    expect(await org.addFeedSubscription(inboxId, "https://other.example.com/feed")).toMatchObject(refused("invalid_state"));
  });

  it("answers not_found for another organization's inbox or a missing one, on every method", async () => {
    const { org, inboxId } = await newInbox();
    const { subscriptionId } = ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed")).subscription;
    const stranger = freshOrganization();
    expect(await stranger.addFeedSubscription(inboxId, "https://other.example.com/feed")).toEqual(notFound);
    expect(await stranger.listFeedSubscriptions(inboxId)).toEqual(notFound);
    expect(await stranger.removeFeedSubscription(inboxId, subscriptionId)).toEqual(notFound);
    expect(await org.addFeedSubscription(crypto.randomUUID(), "https://other.example.com/feed")).toEqual(notFound);
    expect(ok(await org.listFeedSubscriptions(inboxId)).subscriptions).toHaveLength(1);
  });
});

describe("listFeedSubscriptions and removeFeedSubscription", () => {
  it("lists oldest first, removes one, and treats a repeated or unknown removal as ok", async () => {
    const { org, inboxId } = await newInbox();
    const first = ok(await org.addFeedSubscription(inboxId, "https://one.example.com/feed")).subscription;
    const second = ok(await org.addFeedSubscription(inboxId, "https://two.example.com/feed")).subscription;
    expect(ok(await org.listFeedSubscriptions(inboxId)).subscriptions).toEqual([first, second]);
    expect(await org.removeFeedSubscription(inboxId, first.subscriptionId)).toEqual({ ok: true });
    expect(await org.removeFeedSubscription(inboxId, first.subscriptionId)).toEqual({ ok: true });
    expect(await org.removeFeedSubscription(inboxId, crypto.randomUUID())).toEqual({ ok: true });
    expect(ok(await org.listFeedSubscriptions(inboxId)).subscriptions).toEqual([second]);
    // A subscription is removed only through its own inbox.
    const other = await newInbox(org);
    expect(await org.removeFeedSubscription(other.inboxId, second.subscriptionId)).toEqual({ ok: true });
    expect(ok(await org.listFeedSubscriptions(inboxId)).subscriptions).toEqual([second]);
  });

  it("lists a paused inbox's subscriptions and refuses a deleted inbox's with invalid_state", async () => {
    const { org, inboxId } = await newInbox();
    const { subscription } = ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed"));
    ok(await org.pauseInbox(inboxId));
    expect(await org.listFeedSubscriptions(inboxId)).toEqual({ ok: true, subscriptions: [subscription] });
    ok(await org.deleteInbox(inboxId));
    expect(await org.listFeedSubscriptions(inboxId)).toMatchObject(refused("invalid_state"));
  });

  it("removes an inbox's subscriptions when the inbox is deleted", async () => {
    const { org, inboxId } = await newInbox();
    ok(await org.addFeedSubscription(inboxId, "https://one.example.com/feed"));
    ok(await org.addFeedSubscription(inboxId, "https://two.example.com/feed"));
    ok(await org.deleteInbox(inboxId));
    // No method lists a deleted inbox's subscriptions, so the control plane is read directly.
    const left = await env.CONTROL.prepare("SELECT count(*) AS n FROM feed_subscriptions WHERE inbox_id = ?").bind(inboxId).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});

describe("feed subscription access and audit", () => {
  it("opens the list to every role, impersonating or not, and keeps writes to owners and admins", async () => {
    const { org, inboxId } = await newInbox();
    const { subscription } = ok(await org.addFeedSubscription(inboxId, "https://blog.example.com/feed"));
    for (const actorRole of ["owner", "admin", "member", "viewer"] as const) {
      for (const impersonating of [false, true]) {
        expect(await org.as({ actorRole, impersonating }).listFeedSubscriptions(inboxId)).toEqual({ ok: true, subscriptions: [subscription] });
      }
    }
    for (const actorRole of ["member", "viewer"] as const) {
      const reader = org.as({ actorRole });
      expect(await reader.addFeedSubscription(inboxId, "https://other.example.com/feed")).toEqual(forbidden());
      expect(await reader.removeFeedSubscription(inboxId, subscription.subscriptionId)).toEqual(forbidden());
    }
    const impersonator = org.as({ impersonating: true });
    expect(await impersonator.addFeedSubscription(inboxId, "https://other.example.com/feed")).toEqual(forbidden("impersonated sessions cannot make changes"));
    expect(await impersonator.removeFeedSubscription(inboxId, subscription.subscriptionId)).toEqual(forbidden("impersonated sessions cannot make changes"));
    ok(await org.as({ actorRole: "owner" }).addFeedSubscription(inboxId, "https://other.example.com/feed"));
    expect(ok(await org.listFeedSubscriptions(inboxId)).subscriptions).toHaveLength(2);
  });

  it("audits add and remove with the acting user and the feed URL without its query, refusals included", async () => {
    const { org, inboxId } = await newInbox();
    const owner = org.as({ actorUserId: "user-feeds", actorRole: "owner" });
    const { subscriptionId } = ok(await owner.addFeedSubscription(inboxId, "https://blog.example.com/feed?token=secret")).subscription;
    ok(await owner.removeFeedSubscription(inboxId, subscriptionId));
    expect(await owner.addFeedSubscription(inboxId, "http://blog.example.com/feed?token=secret")).toMatchObject(refused("invalid_input"));

    const adds = await auditRows(org.organizationId, "addFeedSubscription");
    expect(adds.map(({ details, ...row }) => ({ ...row, details: details === null ? null : JSON.parse(details) }))).toEqual([
      {
        actor_user_id: "user-feeds", actor_role: "owner", target_type: "feed_subscription", target_id: `${inboxId}/${subscriptionId}`, outcome: "ok",
        details: { inboxId, url: "https://blog.example.com/feed", query: true },
      },
      {
        actor_user_id: "user-feeds", actor_role: "owner", target_type: "inbox", target_id: inboxId, outcome: "invalid_input",
        details: { inboxId, url: "http://blog.example.com/feed", query: true, refused: "scheme" },
      },
    ]);
    const removes = await auditRows(org.organizationId, "removeFeedSubscription");
    expect(removes.map(({ details, ...row }) => ({ ...row, details: details === null ? null : JSON.parse(details) }))).toEqual([
      {
        actor_user_id: "user-feeds", actor_role: "owner", target_type: "feed_subscription", target_id: `${inboxId}/${subscriptionId}`, outcome: "ok",
        details: { inboxId, url: "https://blog.example.com/feed", query: true, removed: true },
      },
    ]);
    expect(JSON.stringify([...adds, ...removes])).not.toContain("secret");
  });
});
