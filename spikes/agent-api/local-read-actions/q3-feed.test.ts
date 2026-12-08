// Question 3 (R7-L4): the delivery feed under concurrency. Parallel `ingest`
// (delivered and quarantined), releases through `changeAllowlist`, and feed
// readers polling all the while, on the product InboxDO.
import { env as testEnv } from "cloudflare:test";
import { expect, it } from "vitest";
import type { IngestInput } from "../../../src/inbox-do.ts";
import type { ProbeEnv } from "./env.d.ts";
import type { FeedPage } from "./feed-do.ts";

const env = testEnv as unknown as ProbeEnv;
const limits = { storageQuota: env.INGESTION_LIMITS.storageQuota, quarantineBudget: env.INGESTION_LIMITS.quarantineBudget };
const actor = { organizationId: "org", actorUserId: "user", requestId: "req" };

const input = (n: number, domain: string): IngestInput => {
  const id = `msg-${n.toString().padStart(5, "0")}-${crypto.randomUUID()}`;
  return {
    id,
    r2Key: `inbox/x/${id}/raw`,
    envelopeFrom: `bounce@${domain}`,
    envelopeTo: "agent@example.test",
    headers: {
      from_header: `Sender <s${n}@${domain}>`, to_header: "agent@example.test", cc_header: null, reply_to: null,
      subject: `message ${n}`, date_header: null, message_id: `<${id}@${domain}>`, in_reply_to: null, references_header: null,
      auto_submitted: null, list_id: null, content_type: "text/plain",
    },
    headersTruncated: [],
    fromFields: [`Sender <s${n}@${domain}>`],
    auth: {
      ok: true,
      results: {
        authservId: "mx.cloudflare.net", version: 1, dmarc: { result: "pass", headerFrom: domain }, headerFrom: domain,
        dkim: [], spf: [], remoteIp: undefined, arc: undefined, ignored: [],
      },
    } as unknown as IngestInput["auth"],
    spamScore: undefined,
    rawSize: 1000,
    receivedAt: Date.now(),
    dupKey: crypto.randomUUID(),
    bodyText: `body ${n}`,
    textSource: "text/plain",
    textTruncated: false,
    unparsedCode: null,
    attachments: [],
  };
};

/** Polls until told to stop and then caught up; records every page. */
const poller = (read: (after: number) => Promise<FeedPage>, stop: () => boolean) => {
  const seen: Array<{ id: string; seq: number }> = [];
  const pages: number[] = [];
  /** Pages answered while writes were still in flight, and the items they carried. */
  const during = { pages: 0, items: 0 };
  const heads = new Set<number>();
  const run = async () => {
    let cursor = 0;
    for (;;) {
      const stopping = stop();
      const page = await read(cursor);
      pages.push(page.items.length);
      heads.add(page.head);
      if (!stop()) {
        during.pages++;
        during.items += page.items.length;
      }
      // Within a page and across pages, sequences must strictly increase.
      for (const item of page.items) {
        if (item.seq <= cursor) throw new Error(`sequence went back: ${item.seq} after ${cursor}`);
        cursor = item.seq;
        seen.push(item);
      }
      if (page.cursor !== cursor) throw new Error("page cursor is not the last item");
      if (stopping && !page.hasMore) return;
      if (!page.hasMore) await new Promise((r) => setTimeout(r, 1));
    }
  };
  return { seen, pages, during, heads, run };
};

it.each([
  { name: "transaction read", plain: false },
  { name: "single-statement read", plain: true },
])("feed pages equal the delivered set, no gaps, no repeats ($name)", async ({ plain }) => {
  const stub = env.FEED_INBOX.getByName(crypto.randomUUID());
  await stub.initialise();
  await stub.changeAllowlist("add", ["allowed.test"], actor, limits.storageQuota);

  const HELD = ["held1.test", "held2.test", "held3.test", "held4.test"];
  const TOTAL = 600;
  let writing = true;
  const readers = [5, 7, 13].map((limit) =>
    poller((after) => (plain ? stub.feedPlain(after, limit) : stub.feed(after, limit)), () => !writing));
  const readerRuns = readers.map((r) => r.run());

  // Ingests in parallel waves of 50; a release lands in the middle of waves 2–5.
  const ingests: Promise<unknown>[] = [];
  // Whole-feed snapshots issued between the ingests of a wave, so they queue behind and ahead of writes.
  const snapshots: Promise<FeedPage>[] = [];
  const releases: Promise<unknown>[] = [];
  for (let wave = 0; wave < TOTAL / 50; wave++) {
    for (let i = 0; i < 50; i++) {
      const n = wave * 50 + i;
      const domain = n % 3 === 0 ? "allowed.test" : HELD[n % HELD.length]!;
      ingests.push(stub.ingest(input(n, domain), limits));
      if (i % 5 === 4) snapshots.push(plain ? stub.feedPlain(0, 10_000) : stub.feed(0, 10_000));
      if (i === 25 && wave >= 2 && wave < 2 + HELD.length) {
        releases.push(stub.changeAllowlist("add", [HELD[wave - 2]!], actor, limits.storageQuota));
      }
    }
    await new Promise((r) => setTimeout(r, 2));
  }
  await Promise.all([...ingests, ...releases]);
  writing = false;
  await Promise.all(readerRuns);

  const { rows, counter } = await stub.delivered();
  const status = await stub.status();
  const deliveredIds = rows.map((r) => r.id);
  // Every message ended up delivered: directly, or released when its domain was added.
  expect(rows.length).toBe(TOTAL);
  expect(status.quarantine.messages).toBe(0);
  // Sequences are 1..N with no holes, and the counter agrees.
  expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: TOTAL }, (_, i) => i + 1));
  expect(counter).toBe(TOTAL);
  // Every snapshot is an exact prefix of the final order, and its length is the counter it saw:
  // no sequence was ever visible ahead of a smaller one, and none was taken but not yet visible.
  const snaps = await Promise.all(snapshots);
  for (const snap of snaps) {
    expect(snap.items.map((x) => x.id)).toEqual(deliveredIds.slice(0, snap.items.length));
    expect(snap.items.length).toBe(snap.head);
  }
  const snapshotLengths = new Set(snaps.map((x) => x.items.length));
  expect(snapshotLengths.size).toBeGreaterThan(50);
  // The readers really ran alongside the writes: they saw the head at many points below the end.
  for (const reader of readers) expect([...reader.heads].filter((h) => h < TOTAL).length).toBeGreaterThan(10);
  for (const reader of readers) {
    const ids = reader.seen.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length); // no repeats
    expect(ids).toEqual(deliveredIds); // same set, in delivery order: no gaps
  }
  const released = rows.filter((r) => Number(r.id.slice(4, 9)) % 3 !== 0).length;
  console.log("feed", JSON.stringify({
    plain, total: TOTAL, released, counter,
    pagesPerReader: readers.map((r) => r.pages.length),
    emptyPagesPerReader: readers.map((r) => r.pages.filter((n) => n === 0).length),
    snapshots: snaps.length, distinctSnapshotLengths: snapshotLengths.size,
    distinctHeadsBelowEnd: readers.map((r) => [...r.heads].filter((h) => h < TOTAL).length),
  }));
});
