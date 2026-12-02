import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { inboxStub } from "../src/inbox-do.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { GMAIL_AUTH, NO_DMARC_AUTH, OUTLOOK_AUTH, SPIKE_0004_FORGED_BLOCK } from "./mail-auth-fixtures.ts";
import { acceptAndConsume, authenticatedMime, cloudflareAuth, consume, inboxIdOf, mime } from "./mail-test-helpers.ts";

const provision = async (localPart: string) => {
  const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart }));
  const to = `${localPart}@example.test`;
  return { inboxId, to, inbox: inboxStub(env, inboxId) };
};

const storeMail = async (to: string, raw: string) => messageIdFromRawKey((await acceptAndConsume(to, raw)).r2Key)!;

describe("sender policy at ingestion", () => {
  it("edits the inbox allowlist atomically, without changing already stored mail", async () => {
    const { inboxId, to, inbox } = await provision("policy-allowlist");
    const raw = authenticatedMime(to, "allowlist change", "same body");
    const store = () => storeMail(to, raw);

    const unlisted = await store();
    expect(await env.CLIENT_A.addAllowlistEntries(inboxId, ["sender@outside.test", "*.outside.test"])).toEqual({
      ok: false, error: "invalid allowlist entry",
    });
    expect(await env.CLIENT_A.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
    expect(await env.CLIENT_A.addAllowlistEntries(inboxId, [" SENDER@Outside.Test ", "sender@outside.test", "@MÜNCHEN.DE"])).toEqual({ ok: true });
    expect(await env.CLIENT_A.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: ["sender@outside.test", "xn--mnchen-3ya.de"] });
    expect(await inbox.getMessage(unlisted)).toMatchObject({ state: "quarantined", quarantine_reason: "not_allowlisted" });
    const listed = await store();
    expect(await inbox.getMessage(listed)).toMatchObject({ state: "delivered", delivery_sequence: 1, duplicate_of: null });

    expect(await env.CLIENT_A.removeAllowlistEntries(inboxId, ["SENDER@OUTSIDE.TEST", "not-listed.test"])).toEqual({ ok: true });
    expect(await env.CLIENT_A.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: ["xn--mnchen-3ya.de"] });
    const removed = await store();
    expect(await inbox.getMessage(removed)).toMatchObject({ state: "quarantined", quarantine_reason: "not_allowlisted" });
    expect(await inbox.getMessage(listed)).toMatchObject({ state: "delivered", delivery_sequence: 1 });
  });

  it("does not reveal or mutate missing and foreign inbox policies", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "policy-owner" }));
    const missing = { ok: false, error: "inbox not found" };
    for (const id of [inboxId, crypto.randomUUID()]) {
      expect(await env.CLIENT_B.getSenderPolicy(id)).toEqual(missing);
      expect(await env.CLIENT_B.setPolicyMode(id, "any_authenticated")).toEqual(missing);
      expect(await env.CLIENT_B.addAllowlistEntries(id, ["outside.test"])).toEqual(missing);
      expect(await env.CLIENT_B.removeAllowlistEntries(id, ["outside.test"])).toEqual(missing);
    }
    expect(await env.CLIENT_A.setPolicyMode(inboxId, "open" as never)).toEqual({ ok: false, error: "invalid policy mode" });
    expect(await env.CLIENT_A.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
  });

  it("changes the mode for future ingestion without releasing already quarantined mail", async () => {
    const { inboxId, to, inbox } = await provision("policy-mode");
    const authenticated = authenticatedMime(to, "mode change", "same body");
    const unauthenticated = authenticated.slice(authenticated.indexOf("\r\n") + 2);
    expect(await env.CLIENT_A.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "allowlist", allowlist: [] });
    const first = await acceptAndConsume(to, authenticated);
    expect(await env.CLIENT_A.setPolicyMode(inboxId, "any_authenticated")).toEqual({ ok: true });
    expect(await env.CLIENT_A.getSenderPolicy(inboxId)).toEqual({ ok: true, mode: "any_authenticated", allowlist: [] });

    expect((await consume(first)).explicitAcks).toHaveLength(1);
    expect(await inbox.getMessage(messageIdFromRawKey(first.r2Key)!)).toMatchObject({ state: "quarantined" });
    const secondId = await storeMail(to, authenticated);
    expect(await inbox.getMessage(secondId)).toMatchObject({
      state: "delivered", delivery_sequence: 1, duplicate_of: null,
    });
    const thirdId = await storeMail(to, unauthenticated);
    expect(await inbox.getMessage(thirdId)).toMatchObject({
      state: "quarantined", quarantine_reason: "auth_unavailable", authentication_verdict: null, delivery_sequence: null,
    });
  });

  it.each([
    { service: "gmail", author: "sender@tipme.to", auth: GMAIL_AUTH },
    { service: "outlook", author: "sender@ua.pt", auth: OUTLOOK_AUTH },
  ])("delivers an allowlisted $service author and hides the same unlisted author", async ({ service, author, auth }) => {
    const { inboxId, to, inbox } = await provision(`policy-${service}`);
    const headers = [cloudflareAuth(auth), `From: Sender <${author}>`];
    const quarantined = await storeMail(to, mime(to, "unlisted", "quarantined kiwi", headers));
    expect(await inbox.getMessage(quarantined)).toMatchObject({
      state: "quarantined",
      quarantine_reason: "not_allowlisted",
      author_mailbox: author,
      authentication_verdict: "dmarc_pass",
      delivery_sequence: null,
    });

    expect(await env.CLIENT_A.addAllowlistEntries(inboxId, [author])).toEqual({ ok: true });
    const delivered = await storeMail(to, mime(to, "listed", "delivered plum", headers));
    expect(await inbox.getMessage(delivered)).toMatchObject({
      state: "delivered", quarantine_reason: null, author_mailbox: author, authentication_verdict: "dmarc_pass", delivery_sequence: 1,
    });
    expect(await env.CLIENT_A.listMessages(inboxId)).toEqual({ ok: true, messages: [expect.objectContaining({ id: delivered })] });
    expect(await env.CLIENT_A.searchMessages(inboxId, "kiwi")).toEqual({ ok: true, hits: [] });
    expect(await env.CLIENT_A.searchMessages(inboxId, "plum")).toEqual({ ok: true, hits: [{ id: delivered, subject: "listed" }] });
  });

  it("records the first Cloudflare authentication and spam score fields, ignoring those below", async () => {
    const { inboxId, to, inbox } = await provision("policy-first-headers");
    expect(await env.CLIENT_A.addAllowlistEntries(inboxId, ["paypal.com"])).toEqual({ ok: true });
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
    expect(await env.CLIENT_A.addAllowlistEntries(inboxId, [domain])).toEqual({ ok: true });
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
  ])("quarantines $reason in any_authenticated mode", async ({ reason, auth, from }) => {
    const { inboxId, to, inbox } = await provision(`policy-${reason.replaceAll("_", "-")}`);
    expect(await env.CLIENT_A.setPolicyMode(inboxId, "any_authenticated")).toEqual({ ok: true });
    const headers = [cloudflareAuth(`mx.cloudflare.net; ${auth}`), ...from.map((mailbox) => `From: ${mailbox}`)];
    const id = await storeMail(to, mime(to, "quarantined", "hello", headers));
    expect(await inbox.getMessage(id)).toMatchObject({ state: "quarantined", quarantine_reason: reason, delivery_sequence: null });
  });

  it("does not use an authentication field in the body", async () => {
    const { inboxId, to, inbox } = await provision("policy-body-auth");
    expect(await env.CLIENT_A.setPolicyMode(inboxId, "any_authenticated")).toEqual({ ok: true });
    const id = await storeMail(to, mime(to, "body auth", cloudflareAuth(GMAIL_AUTH)));
    expect(await inbox.getMessage(id)).toMatchObject({
      state: "quarantined", quarantine_reason: "auth_unavailable", authentication_verdict: null, author_mailbox: "sender@outside.test",
      auth_record: { dkim: [], spf: [] },
    });
  });
});
