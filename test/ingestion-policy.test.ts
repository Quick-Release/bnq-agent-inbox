import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { inboxStub } from "../src/inbox-do.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import type { ProvisioningEntrypoint } from "../src/provisioning.ts";
import { GMAIL_AUTH, NO_DMARC_AUTH, OUTLOOK_AUTH, SPIKE_0004_FORGED_BLOCK } from "./mail-auth-fixtures.ts";
import { accept, acceptAndConsume, authenticatedMime, cloudflareAuth, consume, inboxIdOf, mime } from "./mail-test-helpers.ts";
import { invalidInput, listDelivered, notFound, orgA, orgB, organization, searchDelivered } from "./provisioning-test-helpers.ts";

const provision = async (localPart: string) => {
  const inboxId = inboxIdOf(await orgA.createInbox(localPart));
  const to = `${localPart}@example.test`;
  return { inboxId, to, inbox: inboxStub(env, inboxId) };
};

const storeMail = async (to: string, raw: string) => messageIdFromRawKey((await acceptAndConsume(to, raw)).r2Key)!;

describe("sender policy at ingestion", () => {
  it("applies allowlist edits atomically and leaves released mail delivered after removal", async () => {
    const { inboxId, to, inbox } = await provision("policy-allowlist");
    const raw = authenticatedMime(to, "allowlist change", "same body");
    const store = () => storeMail(to, raw);

    const unlisted = await store();
    expect(await orgA.addAllowlistEntries(inboxId, ["sender@outside.test", "*.outside.test"])).toEqual({
      ok: false, error: { code: "invalid_input", message: "invalid allowlist entry" },
    });
    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
    expect(await inbox.getMessage(unlisted)).toMatchObject({ state: "quarantined", release: null });
    expect(await orgA.addAllowlistEntries(inboxId, [" SENDER@Outside.Test ", "sender@outside.test", "@MÜNCHEN.DE"])).toEqual({ ok: true });
    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: ["sender@outside.test", "xn--mnchen-3ya.de"] });
    expect(await inbox.getMessage(unlisted)).toMatchObject({ state: "delivered", delivery_sequence: 1, duplicate_of: null });
    const listed = await store();
    expect(await inbox.getMessage(listed)).toMatchObject({ state: "delivered", delivery_sequence: 2, duplicate_of: unlisted });

    const released = await inbox.getMessage(unlisted);
    expect(await orgA.removeAllowlistEntries(inboxId, ["SENDER@OUTSIDE.TEST", "not-listed.test"])).toEqual({ ok: true });
    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: ["xn--mnchen-3ya.de"] });
    const removed = await store();
    expect(await inbox.getMessage(removed)).toMatchObject({ state: "quarantined", quarantine_reason: "not_allowlisted" });
    expect(await inbox.getMessage(unlisted)).toEqual(released);
    expect(await inbox.getMessage(listed)).toMatchObject({ state: "delivered", delivery_sequence: 2 });
  });

  it("does not reveal or mutate missing and foreign inbox policies", async () => {
    const inboxId = inboxIdOf(await orgA.createInbox("policy-owner"));
    const missing = notFound;
    for (const id of [inboxId, crypto.randomUUID()]) {
      expect(await orgB.getSenderPolicy(id)).toEqual(missing);
      expect(await orgB.setPolicyMode(id, "any_authenticated")).toEqual(missing);
      expect(await orgB.addAllowlistEntries(id, ["outside.test"])).toEqual(missing);
      expect(await orgB.removeAllowlistEntries(id, ["outside.test"])).toEqual(missing);
    }
    expect(await orgA.setPolicyMode(inboxId, "open" as never)).toEqual(invalidInput);
    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
  });

  it("requires a valid acting user for every policy mutation", async () => {
    const { inboxId } = await provision("policy-actor");
    const invalidContext = { ok: false, error: { code: "invalid_input", message: "invalid provisioning context" } };
    expect(await orgA.as({ actorUserId: undefined as never }).setPolicyMode(inboxId, "any_authenticated")).toEqual(invalidContext);
    expect(await orgA.as({ actorUserId: " " }).addAllowlistEntries(inboxId, ["outside.test"])).toEqual(invalidContext);
    expect(await orgA.addAllowlistEntries(inboxId, ["outside.test"])).toEqual({ ok: true });
    expect(await orgA.as({ actorUserId: 42 as never }).removeAllowlistEntries(inboxId, ["outside.test"])).toEqual(invalidContext);
    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: ["outside.test"] });
  });

  it("pages through quarantine metadata even when the last row of the previous page was released", async () => {
    const { inboxId, to } = await provision("quarantine-listing");
    const older = await acceptAndConsume(to, mime(to, "hidden subject", "hidden body", [
      "From: Untrusted <sender@outside.test>",
      'Content-Disposition: attachment; filename="hidden.txt"',
    ]));
    const newer = await acceptAndConsume(to, authenticatedMime(to, "still hidden", "private text"));
    const first = await orgA.listQuarantine(inboxId, { limit: 1 }) as
      Awaited<ReturnType<ProvisioningEntrypoint["listQuarantine"]>>;
    expect(first).toEqual({
      ok: true,
      messages: [{
        author_mailbox: "sender@outside.test", authentication_verdict: "dmarc_pass",
        quarantine_reason: "not_allowlisted", raw_size: newer.rawSize, received_at: newer.receivedAt, body_dropped: false,
      }],
      nextCursor: expect.anything(),
      usage: { bytes: older.rawSize + newer.rawSize, messages: 2, evictions: 0, stubs: 0 },
    });
    if (!first.ok || !first.nextCursor) throw new Error("expected another page");
    expect(await orgA.addAllowlistEntries(inboxId, ["outside.test"])).toEqual({ ok: true });
    expect(await orgA.listQuarantine(inboxId, { cursor: first.nextCursor, limit: 1 })).toEqual({
      ok: true,
      messages: [{
        author_mailbox: "sender@outside.test", authentication_verdict: null,
        quarantine_reason: "auth_unavailable", raw_size: older.rawSize, received_at: older.receivedAt, body_dropped: false,
      }],
      nextCursor: null,
      usage: { bytes: older.rawSize, messages: 1, evictions: 0, stubs: 0 },
    });

    expect(await orgB.listQuarantine(inboxId, { limit: 1 })).toEqual(notFound);
    expect(await orgB.listQuarantine(crypto.randomUUID())).toEqual(notFound);
    expect(await orgA.listQuarantine(inboxId, { limit: 0 })).toEqual(invalidInput);
  });

  it("releases every authenticated author on a mode switch and keeps the originals on queue replay", async () => {
    const { inboxId, to, inbox } = await provision("policy-mode");
    const authenticated = authenticatedMime(to, "mode change", "same body");
    const unauthenticated = authenticated.slice(authenticated.indexOf("\r\n") + 2);
    const exactDkim = mime(to, "exact DKIM", "another domain", [
      cloudflareAuth(NO_DMARC_AUTH), "From: sender@dmarc-norec.quickcloud.dev",
    ]);
    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
    const first = await acceptAndConsume(to, authenticated);
    const firstId = messageIdFromRawKey(first.r2Key)!;
    const secondId = await storeMail(to, exactDkim);
    const failedId = await storeMail(to, unauthenticated);
    expect(await orgA.as({ actorUserId: "mode-editor" }).setPolicyMode(inboxId, "any_authenticated")).toEqual({ ok: true });
    expect(await orgA.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "any_authenticated", allowlist: [] });

    const released = await inbox.getMessage(firstId);
    expect(released).toMatchObject({
      state: "delivered", delivery_sequence: 1, authentication_verdict: "dmarc_pass",
      release: { policy_change: {
        organization_id: "org-a", actor_user_id: "mode-editor", request_id: expect.any(String), change: { kind: "set_mode", from: "allowlist", to: "any_authenticated" },
      } },
    });
    expect(await inbox.getMessage(secondId)).toMatchObject({
      state: "delivered", delivery_sequence: 2, authentication_verdict: "aligned_no_dmarc", release: released?.release,
    });
    expect(await inbox.getMessage(failedId)).toMatchObject({
      state: "quarantined", quarantine_reason: "auth_unavailable", authentication_verdict: null, delivery_sequence: null, release: null,
    });
    expect((await consume(first)).explicitAcks).toHaveLength(1);
    expect(await inbox.getMessage(firstId)).toEqual(released);
    const laterId = await storeMail(to, authenticated);
    expect(await inbox.getMessage(laterId)).toMatchObject({
      state: "delivered", delivery_sequence: 3, duplicate_of: firstId, release: null,
    });
  });

  it.each([
    { service: "gmail", author: "sender@tipme.to", auth: GMAIL_AUTH },
    { service: "outlook", author: "sender@ua.pt", auth: OUTLOOK_AUTH },
  ])("releases and indexes earlier mail from an allowlisted $service author as new mail", async ({ service, author, auth }) => {
    const { inboxId, to, inbox } = await provision(`policy-${service}`);
    const headers = [cloudflareAuth(auth), `From: Sender <${author}>`];
    const waiting = await acceptAndConsume(to, mime(to, "unlisted", "quarantined kiwi", headers));
    const waitingId = messageIdFromRawKey(waiting.r2Key)!;
    expect(await inbox.getMessage(waitingId)).toMatchObject({
      state: "quarantined",
      quarantine_reason: "not_allowlisted",
      author_mailbox: author,
      authentication_verdict: "dmarc_pass",
      delivery_sequence: null,
    });

    expect(await orgA.addAllowlistEntries(inboxId, ["outside.test"])).toEqual({ ok: true });
    const delivered = await storeMail(to, authenticatedMime(to, "listed", "delivered plum"));
    expect(await searchDelivered(inboxId, "kiwi")).toEqual({ ok: true, hits: [] });

    const beforeRelease = Date.now();
    expect(await orgA.as({ actorUserId: "allowlist-editor" }).addAllowlistEntries(inboxId, [author.toUpperCase()])).toEqual({ ok: true });
    const afterRelease = Date.now();
    const released = await inbox.getMessage(waitingId);
    expect(released).toMatchObject({
      state: "delivered", quarantine_reason: null, author_mailbox: author, authentication_verdict: "dmarc_pass",
      received_at: waiting.receivedAt, delivery_sequence: 2,
      delivered_at: expect.any(Number),
      release: { released_at: released?.delivered_at, policy_change: {
        id: expect.any(Number), organization_id: "org-a", actor_user_id: "allowlist-editor", request_id: expect.any(String),
        changed_at: released?.delivered_at, change: { kind: "add", entries: [author] },
      } },
    });
    expect(released?.delivered_at).toBeGreaterThanOrEqual(beforeRelease);
    expect(released?.delivered_at).toBeLessThanOrEqual(afterRelease);
    expect(await listDelivered(inboxId)).toEqual({
      ok: true, messages: [expect.objectContaining({ id: waitingId }), expect.objectContaining({ id: delivered })],
    });
    expect(await searchDelivered(inboxId, "kiwi")).toEqual({ ok: true, hits: [{ id: waitingId, subject: "unlisted" }] });
    expect(await searchDelivered(inboxId, "plum")).toEqual({ ok: true, hits: [{ id: delivered, subject: "listed" }] });
  });

  it("releases every authenticated author at an allowlisted domain and leaves its subdomain quarantined", async () => {
    const { inboxId, to, inbox } = await provision("policy-release-domain");
    const mail = (local: string, domain: string) => mime(to, "domain release", "hello", [
      cloudflareAuth(`mx.cloudflare.net; dmarc=pass header.from=${domain}`), `From: ${local}@${domain}`,
    ]);
    const first = await storeMail(to, mail("alice", "outside.test"));
    const subdomain = await storeMail(to, mail("alice", "sub.outside.test"));
    const last = await storeMail(to, mail("bob", "outside.test"));

    expect(await orgA.addAllowlistEntries(inboxId, ["@OUTSIDE.TEST"])).toEqual({ ok: true });
    expect(await inbox.getMessage(first)).toMatchObject({ state: "delivered", delivery_sequence: 1 });
    expect(await inbox.getMessage(last)).toMatchObject({ state: "delivered", delivery_sequence: 2 });
    expect(await inbox.getMessage(subdomain)).toMatchObject({ state: "quarantined", quarantine_reason: "not_allowlisted" });
  });

  it("ignores quarantined duplicate candidates at delivery and recomputes the reference on release", async () => {
    const { inboxId, to, inbox } = await provision("policy-duplicate-release");
    const authenticated = authenticatedMime(to, "duplicate", "same body");
    const unauthenticated = authenticated.slice(authenticated.indexOf("\r\n") + 2);
    const failed = await storeMail(to, unauthenticated);

    expect(await orgA.addAllowlistEntries(inboxId, ["outside.test"])).toEqual({ ok: true });
    const delivered = await storeMail(to, authenticated);
    expect(await inbox.getMessage(delivered)).toMatchObject({ state: "delivered", duplicate_of: null });

    expect(await orgA.removeAllowlistEntries(inboxId, ["outside.test"])).toEqual({ ok: true });
    const waiting = await storeMail(to, authenticated);
    expect(await inbox.getMessage(waiting)).toMatchObject({ state: "quarantined", duplicate_of: failed });

    expect(await orgA.addAllowlistEntries(inboxId, ["outside.test"])).toEqual({ ok: true });
    expect(await inbox.getMessage(waiting)).toMatchObject({ state: "delivered", duplicate_of: delivered });
    expect(await inbox.getMessage(failed)).toMatchObject({ state: "quarantined", quarantine_reason: "auth_unavailable" });
  });

  it("records the first Cloudflare authentication and spam score fields, ignoring those below", async () => {
    const { inboxId, to, inbox } = await provision("policy-first-headers");
    expect(await orgA.addAllowlistEntries(inboxId, ["paypal.com"])).toEqual({ ok: true });
    const rawHeaders = SPIKE_0004_FORGED_BLOCK.replace("Spike <test@send.quickcloud.dev>", "Sender <sender@paypal.com>").trimEnd();
    const id = await storeMail(to, mime(to, "first fields", "hello", [rawHeaders]));
    expect(await inbox.getMessage(id)).toMatchObject({
      state: "quarantined", quarantine_reason: "from_domain_mismatch", authentication_verdict: "dmarc_pass",
      author_mailbox: "sender@paypal.com",
      auth_record: {
        dmarc: { result: "pass", policy: "reject", headerFrom: "send.quickcloud.dev" },
        dkim: [{ result: "pass", domain: "send.quickcloud.dev" }, { result: "pass", domain: "cloudflare-smtp.net" }],
        spf: [
          { result: "none", helo: "bg-ji.cloudflare-smtp.net" },
          { result: "pass", mailfrom: "b1@cf-bounce.send.quickcloud.dev" },
        ],
        remoteIp: "104.30.16.98", spamScore: "1",
      },
    });
  });

  it.each([
    { label: "exact-dkim", auth: NO_DMARC_AUTH, domain: "dmarc-norec.quickcloud.dev", delivered: true },
    { label: "exact-spf", auth: OUTLOOK_AUTH.replace("dmarc=pass", "dmarc=none"), domain: "ua.pt", delivered: true },
    { label: "parent-dkim", auth: NO_DMARC_AUTH.replace("header.d=dmarc-norec.quickcloud.dev", "header.d=quickcloud.dev"), domain: "dmarc-norec.quickcloud.dev", delivered: false },
    { label: "subdomain-spf", auth: OUTLOOK_AUTH.replace("dmarc=pass", "dmarc=none").replace("smtp.mailfrom=sender@ua.pt", "smtp.mailfrom=sender@sub.ua.pt"), domain: "ua.pt", delivered: false },
  ])("checks dmarc=none with $label", async ({ label, auth, domain, delivered }) => {
    const { inboxId, to, inbox } = await provision(`policy-${label}`);
    expect(await orgA.addAllowlistEntries(inboxId, [domain])).toEqual({ ok: true });
    const id = await storeMail(to, mime(to, "exact alignment", "hello", [cloudflareAuth(auth), `From: Sender <sender@${domain}>`]));
    expect(await inbox.getMessage(id)).toMatchObject({
      state: delivered ? "delivered" : "quarantined",
      quarantine_reason: delivered ? null : "dmarc_not_pass",
      authentication_verdict: delivered ? "aligned_no_dmarc" : null,
      delivery_sequence: delivered ? 1 : null,
      author_mailbox: `sender@${domain}`,
    });
  });

  it.each([
    { reason: "dmarc_not_pass", auth: "dmarc=temperror header.from=outside.test; dkim=pass header.d=outside.test", from: ["sender@outside.test"] },
    { reason: "from_field_count", auth: "dmarc=pass header.from=outside.test", from: ["sender@outside.test", "other@outside.test"] },
    { reason: "from_mailbox_count", auth: "dmarc=pass header.from=outside.test", from: ["sender@outside.test, other@outside.test"] },
    { reason: "own_domain", auth: "dmarc=pass header.from=client.bnq.pt", from: ["sender@client.bnq.pt"] },
    { reason: "from_domain_mismatch", auth: "dmarc=pass header.from=other.test", from: ["sender@outside.test"] },
  ])("keeps $reason quarantined across a mode switch", async ({ reason, auth, from }) => {
    const { inboxId, to, inbox } = await provision(`policy-${reason.replaceAll("_", "-")}`);
    const headers = [cloudflareAuth(`mx.cloudflare.net; ${auth}`), ...from.map((mailbox) => `From: ${mailbox}`)];
    const raw = mime(to, "quarantined", "hello", headers);
    const before = await storeMail(to, raw);
    expect(await orgA.setPolicyMode(inboxId, "any_authenticated")).toEqual({ ok: true });
    const after = await storeMail(to, raw);
    for (const id of [before, after]) {
      expect(await inbox.getMessage(id)).toMatchObject({ state: "quarantined", quarantine_reason: reason, delivery_sequence: null });
    }
  });

  it("does not use an authentication field in the body", async () => {
    const { inboxId, to, inbox } = await provision("policy-body-auth");
    expect(await orgA.setPolicyMode(inboxId, "any_authenticated")).toEqual({ ok: true });
    const id = await storeMail(to, mime(to, "body auth", cloudflareAuth(GMAIL_AUTH)));
    expect(await inbox.getMessage(id)).toMatchObject({
      state: "quarantined", quarantine_reason: "auth_unavailable", authentication_verdict: null, author_mailbox: "sender@outside.test",
      auth_record: { dkim: [], spf: [] },
    });
  });

  // A real bounce arrives with `MAIL FROM:<>` (#92). If email() threw on it,
  // the sender would retry on `421` forever; if the consumer failed on it, the
  // bounce would end in the dead-letter queue. Both spellings Email Routing
  // might hand us are covered: the empty string and the literal `<>`.
  it("accepts a null sender, empty or <>, and stores or quarantines it", async () => {
    // Its own organization: this file's tests use up orgA's daily inbox creates.
    const org = organization("org-null-sender");
    const inboxId = inboxIdOf(await org.createInbox("null-sender"));
    const to = "null-sender@example.test";
    const inbox = inboxStub(env, inboxId);
    expect(await org.addAllowlistEntries(inboxId, ["outside.test"])).toEqual({ ok: true });
    const bounce = (author: string, auth: string) =>
      mime(to, "Undelivered Mail Returned to Sender", "This is the mail system at host mx.outside.test.", [
        cloudflareAuth(`mx.cloudflare.net; ${auth}`), `From: ${author}`, "Auto-Submitted: auto-replied",
      ]);
    const cases = ["", "<>"].flatMap((envelopeFrom) => [
      { envelopeFrom, raw: bounce("Mail Delivery System <mailer-daemon@outside.test>", "dmarc=pass header.from=outside.test"), state: "delivered" },
      { envelopeFrom, raw: bounce("MAILER-DAEMON <mailer-daemon@elsewhere.test>", "dmarc=none header.from=elsewhere.test"), state: "quarantined" },
    ]);
    for (const { envelopeFrom, raw, state } of cases) {
      const { sent, rejected } = await accept(to, raw, undefined, envelopeFrom);
      expect(rejected).toEqual([]);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ envelopeFrom });
      const result = await consume(sent[0]!);
      expect(result).toMatchObject({ explicitAcks: [expect.any(String)], retryMessages: [] });
      const id = messageIdFromRawKey(sent[0]!.r2Key)!;
      expect(await inbox.getMessage(id)).toMatchObject({ state, envelope_from: envelopeFrom });
    }
    const { results } = await env.CONTROL.prepare("SELECT body FROM dead_letters WHERE json_extract(body, '$.inboxId') = ?")
      .bind(inboxId).all();
    expect(results).toEqual([]);
  });
});
