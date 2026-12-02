import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import type { IngestMessage } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { accept, authenticatedMime, captureEnqueuedMail, cloudflareAuth, consume, createAllowlistedInbox, deliver, fakeEmail, inboxIdOf, mime } from "./mail-test-helpers.ts";

describe("walking skeleton (local)", () => {
  it("loads the ingestion limits from the Worker configuration", () => {
    expect(env.INGESTION_LIMITS).toEqual({
      sizeCapBytes: 15 * 1024 * 1024,
      rateLimit: { requests: 60, periodSeconds: 60 },
      storageQuota: { bytes: 1024 ** 3, messages: 50_000 },
      quarantineBudget: { bytes: 100 * 1024 * 1024, messages: 2_000 },
      quarantineExpirySeconds: 30 * 24 * 60 * 60,
    });
  });

  it("provisions through the entrypoint with caller identity from props", async () => {
    expect(await env.CLIENT_A.whoAmI()).toEqual({ props: { clientId: "client-a" } });
    const created = await env.CLIENT_A.createInbox({ localPart: "local-one" });
    expect(created.ok).toBe(true);
    const again = await env.CLIENT_B.createInbox({ localPart: "local-one" });
    expect(again).toEqual({ ok: false, error: "address taken" });
  });

  it("stores raw MIME under UUIDv7 message prefixes ordered by acceptance", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "ordered-ids" }));
    const to = "ordered-ids@example.test";
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const ids: string[] = [];
    try {
      for (const [subject, receivedAt] of [["first", now], ["second", now], ["third", now + 1]] as const) {
        clock.mockReturnValue(receivedAt);
        const raw = mime(to, subject, "hello");
        const { sent, rejected } = await accept(to, raw);
        expect(rejected).toEqual([]);
        expect(sent).toHaveLength(1);
        const key = sent[0]!.r2Key;
        const id = messageIdFromRawKey(key)!;
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(Number.parseInt(id.slice(0, 13).replace("-", ""), 16)).toBe(receivedAt);
        expect(key).toBe(`${inboxId}/${id}/raw.eml`);
        expect(await (await env.MAIL.get(key))?.text()).toBe(raw);
        ids.push(id);
      }
    } finally {
      clock.mockRestore();
    }
    expect(new Set(ids).size).toBe(3);
    expect(ids).toEqual([...ids].sort());
  });

  it("reads message metadata and assigns sequence numbers in delivery order", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "delivery-order");
    const inbox = inboxStub(env, inboxId);
    const to = "Delivery-Order+news@example.test";
    const subject = "=?UTF-8?Q?Ol=C3=A1?=";
    const messageId = "<sequence@outside.test>";
    const raw = [
      cloudflareAuth("mx.cloudflare.net; dmarc=pass header.from=outside.test"),
      "From: Sender <sender@outside.test>",
      "To: recipient@outside.test",
      `Subject: ${subject}`,
      `Message-ID: ${messageId}`,
      "",
      "Olá!",
      "",
    ].join("\r\n");
    const first = (await accept(to, raw)).sent[0]!;
    const second = (await accept(to, raw)).sent[0]!;
    const firstId = messageIdFromRawKey(first.r2Key)!;
    const secondId = messageIdFromRawKey(second.r2Key)!;

    expect(await inbox.getMessage(firstId)).toBeNull();
    expect((await consume(second)).explicitAcks).toHaveLength(1);
    expect((await consume(first)).explicitAcks).toHaveLength(1);

    expect(await inbox.getMessage(secondId)).toMatchObject({
      id: secondId,
      r2_key: second.r2Key,
      envelope_from: "bounce@outside.test",
      envelope_to: to,
      from_header: "Sender <sender@outside.test>",
      subject,
      message_id: messageId,
      raw_size: new TextEncoder().encode(raw).length,
      received_at: second.receivedAt,
      delivery_sequence: 1,
      duplicate_of: null,
    });
    expect(await inbox.getMessage(firstId)).toMatchObject({
      received_at: first.receivedAt,
      delivery_sequence: 2,
      duplicate_of: secondId,
    });
  });

  it("acknowledges a replayed queue pointer without storing or indexing the message twice", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "queue-replay");
    const inbox = inboxStub(env, inboxId);
    const to = "queue-replay@example.test";
    const pointer = (await accept(to, authenticatedMime(to, "replayed message", "hello kestrel"))).sent[0]!;
    const id = messageIdFromRawKey(pointer.r2Key)!;

    expect((await consume(pointer)).explicitAcks).toHaveLength(1);
    expect((await consume(pointer)).explicitAcks).toHaveLength(1);
    expect(await inbox.getMessage(id)).toMatchObject({ delivery_sequence: 1, duplicate_of: null });

    const next = (await accept(to, authenticatedMime(to, "next message", "hello heron"))).sent[0]!;
    const nextId = messageIdFromRawKey(next.r2Key)!;
    expect((await consume(next)).explicitAcks).toHaveLength(1);
    expect(await inbox.getMessage(nextId)).toMatchObject({ delivery_sequence: 2 });
    const list = await env.CLIENT_A.listMessages(inboxId);
    if (!list.ok) throw new Error("list failed");
    expect(list.messages.map((message) => message.id).sort()).toEqual([id, nextId].sort());
    expect(await env.CLIENT_A.searchMessages(inboxId, "kestrel")).toEqual({
      ok: true,
      hits: [{ id, subject: "replayed message" }],
    });
  });

  it("stores mail for a provisioned address, with +tag and case normalised, and searches it", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "local-two");
    const a = await deliver("local-two@example.test", authenticatedMime("local-two@example.test", "first", "hello walrus"));
    const b = await deliver("Local-Two+news@example.test", authenticatedMime("Local-Two+news@example.test", "second", "hello pelican"));
    expect(a.rejected).toEqual([]);
    expect(b.rejected).toEqual([]);
    const list = await env.CLIENT_A.listMessages(inboxId);
    if (!list.ok) throw new Error("list failed");
    expect(list.messages.map((m) => m.subject).sort()).toEqual(["first", "second"]);
    const search = await env.CLIENT_A.searchMessages(inboxId, "pelican");
    if (!search.ok) throw new Error("search failed");
    expect(search.hits.map((h) => h.subject)).toEqual(["second"]);
  });

  it("rejects unknown addresses with one generic reason", async () => {
    const { rejected } = await deliver("nobody@example.test", mime("nobody@example.test", "x", "y"));
    expect(rejected).toEqual(["Address not accepted"]);
  });

  it("rejects mail over the configured size cap with the same reason for known and unknown addresses", async () => {
    expect((await env.CLIENT_A.createInbox({ localPart: "size-cap" })).ok).toBe(true);
    const raw = mime("size-cap@example.test", "too large", "hello");
    const { sent, testEnv } = captureEnqueuedMail();
    const limits = { ...env.INGESTION_LIMITS, sizeCapBytes: new TextEncoder().encode(raw).length - 1 };
    const storedBefore = (await env.MAIL.list()).objects.map((object) => object.key);

    for (const to of ["size-cap@example.test", "unknown-size-cap@example.test"]) {
      const { message, rejected } = fakeEmail(to, raw);
      await worker.email(message, { ...testEnv, INGESTION_LIMITS: limits });
      expect(rejected).toEqual(["Message too large"]);
    }
    expect(sent).toEqual([]);
    expect((await env.MAIL.list()).objects.map((object) => object.key)).toEqual(storedBefore);
  });

  it("stores and enqueues mail exactly at the configured size cap", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "at-size-cap" }));
    const to = "at-size-cap@example.test";
    const raw = mime(to, "at size cap", "Olá!");
    const { message, rejected } = fakeEmail(to, raw);
    const { sent, testEnv } = captureEnqueuedMail();
    const limits = { ...env.INGESTION_LIMITS, sizeCapBytes: message.rawSize };

    await worker.email(message, { ...testEnv, INGESTION_LIMITS: limits });

    expect(rejected).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ inboxId, rawSize: message.rawSize });
    expect(await (await env.MAIL.get(sent[0]!.r2Key))?.text()).toBe(raw);
  });

  it("defers mail for a rate-limited inbox while a different inbox still accepts mail", async () => {
    const limitedInboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "rate-limited" }));
    const otherInboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "rate-other" }));
    const { sent, testEnv } = captureEnqueuedMail();
    const emailEnv = {
      ...testEnv,
      INBOX_RATE_LIMIT: { limit: async ({ key }) => ({ success: key !== limitedInboxId }) } satisfies RateLimit,
    };

    const limitedTo = "Rate-Limited+news@example.test";
    const limited = fakeEmail(limitedTo, mime(limitedTo, "deferred", "hello"));
    await expect(worker.email(limited.message, emailEnv)).rejects.toThrow();
    expect(limited.rejected).toEqual([]);
    expect(sent).toEqual([]);
    expect((await env.MAIL.list({ prefix: `${limitedInboxId}/` })).objects).toEqual([]);

    const otherTo = "rate-other@example.test";
    const other = fakeEmail(otherTo, mime(otherTo, "accepted", "hello"));
    await worker.email(other.message, emailEnv);
    expect(other.rejected).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ inboxId: otherInboxId });
  });

  it("flags a redelivered message as a duplicate even when transit headers differ", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_B, "local-three");
    const raw = authenticatedMime("local-three@example.test", "dup", "same body");
    await deliver("local-three@example.test", "Received: from a.test by mx1\r\n" + raw);
    await deliver("local-three@example.test", "Received: from b.test by mx2\r\nReceived-SPF: pass\r\n" + raw);
    const list = await env.CLIENT_B.listMessages(inboxId);
    if (!list.ok) throw new Error("list failed");
    expect(list.messages).toHaveLength(2);
    expect(list.messages.filter((m) => m.duplicate_of !== null)).toHaveLength(1);
  });

  it("refuses another client's inbox", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "local-four" }));
    expect(await env.CLIENT_B.listMessages(inboxId)).toEqual({ ok: false, error: "inbox not found" });
  });

  it("retries when the consumer fails (raw message missing from R2)", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "local-five" }));
    const body: IngestMessage = {
      inboxId,
      localPart: "local-five",
      r2Key: `${inboxId}/019ad968-0000-7000-8000-000000000001/raw.eml`,
      envelopeFrom: "bounce@outside.test",
      envelopeTo: "local-five@example.test",
      rawSize: 1,
      receivedAt: Date.now(),
    };
    expect((await consume(body)).retryMessages).toHaveLength(1);
  });

  it("has no test hook: a fail-consumer local part is stored like any other", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "fail-consumer-local");
    const { retried } = await deliver("fail-consumer-local@example.test", authenticatedMime("fail-consumer-local@example.test", "f", "f"));
    expect(retried).toBe(false);
    const list = await env.CLIENT_A.listMessages(inboxId);
    if (!list.ok) throw new Error("list failed");
    expect(list.messages).toHaveLength(1);
  });

  it("stores searchable text for HTML-only mail", async () => {
    const inboxId = await createAllowlistedInbox(env.CLIENT_A, "local-six");
    const raw = authenticatedMime("local-six@example.test", "html", "<body><p>hello <b>heron</b></p></body>").replace(
      "Content-Type: text/plain",
      "Content-Type: text/html",
    );
    await deliver("local-six@example.test", raw);
    const search = await env.CLIENT_A.searchMessages(inboxId, "heron");
    if (!search.ok) throw new Error("search failed");
    expect(search.hits.map((h) => h.subject)).toEqual(["html"]);
  });
});
