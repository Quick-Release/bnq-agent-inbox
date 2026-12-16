/**
 * Searching delivered mail (spec #36, ticket #41) through the Worker's
 * `fetch`: `GET /v1/inboxes/:inboxId/search` and the MCP `search_messages`
 * tool. Mail is ingested through the real mail handlers.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import * as OpenApi from "effect/http-api/OpenApi";
import { AgentApi } from "../src/agent-api.ts";
import { filtersDigest } from "../src/agent-cursor.ts";
import { inboxStub, RELEVANCE_SNAPSHOT_SECONDS } from "../src/inbox-do.ts";
import { agent, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";
import { deliverRaw, NOT_FOUND, outward, plainMail, readableInbox } from "./agent-mail-helpers.ts";
import { acceptAndConsume } from "./mail-test-helpers.ts";
import { callTool, LANES, mcpFetch, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";

interface Page {
  readonly messages: ReadonlyArray<{ readonly id: string } & Record<string, unknown>>;
  readonly next_cursor: string | null;
}

const search = (token: string, inboxId: string, query: string) =>
  exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/search?${query}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));

const foundIds = async (response: Response) => {
  expect(response.status).toBe(200);
  return ((await response.json()) as Page).messages.map((message) => message.id);
};

describe("searching delivered mail over HTTP", () => {
  it("returns body-free summaries of matching mail, newest delivery first", async () => {
    const { inbox, reader } = await readableInbox();
    const first = await deliverRaw(inbox.address, plainMail(inbox.address, "Quarterly report", "The walrus budget."));
    await deliverRaw(inbox.address, plainMail(inbox.address, "Lunch", "Nothing relevant."));
    const third = await deliverRaw(inbox.address, plainMail(inbox.address, "Walrus sighting", "Seen today."));

    const response = await search(reader.token, inbox.id, "q=walrus&sort=newest");
    expect(response.status).toBe(200);
    const body = await response.json() as Page;
    expect(body.next_cursor).toBeNull();
    expect(body.messages.map((message) => message.id)).toEqual([third, first]);
    expect(body.messages[0]).toMatchObject({
      id: third, delivery_sequence: 3, agent_state: "new", version: 0, attachment_count: 0,
      untrusted: { subject: { value: "Walrus sighting", flags: [] } },
    });
    expect(Object.keys(body.messages[0]!).sort()).toEqual([
      "agent_state", "attachment_count", "auth", "delivered_at", "delivery_sequence", "duplicate_of", "has_risky_attachment",
      "id", "labels", "size", "source", "trust", "unparsed", "untrusted", "version",
    ]);
    expect(Object.keys(body).sort()).toEqual(["messages", "next_cursor"]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=nomatch"))).toEqual([]);
  });
});

describe("query input", () => {
  it("searches punctuation, operators and controls as text, never as FTS5 syntax", async () => {
    const { inbox, reader } = await readableInbox();
    const secret = await deliverRaw(inbox.address, plainMail(inbox.address, "Hello world", "secret plan"));
    const other = await deliverRaw(inbox.address, plainMail(inbox.address, "Subject secret", "nothing here"));

    const hostile = [
      `"`, `""`, `"unbalanced`, `*`, `foo*`, `:`, `subject:secret`, `body : secret`, `{subject body}:secret`, `{}`, `NEAR(a b)`,
      `NEAR(`, `^hello`, `-secret`, `a - b`, `+`, `AND`, `OR`, `NOT`, `a OR`, `hello NOT secret`, `(a OR b)`, `😀`, `👨‍👩‍👧`,
      `\u0000`, `a\u0000b`, `rank:1`, `rowid:1`, `messages_fts:secret`, `*:secret`, `\t\n`, "‮secret", `%`, `\\`,
    ];
    for (const q of hostile) {
      const response = await search(reader.token, inbox.id, `q=${encodeURIComponent(q)}`);
      expect([200, 400], q).toContain(response.status);
      if (response.status === 400) expect(q.trim().replace(/\u0000/g, "")).toBe("");
    }
    // Operators are words: `secret OR nothing` needs all three words, and there is no `or` anywhere.
    expect(await foundIds(await search(reader.token, inbox.id, "q=secret%20OR%20nothing"))).toEqual([]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=NOT%20secret&sort=newest"))).toEqual([]);
    // A column filter typed in `q` is text: `body:` matches nothing, `secret` alone matches both.
    expect(await foundIds(await search(reader.token, inbox.id, "q=subject%3Asecret&sort=newest"))).toEqual([other]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=secret&sort=newest"))).toEqual([other, secret]);
    // A prefix star is not a prefix query.
    expect(await foundIds(await search(reader.token, inbox.id, "q=sec*"))).toEqual([]);
    // Controls split words, as indexing does.
    expect(await foundIds(await search(reader.token, inbox.id, `q=${encodeURIComponent("secret\u0000plan")}`))).toEqual([secret]);
    // Quotes are punctuation: `"secret"` is the word secret.
    expect(await foundIds(await search(reader.token, inbox.id, `q=${encodeURIComponent("\"secret\"")}&sort=newest`)))
      .toEqual([other, secret]);
  });

  it("limits matches to the columns named in `in`", async () => {
    const { inbox, reader } = await readableInbox(["read"], ["outside.test"]);
    const inSubject = await deliverRaw(inbox.address, plainMail(inbox.address, "Pelican news", "x"));
    const inBody = await deliverRaw(inbox.address, plainMail(inbox.address, "Other", "A pelican flew by."));
    const fromPelican = await deliverRaw(inbox.address, plainMail(inbox.address, "Third", "x", { from: "pelican@outside.test" }));

    expect(await foundIds(await search(reader.token, inbox.id, "q=pelican&sort=newest"))).toEqual([fromPelican, inBody, inSubject]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=pelican&in=subject"))).toEqual([inSubject]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=pelican&in=body,subject&sort=newest"))).toEqual([inBody, inSubject]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=pelican&in=from"))).toEqual([fromPelican]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=pelican&in=attachments"))).toEqual([]);
    for (const columns of ["rowid", "subject,", "author_address", "subject;body", ""]) {
      expect((await search(reader.token, inbox.id, `q=pelican&in=${encodeURIComponent(columns)}`)).status, columns).toBe(400);
    }
  });

  it("refuses empty, oversized and over-long queries with an empty 400", async () => {
    const { inbox, reader } = await readableInbox();
    for (const q of ["", "   ", "\u0000", "a".repeat(513), Array.from({ length: 17 }, () => "w").join(" "), "c".repeat(129)]) {
      const response = await search(reader.token, inbox.id, `q=${encodeURIComponent(q)}`);
      expect(response.status, q.slice(0, 20)).toBe(400);
    }
    expect((await search(reader.token, inbox.id, "")).status).toBe(400);
    expect((await search(reader.token, inbox.id, `q=${encodeURIComponent("é".repeat(64))}`)).status).toBe(200);
    expect((await search(reader.token, inbox.id, `q=${encodeURIComponent(Array.from({ length: 16 }, () => "w").join(" "))}`)).status)
      .toBe(200);
  });
});

const page = async (response: Response) => {
  expect(response.status).toBe(200);
  return (await response.json()) as Page;
};

describe("sort orders and paging", () => {
  it("ranks by relevance by default, and by delivery with sort=newest", async () => {
    const { inbox, reader } = await readableInbox();
    const dense = await deliverRaw(inbox.address, plainMail(inbox.address, "Walrus", "walrus walrus walrus"));
    const sparse = await deliverRaw(inbox.address, plainMail(inbox.address, "Minutes",
      "Long minutes of a meeting about budgets, rooms, timetables, a walrus, coffee and many other topics."));

    expect(await foundIds(await search(reader.token, inbox.id, "q=walrus"))).toEqual([dense, sparse]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=walrus&sort=relevance"))).toEqual([dense, sparse]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=walrus&sort=newest"))).toEqual([sparse, dense]);
    expect((await search(reader.token, inbox.id, "q=walrus&sort=oldest")).status).toBe(400);
  });

  it("pages newest-first by delivery sequence; new mail does not shift later pages", async () => {
    const { inbox, reader } = await readableInbox();
    const ids: string[] = [];
    for (const subject of ["Heron one", "Heron two", "Other", "Heron three"]) {
      ids.push(await deliverRaw(inbox.address, plainMail(inbox.address, subject, "x")));
    }
    const first = await page(await search(reader.token, inbox.id, "q=heron&sort=newest&limit=2"));
    expect(first.messages.map((message) => message.id)).toEqual([ids[3], ids[1]]);
    expect(first.next_cursor).toMatch(/^[A-Za-z0-9_-]+$/);

    await deliverRaw(inbox.address, plainMail(inbox.address, "Heron four", "x"));
    const second = await page(await search(reader.token, inbox.id, `q=heron&sort=newest&limit=2&cursor=${first.next_cursor}`));
    expect(second).toEqual({ messages: [expect.objectContaining({ id: ids[0] })], next_cursor: null });
  });

  it("pages relevance results by rank over the mail delivered before the first page", async () => {
    const { inbox, reader } = await readableInbox();
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) {
      ids.push(await deliverRaw(inbox.address, plainMail(inbox.address, `Note ${i}`, `${"ibis ".repeat(i)}${"filler ".repeat(10)}`)));
    }
    const ranked = [...ids].reverse();
    expect(await foundIds(await search(reader.token, inbox.id, "q=ibis&limit=50"))).toEqual(ranked);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const result: Page = await page(await search(reader.token, inbox.id, `q=ibis&limit=2${cursor ? `&cursor=${cursor}` : ""}`));
      seen.push(...result.messages.map((message) => message.id));
      cursor = result.next_cursor;
      // Mail delivered after the first page, even a better match, is not in later pages.
      if (pages++ === 0) await deliverRaw(inbox.address, plainMail(inbox.address, "Late", "ibis ".repeat(20)));
    } while (cursor !== null);
    expect(pages).toBe(3);
    expect(seen).toEqual(ranked);
  });

  it("keeps the first page's relevance order on later pages when other mail moves the scores", async () => {
    const { inbox, reader } = await readableInbox();
    const one = await deliverRaw(inbox.address, plainMail(inbox.address, "First", "alpha hay hay hay"));
    const two = await deliverRaw(inbox.address, plainMail(inbox.address, "Second", `alpha alpha ${"hay ".repeat(16)}`));
    const first = await page(await search(reader.token, inbox.id, "q=alpha&in=body&limit=1"));

    // Unrelated mail changes the index statistics the ranking uses.
    await deliverRaw(inbox.address, plainMail(inbox.address, "Unrelated", "hay ".repeat(100)));
    const second = await page(await search(reader.token, inbox.id, `q=alpha&in=body&limit=1&cursor=${first.next_cursor}`));

    expect([...first.messages, ...second.messages].map((message) => message.id).sort()).toEqual([one, two].sort());
    expect(second.next_cursor).toBeNull();
  });

  it("refuses a relevance cursor once its ranking has expired, as bad_cursor", async () => {
    const { inbox, reader } = await readableInbox();
    for (let i = 0; i < 2; i++) await deliverRaw(inbox.address, plainMail(inbox.address, `Kite ${i}`, "x"));
    const { next_cursor: cursor } = await page(await search(reader.token, inbox.id, "q=kite&limit=1"));
    expect((await search(reader.token, inbox.id, `q=kite&limit=1&cursor=${cursor}`)).status).toBe(200);

    vi.setSystemTime(Date.now() + RELEVANCE_SNAPSHOT_SECONDS * 1000 + 1000);
    try {
      expect(await outward(await search(reader.token, inbox.id, `q=kite&limit=1&cursor=${cursor}`))).toEqual(BAD_CURSOR);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stores no ranking for a relevance search that fits on one page", async () => {
    const { inbox, reader } = await readableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "Lark", "x"));
    expect((await page(await search(reader.token, inbox.id, "q=lark"))).next_cursor).toBeNull();
    const stored = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) =>
      state.storage.sql.exec("SELECT count(*) AS n FROM search_snapshots").one().n);
    expect(stored).toBe(0);
  });

  it("accepts limits from 1 to 50 and refuses others with an empty 400", async () => {
    const { inbox, reader } = await readableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "Egret", "x"));
    await deliverRaw(inbox.address, plainMail(inbox.address, "Egret", "x"));
    expect((await page(await search(reader.token, inbox.id, "q=egret&limit=1"))).messages).toHaveLength(1);
    expect((await search(reader.token, inbox.id, "q=egret&limit=50")).status).toBe(200);
    for (const limit of ["0", "51", "1.5", "x"]) {
      const response = await search(reader.token, inbox.id, `q=egret&limit=${limit}`);
      expect({ limit, status: response.status, body: await response.text() }).toEqual({ limit, status: 400, body: "" });
    }
  });

  it("stops relevance paging at the 200 best matches", { timeout: 120_000 }, async () => {
    const { inbox, reader } = await readableInbox();
    // More mail than the per-inbox ingestion rate allows in a minute.
    const unlimited = { ...env, INBOX_RATE_LIMIT: { limit: async () => ({ success: true }) } };
    for (let batch = 0; batch < 21; batch++) {
      await Promise.all(Array.from({ length: 10 }, (_, i) =>
        acceptAndConsume(inbox.address, plainMail(inbox.address, `Crane ${batch * 10 + i}`, "x"), unlimited)));
    }
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const result: Page = await page(await search(reader.token, inbox.id, `q=crane&limit=50${cursor ? `&cursor=${cursor}` : ""}`));
      for (const message of result.messages) seen.add(message.id);
      cursor = result.next_cursor;
      pages++;
    } while (cursor !== null);
    expect({ pages, seen: seen.size }).toEqual({ pages: 4, seen: 200 });
    // Newest-first is keyset paging and reaches every match.
    let newest = 0;
    cursor = null;
    do {
      const result: Page = await page(await search(reader.token, inbox.id, `q=crane&sort=newest&limit=50${cursor ? `&cursor=${cursor}` : ""}`));
      newest += result.messages.length;
      cursor = result.next_cursor;
    } while (cursor !== null);
    expect(newest).toBe(210);
  });
});

const BAD_CURSOR = { status: 400, type: "application/json", body: '{"_tag":"BadCursor","code":"bad_cursor"}' };

const forged = (json: unknown) => btoa(JSON.stringify(json)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("cursor rejection", () => {
  it("refuses cursors for another inbox, kind, query, columns or sort with 400 bad_cursor", async () => {
    const { org, inbox, reader } = await readableInbox();
    for (let i = 0; i < 3; i++) await deliverRaw(inbox.address, plainMail(inbox.address, `Stork ${i}`, "stork"));
    const other = await newInbox(org);
    ok(await org.setGrant(reader.principalId, other.id, ["read"]));
    for (let i = 0; i < 2; i++) await deliverRaw(other.address, plainMail(other.address, `Stork ${i}`, "stork"));
    const list = await exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inbox.id}/messages?limit=1`, {
      headers: { authorization: `Bearer ${reader.token}`, "cf-connecting-ip": freshIp() },
    }));
    const listCursor = ((await list.json()) as Page).next_cursor!;

    const next = async (inboxId: string, query: string) => (await page(await search(reader.token, inboxId, query))).next_cursor!;
    const ranked = await next(inbox.id, "q=stork&limit=1");
    const newest = await next(inbox.id, "q=stork&sort=newest&limit=1");
    const inSubject = await next(inbox.id, "q=stork&in=subject&limit=1");
    const elsewhere = await next(other.id, "q=stork&limit=1");
    // A valid cursor works with the same query, however its words and columns are spaced and ordered.
    expect((await search(reader.token, inbox.id, `q=stork&cursor=${ranked}`)).status).toBe(200);
    expect((await search(reader.token, inbox.id, `q=%20stork%09&sort=relevance&cursor=${ranked}`)).status).toBe(200);
    expect((await search(reader.token, inbox.id, `q=stork&sort=newest&cursor=${newest}`)).status).toBe(200);
    expect((await search(reader.token, inbox.id, `q=stork&in=subject,subject&cursor=${inSubject}`)).status).toBe(200);

    const refused = [
      `q=stork&cursor=AAAA`,
      `q=stork&cursor=${listCursor}`,
      `q=stork&cursor=${elsewhere}`,
      `q=stork&cursor=${newest}`,
      `q=stork&sort=newest&cursor=${ranked}`,
      `q=crane&cursor=${ranked}`,
      `q=stork&in=body&cursor=${inSubject}`,
      `q=stork&cursor=${inSubject}`,
      `q=stork&in=subject&cursor=${ranked}`,
      // A newest-first position with an offset, a ranked one without.
      `q=stork&sort=newest&cursor=${forged({ v: 1, i: inbox.id, k: "search", s: 2, f: filtersDigest({ q: "stork", sort: "newest" }), o: 1 })}`,
      `q=stork&cursor=${forged({ v: 1, i: inbox.id, k: "search", s: 2, f: filtersDigest({ q: "stork", sort: "relevance" }) })}`,
      `q=stork&cursor=${forged({ v: 1, i: inbox.id, k: "search", s: 2, f: filtersDigest({ q: "stork", sort: "relevance" }), o: -1 })}`,
      // A ranking the inbox never stored.
      `q=stork&cursor=${forged({ v: 1, i: inbox.id, k: "search", s: 0, f: filtersDigest({ q: "stork", sort: "relevance" }), o: 1, r: "unknown" })}`,
    ];
    for (const query of refused) expect({ query, ...await outward(await search(reader.token, inbox.id, query)) })
      .toEqual({ query, ...BAD_CURSOR });
    // A list cursor carrying an offset is refused too.
    const offsetList = forged({ v: 1, i: inbox.id, k: "list", s: 2, f: filtersDigest({}), o: 0 });
    const listResponse = await exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inbox.id}/messages?cursor=${offsetList}`, {
      headers: { authorization: `Bearer ${reader.token}`, "cf-connecting-ip": freshIp() },
    }));
    expect(await outward(listResponse)).toEqual(BAD_CURSOR);
  });
});

describe("authorization and visibility", () => {
  it("answers the same not_found for no grant, another organization's inbox, an unknown and a deleting inbox", async () => {
    const { org, inbox, reader } = await readableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "Visible", "x"));
    const outsider = await agent(org);
    const elsewhere = await newInbox(org);
    ok(await org.setGrant(outsider.principalId, elsewhere.id, ["read", "act"]));
    const foreign = await newInbox(freshOrganization());

    const answers = [
      await search(outsider.token, inbox.id, "q=visible"),
      await search(reader.token, foreign.id, "q=visible"),
      await search(reader.token, crypto.randomUUID(), "q=visible"),
      await search(reader.token, elsewhere.id, "q=visible"),
    ];
    await inboxStub(env, inbox.id).markDeleting();
    answers.push(await search(reader.token, inbox.id, "q=visible"));
    for (const answer of answers) expect(await outward(answer)).toEqual(NOT_FOUND);
  });

  it("finds no quarantined mail; released mail is found as its newest delivery", async () => {
    const { org, inbox, reader } = await readableInbox();
    const direct = await deliverRaw(inbox.address, plainMail(inbox.address, "Osprey direct", "x"));
    const held = await deliverRaw(inbox.address, plainMail(inbox.address, "Osprey held", "x", { from: "late@outside.test" }));
    const after = await deliverRaw(inbox.address, plainMail(inbox.address, "Osprey after", "x"));
    expect(await foundIds(await search(reader.token, inbox.id, "q=osprey&sort=newest"))).toEqual([after, direct]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=held"))).toEqual([]);

    expect(await org.addAllowlistEntries(inbox.id, ["late@outside.test"])).toEqual({ ok: true });
    expect(await foundIds(await search(reader.token, inbox.id, "q=osprey&sort=newest"))).toEqual([held, after, direct]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=held"))).toEqual([held]);
  });

  it("drops removed mail from the index with its message", async () => {
    const { inbox, reader } = await readableInbox();
    const kept = await deliverRaw(inbox.address, plainMail(inbox.address, "Plover kept", "x"));
    const removed = await deliverRaw(inbox.address, plainMail(inbox.address, "Plover removed", "x"));
    // Retention, simulated: the message row goes, and its indexed text with it.
    const indexed = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM messages WHERE id = ?", removed);
      return state.storage.sql.exec("SELECT subject FROM messages_fts").toArray().map(({ subject }) => subject);
    });
    expect(indexed).toEqual(["Plover kept"]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=plover"))).toEqual([kept]);
    expect(await foundIds(await search(reader.token, inbox.id, "q=plover&sort=newest"))).toEqual([kept]);
  });
});

describe("search_messages over MCP", () => {
  it.each(LANES)("returns the same pages as HTTP on the %s lane, in both sort orders", async (lane) => {
    const { inbox, reader } = await readableInbox();
    for (let i = 1; i <= 3; i++) await deliverRaw(inbox.address, plainMail(inbox.address, `Tern ${i}`, "tern ".repeat(i)));

    for (const sort of ["relevance", "newest"] as const) {
      const http = await page(await search(reader.token, inbox.id, `q=tern&in=subject,body&sort=${sort}&limit=2`));
      const first = await toolResult(await mcpFetch(callTool("search_messages",
        { inboxId: inbox.id, q: "tern", in: "subject,body", sort, limit: 2 }, { lane, token: reader.token })));
      // Each ranked first page stores its own ranking, so only its cursor differs.
      expect(first).toEqual(sort === "newest" ? http : { ...http, next_cursor: expect.any(String) });
      const second = await toolResult(await mcpFetch(callTool("search_messages",
        { inboxId: inbox.id, q: "tern", in: "subject,body", sort, limit: 2, cursor: http.next_cursor }, { lane, token: reader.token })));
      expect(second).toEqual(await page(await search(reader.token, inbox.id,
        `q=tern&in=subject,body&sort=${sort}&limit=2&cursor=${http.next_cursor}`)));
    }
  });

  it.each(LANES)("answers not_found and bad_cursor as tool errors on the %s lane", async (lane) => {
    const { inbox, reader } = await readableInbox();
    const foreign = await newInbox(freshOrganization());
    const error = async (args: Record<string, unknown>) => {
      const { result } = await readRpc(await mcpFetch(callTool("search_messages", args, { lane, token: reader.token })));
      return result;
    };
    expect(await error({ inboxId: foreign.id, q: "x" }))
      .toMatchObject({ isError: true, content: [{ type: "text", text: '{"error":"not_found"}' }] });
    expect(await error({ inboxId: inbox.id, q: "x", cursor: "AAAA" }))
      .toMatchObject({ isError: true, content: [{ type: "text", text: '{"error":"bad_cursor"}' }] });
  });
});

describe("read accounting", () => {
  it("counts each successful search once per day, principal and operation on both doors, without body access", async () => {
    const { inbox, reader } = await readableInbox();
    await deliverRaw(inbox.address, plainMail(inbox.address, "Rail", "x"));
    expect((await search(reader.token, inbox.id, "q=rail")).status).toBe(200);
    expect((await search(reader.token, inbox.id, "q=nothing&sort=newest")).status).toBe(200);
    await toolResult(await mcpFetch(callTool("search_messages", { inboxId: inbox.id, q: "rail" }, { token: reader.token })));
    // Refused requests are not counted.
    expect((await search(reader.token, inbox.id, "q=rail&cursor=AAAA")).status).toBe(400);
    expect((await search(reader.token, inbox.id, "q=")).status).toBe(400);

    const persisted = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => ({
      counters: state.storage.sql.exec("SELECT day, principal_id, operation, reads FROM read_counters").toArray(),
      access: state.storage.sql.exec("SELECT * FROM message_access").toArray(),
    }));
    expect(persisted).toEqual({
      counters: [{ day: new Date().toISOString().slice(0, 10), principal_id: reader.principalId, operation: "search_messages", reads: 3 }],
      access: [],
    });
  });
});

describe("published schemas", () => {
  it.each(LANES)("lists search_messages as a read-only tool after get_attachment_info, with its bounds (%s lane)", async (lane) => {
    const { reader } = await readableInbox();
    const { result } = await readRpc(await mcpFetch(rpc("tools/list", {}, { lane, token: reader.token })));
    expect(result.tools.map((tool: { name: string }) => tool.name))
      .toEqual([
        "list_inboxes", "get_inbox", "list_messages", "messages_since", "get_message", "get_attachment_info", "search_messages",
        "list_decisions", "list_feed_subscriptions",
      ]);
    const tool = result.tools.find((candidate: { name: string }) => candidate.name === "search_messages");
    expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(tool.inputSchema).toMatchObject({
      type: "object",
      required: ["inboxId", "q"],
      properties: {
        q: { type: "string" },
        in: { type: "string" },
        sort: { enum: ["relevance", "newest"] },
        cursor: { type: "string" },
        limit: { minimum: 1, maximum: 50 },
      },
    });
    expect(tool.outputSchema).toMatchObject({ type: "object", required: ["messages", "next_cursor"] });
  });

  it("documents the HTTP endpoint with its parameters and 400 bad_cursor", () => {
    const spec = OpenApi.fromApi(AgentApi) as unknown as { paths: Record<string, { get: Record<string, any> }> };
    const operation = spec.paths["/v1/inboxes/{inboxId}/search"]!.get;
    expect(operation["parameters"].map((parameter: { name: string; in: string }) => `${parameter.in}:${parameter.name}`).sort())
      .toEqual(["path:inboxId", "query:cursor", "query:in", "query:limit", "query:q", "query:sort"]);
    expect(Object.keys(operation["responses"]).sort()).toEqual(["200", "400", "401", "404", "429"]);
    expect(JSON.stringify(operation["responses"]["400"])).toContain("BadCursor");
  });
});
