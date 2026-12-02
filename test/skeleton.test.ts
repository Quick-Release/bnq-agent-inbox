import { createExecutionContext, createMessageBatch, env, getQueueResult, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import type { IngestMessage } from "../src/env.ts";

const mime = (to: string, subject: string, body: string) =>
  [
    "From: Sender <sender@outside.test>",
    `To: ${to}`,
    `Subject: ${subject}`,
    "Date: Wed, 02 Dec 2026 01:00:00 +0000",
    `Message-ID: <${crypto.randomUUID()}@outside.test>`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
    "",
  ].join("\r\n");

const fakeEmail = (to: string, raw: string) => {
  const bytes = new TextEncoder().encode(raw);
  const rejected: string[] = [];
  const message = {
    from: "bounce@outside.test",
    to,
    raw: new Response(bytes).body!,
    rawSize: bytes.length,
    headers: new Headers(),
    setReject: (reason: string) => void rejected.push(reason),
    forward: async () => ({ messageId: "" }),
    reply: async () => ({ messageId: "" }),
  } as unknown as ForwardableEmailMessage;
  return { message, rejected };
};

/** RPC return types lose union narrowing through the stub, so read the id explicitly. */
const inboxIdOf = (created: unknown): string => {
  const r = created as { ok: boolean; inboxId?: string };
  if (!r.ok || !r.inboxId) throw new Error("create failed");
  return r.inboxId;
};

/** Runs email(), then feeds what it enqueued to queue(), as Email Routing and Queues would. */
const deliver = async (to: string, raw: string) => {
  const sent: IngestMessage[] = [];
  const testEnv = { ...env, INGEST: { send: async (m: IngestMessage) => void sent.push(m) } as unknown as Queue<IngestMessage> };
  const { message, rejected } = fakeEmail(to, raw);
  await worker.email(message, testEnv);
  for (const body of sent) {
    const batch = createMessageBatch<IngestMessage>("ingest", [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body }]);
    const ctx = createExecutionContext();
    await worker.queue(batch, env);
    await waitOnExecutionContext(ctx);
    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks.length + result.retryMessages.length).toBe(1);
    if (result.retryMessages.length > 0) return { rejected, retried: true };
  }
  return { rejected, retried: false };
};

describe("walking skeleton (local)", () => {
  it("provisions through the entrypoint with caller identity from props", async () => {
    expect(await env.CLIENT_A.whoAmI()).toEqual({ props: { clientId: "client-a" } });
    const created = await env.CLIENT_A.createInbox({ localPart: "local-one" });
    expect(created.ok).toBe(true);
    const again = await env.CLIENT_B.createInbox({ localPart: "local-one" });
    expect(again).toEqual({ ok: false, error: "address taken" });
  });

  it("stores mail for a provisioned address, with +tag and case normalised, and searches it", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "local-two" }));
    const a = await deliver("local-two@example.test", mime("local-two@example.test", "first", "hello walrus"));
    const b = await deliver("Local-Two+news@example.test", mime("Local-Two+news@example.test", "second", "hello pelican"));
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

  it("flags a redelivered message as a duplicate even when transit headers differ", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_B.createInbox({ localPart: "local-three" }));
    const raw = mime("local-three@example.test", "dup", "same body");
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
      r2Key: `${inboxId}/raw/missing.eml`,
      envelopeFrom: "bounce@outside.test",
      envelopeTo: "local-five@example.test",
      rawSize: 1,
      receivedAt: Date.now(),
    };
    const batch = createMessageBatch<IngestMessage>("ingest", [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body }]);
    const ctx = createExecutionContext();
    await worker.queue(batch, env);
    await waitOnExecutionContext(ctx);
    expect((await getQueueResult(batch, ctx)).retryMessages).toHaveLength(1);
  });

  it("has no test hook: a fail-consumer local part is stored like any other", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "fail-consumer-local" }));
    const { retried } = await deliver("fail-consumer-local@example.test", mime("fail-consumer-local@example.test", "f", "f"));
    expect(retried).toBe(false);
    const list = await env.CLIENT_A.listMessages(inboxId);
    if (!list.ok) throw new Error("list failed");
    expect(list.messages).toHaveLength(1);
  });

  it("stores searchable text for HTML-only mail", async () => {
    const inboxId = inboxIdOf(await env.CLIENT_A.createInbox({ localPart: "local-six" }));
    const raw = mime("local-six@example.test", "html", "<body><p>hello <b>heron</b></p></body>").replace(
      "Content-Type: text/plain",
      "Content-Type: text/html",
    );
    await deliver("local-six@example.test", raw);
    const search = await env.CLIENT_A.searchMessages(inboxId, "heron");
    if (!search.ok) throw new Error("search failed");
    expect(search.hits.map((h) => h.subject)).toEqual(["html"]);
  });
});
