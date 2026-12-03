// Question 5: mail in flight when an inbox is paused, resumed after more than a week.
import { createScheduledController, env } from "cloudflare:test";
import { expect, it } from "vitest";
import type { Env } from "../../src/env.ts";
import { inboxStub } from "../../src/inbox-do.ts";
import worker from "../../src/index.ts";
import { inboxPrefix, messageIdFromPrefix, messageIdFromRawKey, rawKey } from "../../src/mail-keys.ts";
import { decodeRawMailMetadata } from "../../src/mail-storage.ts";
import { accept, authenticatedMime, captureEnqueuedMail, consume, createAllowlistedInbox } from "../../test/mail-test-helpers.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const sweep = (t: number, e: Env) => worker.scheduled(createScheduledController({ cron: "*/15 * * * *", scheduledTime: t }), e);
const setStatus = (inboxId: string, status: string) =>
  env.CONTROL.prepare("UPDATE inboxes SET status = ? WHERE id = ?").bind(status, inboxId).run();

/** Probe of a resume-time catch-up: the whole prefix, no lower time bound. */
const catchUp = async (e: Env, inboxId: string) => {
  const prefix = inboxPrefix(inboxId);
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await e.MAIL.list({ prefix, delimiter: "/", cursor });
    for (const p of page.delimitedPrefixes) {
      const id = messageIdFromPrefix(inboxId, p);
      if (id) ids.push(id);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const missing = ids.length ? await inboxStub(e, inboxId).missingMessages(ids) : [];
  for (const id of missing) {
    const key = rawKey(inboxId, id);
    const object = (await e.MAIL.head(key))!;
    const metadata = decodeRawMailMetadata(object.customMetadata, e.MAIL_DOMAIN)!;
    await e.INGEST.send({ ...metadata, inboxId, r2Key: key, rawSize: object.size });
  }
  return { listed: ids.length, missing: missing.length };
};

it("loses in-flight mail after a pause longer than the sweep window, unless resume catches up", async () => {
  const inboxId = await createAllowlistedInbox(env.CLIENT_A, "paused-long");
  const to = "paused-long@example.test";
  const { sent: [pointer] } = await accept(to, authenticatedMime(to, "In flight", "hello"));
  const id = messageIdFromRawKey(pointer!.r2Key)!;
  await setStatus(inboxId, "paused");
  // The consumer acks without storing while paused (ADR 0005).
  await consume(pointer!);
  const inbox = inboxStub(env, inboxId);
  expect(await inbox.getMessage(id)).toBeNull();

  const uploaded = (await env.MAIL.head(pointer!.r2Key))!.uploaded.getTime();
  const { sent, testEnv } = captureEnqueuedMail();
  const mine = () => sent.filter((p) => p.inboxId === inboxId);

  await sweep(uploaded + 2 * HOUR, testEnv);
  expect(mine()).toEqual([]); // paused: not swept
  await setStatus(inboxId, "active");
  await sweep(uploaded + 8 * DAY, testEnv);
  expect(mine()).toEqual([]); // resumed after 8 days: outside the 7-day window, never swept

  const result = await catchUp(testEnv, inboxId);
  expect(result).toEqual({ listed: 1, missing: 1 });
  expect(mine()).toHaveLength(1);
  await consume(mine()[0]!);
  expect(await inbox.getMessage(id)).toMatchObject({ id, delivery_sequence: 1 });
  // A second catch-up finds nothing to do.
  expect(await catchUp(testEnv, inboxId)).toEqual({ listed: 1, missing: 0 });
});
