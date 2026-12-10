import { createExecutionContext, createMessageBatch, env, getQueueResult, waitOnExecutionContext } from "cloudflare:test";
import { expect } from "vitest";
import type { Env, IngestionLimits, IngestMessage } from "../src/env.ts";
import worker from "../src/index.ts";
import type { TestOrganization } from "./provisioning-test-helpers.ts";

const OUTSIDE_FROM = "From: Sender <sender@outside.test>";
export const cloudflareAuth = (results: string): string => `Authentication-Results: ${results}`;
const OUTSIDE_AUTH = cloudflareAuth("mx.cloudflare.net; dmarc=pass header.from=outside.test");

export const mime = (to: string, subject: string, body: string, headers: ReadonlyArray<string> = [OUTSIDE_FROM]) =>
  [
    ...headers,
    `To: ${to}`,
    `Subject: ${subject}`,
    "Date: Wed, 02 Dec 2026 01:00:00 +0000",
    `Message-ID: <${crypto.randomUUID()}@outside.test>`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
    "",
  ].join("\r\n");

export const authenticatedMime = (to: string, subject: string, body: string) =>
  mime(to, subject, body, [OUTSIDE_AUTH, OUTSIDE_FROM]);

export const createAllowlistedInbox = async (client: TestOrganization, localPart: string) => {
  const inboxId = inboxIdOf(await client.createInbox(localPart));
  expect(await client.addAllowlistEntries(inboxId, ["sender@outside.test"])).toEqual({ ok: true });
  return inboxId;
};

/** The envelope sender (`MAIL FROM`) every test mail uses unless it names its own. */
const OUTSIDE_ENVELOPE_FROM = "bounce@outside.test";

export const fakeEmail = (to: string, raw: string, from: string = OUTSIDE_ENVELOPE_FROM) => {
  const bytes = new TextEncoder().encode(raw);
  const rejected: string[] = [];
  const message = {
    from,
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

/** Turns the hold switch on or off, as the runbook's `wrangler d1 execute` does (docs/runbooks/hold-mail.md). */
export const setHoldMail = (on: boolean) =>
  env.CONTROL.prepare("UPDATE service_settings SET hold_mail = ? WHERE id = 1").bind(on ? 1 : 0).run();

/** RPC return types lose union narrowing through the stub, so read the id explicitly. */
export const inboxIdOf = (created: unknown): string => {
  const r = created as { ok: boolean; inbox?: { inboxId?: string } };
  if (!r.ok || !r.inbox?.inboxId) throw new Error(`create failed: ${JSON.stringify(created)}`);
  return r.inbox.inboxId;
};

export const captureEnqueuedMail = (base: Env = env) => {
  const sent: IngestMessage[] = [];
  const testEnv = { ...base, INGEST: { send: async (m: IngestMessage) => void sent.push(m) } as unknown as Queue<IngestMessage> };
  return { sent, testEnv };
};

export const accept = async (to: string, raw: string, base?: Env, from?: string) => {
  const { sent, testEnv } = captureEnqueuedMail(base);
  const { message, rejected } = fakeEmail(to, raw, from);
  await worker.email(message, testEnv);
  return { sent, rejected };
};

export const consume = async (body: IngestMessage, testEnv: Env = env) => {
  const batch = createMessageBatch<IngestMessage>("ingest", [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body }]);
  const ctx = createExecutionContext();
  await worker.queue(batch, testEnv);
  await waitOnExecutionContext(ctx);
  return getQueueResult(batch, ctx);
};

export const acceptAndConsume = async (to: string, raw: string, testEnv?: Env) => {
  const { sent, rejected } = await accept(to, raw, testEnv);
  expect(rejected).toEqual([]);
  expect(sent).toHaveLength(1);
  const pointer = sent[0]!;
  expect((await consume(pointer, testEnv)).explicitAcks).toHaveLength(1);
  return pointer;
};

/** Runs email(), then feeds what it enqueued to queue(), as Email Routing and Queues would. */
export const deliver = async (to: string, raw: string) => {
  const { sent, rejected } = await accept(to, raw);
  for (const body of sent) {
    const result = await consume(body);
    expect(result.explicitAcks.length + result.retryMessages.length).toBe(1);
    if (result.retryMessages.length > 0) return { rejected, retried: true };
  }
  return { rejected, retried: false };
};

export const withBudget = (base: Env, quarantineBudget: IngestionLimits["quarantineBudget"]): Env => ({
  ...base,
  INGESTION_LIMITS: { ...base.INGESTION_LIMITS, quarantineBudget },
});

export const mailWithAttachment = (to: string, subject: string, author: string, dmarc: "pass" | "fail") =>
  mime(to, subject, [
    "--b", "Content-Type: text/plain", "", "Message body.",
    "--b", 'Content-Type: application/pdf', 'Content-Disposition: attachment; filename="invoice.pdf"',
    "Content-Transfer-Encoding: base64", "", "eA==", "--b--",
  ].join("\r\n"), [
    cloudflareAuth(`mx.cloudflare.net; dmarc=${dmarc} header.from=outside.test`), `From: ${author}`,
  ]).replace("Content-Type: text/plain; charset=utf-8", 'Content-Type: multipart/mixed; boundary="b"');
export const withQuota = (base: Env, storageQuota: IngestionLimits["storageQuota"]): Env => ({
  ...base,
  INGESTION_LIMITS: { ...base.INGESTION_LIMITS, storageQuota },
});
