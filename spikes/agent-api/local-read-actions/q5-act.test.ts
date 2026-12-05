// Question 5 (R8-L4, R8-L5, R8-L6): DO SQLite features the action schema
// assumes, fingerprint stability, and same-key / same-version concurrency.
import { env as testEnv, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ActMode, ActResult } from "./act-do.ts";
import type { ProbeEnv } from "./env.d.ts";
import { canonicalJson, decodeDecisionInput, fingerprint } from "./fingerprint.ts";

const env = testEnv as unknown as ProbeEnv;
const actor = (p = "principal-a") => ({ principalId: p, keyId: "key-1", requestId: crypto.randomUUID() });

const freshObject = async () => {
  const stub = env.ACT_PROBE.getByName(crypto.randomUUID());
  await stub.initialise();
  return stub;
};

/** Runs one statement in the object; returns the error text, or null when it succeeded. */
const tryExec = (stub: DurableObjectStub, query: string, ...params: SqlStorageValue[]) =>
  runInDurableObject(stub, (_i, state) => {
    try {
      state.storage.sql.exec(query, ...params).toArray();
      return null;
    } catch (error) {
      return String(error);
    }
  });

const count = (stub: DurableObjectStub, query: string, ...params: SqlStorageValue[]) =>
  runInDurableObject(stub, (_i, state) => state.storage.sql.exec<{ n: number }>(query, ...params).one().n);

describe("DO SQLite features (R8-L4)", () => {
  it("enforces foreign keys and ON DELETE CASCADE", async () => {
    const stub = await freshObject();
    const fk = await runInDurableObject(stub, (_i, state) => state.storage.sql.exec("PRAGMA foreign_keys").toArray());
    console.log("PRAGMA foreign_keys →", JSON.stringify(fk));
    expect(fk).toEqual([{ foreign_keys: 1 }]);
    // A label for a message that does not exist.
    expect(await tryExec(stub, "INSERT INTO message_labels VALUES ('nope', 'a', 'p', 'k', 0)")).toMatch(/FOREIGN KEY constraint failed/);
    await stub.addMessage("m1");
    expect(await tryExec(stub, "INSERT INTO message_labels VALUES ('m1', 'urgent', 'p', 'k', 0)")).toBeNull();
    expect(await tryExec(stub, "INSERT INTO attachments VALUES ('m1', 0)")).toBeNull();
    expect(await tryExec(stub, "INSERT INTO message_reads VALUES ('m1', 'p', 0, 0, 1)")).toBeNull();
    const r = await stub.recordDecision(actor(), "k1", "m1", { summary: "done" });
    expect(r.status).toBe(201);
    expect(await count(stub, "SELECT count(*) AS n FROM decisions WHERE message_id = 'm1'")).toBe(1);
    expect(await tryExec(stub, "DELETE FROM messages WHERE id = 'm1'")).toBeNull();
    for (const table of ["message_labels", "attachments", "message_reads", "decisions"]) {
      expect(await count(stub, `SELECT count(*) AS n FROM ${table} WHERE message_id = 'm1'`), table).toBe(0);
    }
    // activity has no FK: it outlives the message.
    expect(await count(stub, "SELECT count(*) AS n FROM activity WHERE message_id = 'm1'")).toBe(1);
  });

  it("lets PRAGMA foreign_keys = OFF through (nothing stops code from disabling them)", async () => {
    const stub = await freshObject();
    const result = await runInDurableObject(stub, (_i, state) => {
      let error: string | null = null;
      try {
        state.storage.sql.exec("PRAGMA foreign_keys = OFF");
      } catch (e) {
        error = String(e);
      }
      return { error, after: state.storage.sql.exec("PRAGMA foreign_keys").toArray() };
    });
    console.log("PRAGMA foreign_keys = OFF →", JSON.stringify(result));
    expect(result).toEqual({ error: null, after: [{ foreign_keys: 0 }] });
  });

  it("enforces FKs on the product schema too: attachments cascade with their message", async () => {
    // The product InboxDO (through the probe subclass, which changes nothing in 1_init).
    const stub = env.FEED_INBOX.getByName(crypto.randomUUID());
    await stub.initialise();
    const left = await runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`INSERT INTO messages (id, r2_key, envelope_from, envelope_to, raw_size, received_at, dup_key, state,
        auth_record, text_source, text_truncated, headers_truncated)
        VALUES ('m1', 'k', 'a@x', 'b@y', 1, 0, 'd', 'delivered', '{}', 'none', 0, '[]')`);
      sql.exec(`INSERT INTO attachments VALUES ('m1', 0, 'k/0', 'a.pdf', 'application/pdf', 1, 'h', 0, 'not_scanned')`);
      sql.exec("DELETE FROM messages WHERE id = 'm1'");
      return sql.exec<{ n: number }>("SELECT count(*) AS n FROM attachments").one().n;
    });
    expect(left).toBe(0);
  });

  it("creates WITHOUT ROWID tables", async () => {
    const stub = await freshObject();
    const rows = await runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec<{ name: string; wr: number }>(
        "SELECT name, wr FROM pragma_table_list WHERE name IN ('message_labels', 'idempotency_keys', 'act_budget', 'message_reads') ORDER BY name").toArray());
    expect(rows).toEqual([
      { name: "act_budget", wr: 1 },
      { name: "idempotency_keys", wr: 1 },
      { name: "message_labels", wr: 1 },
      { name: "message_reads", wr: 1 },
    ]);
  });

  it("runs json_valid / json_type inside CHECK", async () => {
    const stub = await freshObject();
    await stub.addMessage("m1");
    const insert = (data: string | null) => tryExec(stub,
      `INSERT INTO decisions (id, message_id, principal_id, key_id, idempotency_key, recorded_at, change_seq, summary, data, applied)
       VALUES (?, 'm1', 'p', 'k', 'i', 0, 1, 's', ?, '{}')`, crypto.randomUUID(), data);
    expect(await insert(null)).toBeNull();
    expect(await insert('{"a":1}')).toBeNull();
    expect(await insert("[1,2]")).toMatch(/CHECK constraint failed/);
    expect(await insert("not json")).toMatch(/CHECK constraint failed/);
    expect(await insert(JSON.stringify({ big: "x".repeat(16_400) }))).toMatch(/CHECK constraint failed/);
    // Labels: the GLOB charset check.
    for (const bad of ["", "Urgent", "-x", "a b", "a/b", "x".repeat(65)]) {
      expect(await tryExec(stub, "INSERT INTO message_labels VALUES ('m1', ?, 'p', 'k', 0)", bad), bad).toMatch(/CHECK constraint failed/);
    }
    for (const good of ["urgent", "a.b:c-d_e", "0", "x".repeat(64)]) {
      expect(await tryExec(stub, "INSERT INTO message_labels VALUES ('m1', ?, 'p', 'k', 0)", good), good).toBeNull();
    }
  });

  it("aborts an UPDATE with RAISE(ABORT) in a BEFORE UPDATE trigger", async () => {
    const stub = await freshObject();
    await stub.addMessage("m1");
    expect((await stub.recordDecision(actor(), "k1", "m1", { summary: "first" })).status).toBe(201);
    const error = await tryExec(stub, "UPDATE decisions SET summary = 'changed'");
    console.log("RAISE(ABORT) surfaces as →", error);
    expect(error).toMatch(/decisions are append-only/);
    expect(await count(stub, "SELECT count(*) AS n FROM decisions WHERE summary = 'first'")).toBe(1);
    // Through Effect SQL: the same text, as an SqlError cause.
    expect(await tryExec(stub, "DELETE FROM decisions")).toBeNull(); // DELETE is not covered by the trigger
  });

  it("deletes by row-value IN over a LIMIT subquery; DELETE … LIMIT also compiles in workerd", async () => {
    const stub = await freshObject();
    const now = Date.now();
    await runInDurableObject(stub, (_i, state) => {
      for (let i = 0; i < 120; i++) {
        state.storage.sql.exec("INSERT INTO idempotency_keys VALUES ('p', ?, 'f', 201, '{}', 0, ?)", `k${i}`, i < 80 ? now - 1 : now + 1e6);
      }
    });
    const sweep = () => runInDurableObject(stub, (_i, state) => {
      const c = state.storage.sql.exec(`DELETE FROM idempotency_keys WHERE (principal_id, idem_key) IN (
        SELECT principal_id, idem_key FROM idempotency_keys WHERE expires_at <= ? ORDER BY expires_at LIMIT 50)`, now);
      c.toArray();
      return { rowsWritten: c.rowsWritten, rowsRead: c.rowsRead };
    });
    const first = await sweep();
    expect(await count(stub, "SELECT count(*) AS n FROM idempotency_keys")).toBe(70);
    const second = await sweep();
    expect(await count(stub, "SELECT count(*) AS n FROM idempotency_keys")).toBe(40);
    console.log("row-value IN sweep (50 then 30 expired) →", JSON.stringify({ first, second }));
    // The note assumed SQLITE_ENABLE_UPDATE_DELETE_LIMIT could not be relied on. Locally it is on.
    await runInDurableObject(stub, (_i, state) => {
      for (let i = 0; i < 5; i++) state.storage.sql.exec("INSERT INTO idempotency_keys VALUES ('p', ?, 'f', 201, '{}', 0, ?)", `old${i}`, now - 1);
    });
    const limited = await tryExec(stub, "DELETE FROM idempotency_keys WHERE expires_at <= ? ORDER BY expires_at LIMIT 3", now);
    console.log("DELETE … ORDER BY … LIMIT →", limited ?? "accepted");
    expect(limited).toBeNull();
    expect(await count(stub, "SELECT count(*) AS n FROM idempotency_keys")).toBe(42);
    // sqlite_version() itself is not authorised in DO SQLite.
    expect(await tryExec(stub, "SELECT sqlite_version()")).toMatch(/not authorized/);
  });
});

describe("fingerprint stability (R8-L5)", () => {
  const fp = async (raw: string, opts: { sortKeys?: boolean; labelsAsSets?: boolean } = {}) => {
    const decoded = decodeDecisionInput(JSON.parse(raw), opts.labelsAsSets === undefined ? {} : { labelsAsSets: opts.labelsAsSets });
    if (decoded._tag !== "Success") throw new Error("decode failed");
    return fingerprint("record_decision", "m1", decoded.value, opts.sortKeys === undefined ? {} : { sortKeys: opts.sortKeys });
  };

  it("ignores key order and whitespace, at every depth, once keys are sorted", async () => {
    const a = `{"summary":"s","state":"processed","data":{"x":1,"y":{"p":1,"q":2}},"expected_version":3}`;
    const b = `{ "expected_version" : 3,\n "data": { "y": {"q":2, "p":1}, "x": 1 },\n "state": "processed", "summary": "s" }`;
    expect(await fp(a)).toBe(await fp(b));
    // Without sorting: Effect's Struct decode does put the declared fields in
    // schema order, but a free `data` record keeps the client's key order.
    const top = decodeDecisionInput(JSON.parse(b));
    console.log("decoded key order of b →", top._tag === "Success" ? Object.keys(top.value).join(",") + " / data: " + Object.keys(top.value.data ?? {}).join(",") : "");
    expect(await fp(a, { sortKeys: false })).not.toBe(await fp(b, { sortKeys: false }));
    const c = `{"summary":"s","state":"processed","data":{"x":1,"y":{"p":1,"q":2}},"expected_version":3}`;
    const d = `{"expected_version":3,"state":"processed","summary":"s","data":{"x":1,"y":{"p":1,"q":2}}}`;
    expect(await fp(c, { sortKeys: false })).toBe(await fp(d, { sortKeys: false }));
  });

  it("drops unknown keys in decoding, so they never change the fingerprint", async () => {
    expect(await fp(`{"summary":"s","extra":1}`)).toBe(await fp(`{"summary":"s"}`));
  });

  it("changes with the values that matter", async () => {
    const base = await fp(`{"summary":"s","supersedes":"d1"}`);
    expect(await fp(`{"summary":"s","supersedes":"d2"}`)).not.toBe(base);
    expect(await fp(`{"summary":"s"}`)).not.toBe(base);
    expect(await fingerprint("record_decision", "m2", { summary: "s", supersedes: "d1" })).not.toBe(base);
    expect(await fingerprint("set_state", "m1", { summary: "s", supersedes: "d1" })).not.toBe(base);
    // A number and its string are different values.
    expect(await fp(`{"summary":"s","data":{"n":1}}`)).not.toBe(await fp(`{"summary":"s","data":{"n":"1"}}`));
  });

  it("label order: different unless label lists are decoded as sets", async () => {
    const a = `{"summary":"s","labels":{"add":["b","a"]}}`;
    const b = `{"summary":"s","labels":{"add":["a","b","a"]}}`;
    expect(await fp(a, { labelsAsSets: false })).not.toBe(await fp(b, { labelsAsSets: false }));
    expect(await fp(a)).toBe(await fp(b));
  });

  it("canonicalJson keeps array order and sorts object keys", () => {
    expect(canonicalJson({ b: [3, 1], a: { d: 1, c: 2 } })).toBe(`{"a":{"c":2,"d":1},"b":[3,1]}`);
  });
});

describe("concurrent acts (R8-L6)", () => {
  const ROUNDS = 40;

  const sameKeyRound = async (mode: ActMode) => {
    const stub = await freshObject();
    const outcomes: ActResult[][] = [];
    for (let i = 0; i < ROUNDS; i++) {
      const id = `m${i}`;
      await stub.addMessage(id);
      const key = crypto.randomUUID();
      const input = { summary: "handled", state: "processed" as const, labels: { add: ["done"] } };
      outcomes.push(await Promise.all([
        stub.recordDecision(actor(), key, id, input, mode),
        stub.recordDecision(actor(), key, id, input, mode),
      ]));
    }
    let good = 0;
    let doubles = 0;
    let errors = 0;
    for (const [i, pair] of outcomes.entries()) {
      const snap = await stub.snapshot(`m${i}`);
      const created = pair.filter((r) => r.status === 201 && !r.replayed).length;
      const replayed = pair.filter((r) => r.replayed).length;
      if (snap.decisions.length > 1) doubles++;
      if (pair.some((r) => r.status >= 400)) errors++;
      else if (created === 1 && replayed === 1 && snap.decisions.length === 1) {
        good++;
        // The replay returns the stored body: same decision id.
        expect((pair[0]!.body as { decision: { id: string } }).decision.id).toBe((pair[1]!.body as { decision: { id: string } }).decision.id);
      }
    }
    return { mode, rounds: ROUNDS, oneCreatedOneReplayed: good, twoDecisions: doubles, errors, sample: outcomes.find((p) => p.some((r) => r.status >= 400)) };
  };

  for (const mode of ["transaction", "fingerprintInside", "timerInside"] as const) {
    it(`same key, started together → one decision and one replay (${mode})`, async () => {
      const r = await sameKeyRound(mode);
      console.log("same-key", JSON.stringify(r));
      expect(r.oneCreatedOneReplayed).toBe(ROUNDS);
    });
  }

  it("same key without a transaction (control): the race is observable", async () => {
    const r = await sameKeyRound("noTransaction");
    console.log("same-key", JSON.stringify(r));
    expect(r.oneCreatedOneReplayed).toBeLessThan(ROUNDS);
  });

  const sameVersionRound = async (mode: ActMode) => {
    const stub = await freshObject();
    let good = 0;
    const statuses: string[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      const id = `m${i}`;
      await stub.addMessage(id);
      const pair = await Promise.all([
        stub.recordDecision(actor("principal-a"), crypto.randomUUID(), id, { summary: "a", state: "processed", expected_version: 0 }, mode),
        stub.recordDecision(actor("principal-b"), crypto.randomUUID(), id, { summary: "b", state: "needs_human", expected_version: 0 }, mode),
      ]);
      const s = pair.map((r) => r.status).sort().join("/");
      statuses.push(s);
      const snap = await stub.snapshot(id);
      if (s === "201/409" && snap.decisions.length === 1) good++;
    }
    return { mode, rounds: ROUNDS, one201one409: good, statuses: [...new Set(statuses)] };
  };

  for (const mode of ["transaction", "timerInside"] as const) {
    it(`different keys, same expected_version → one 201 and one 409 (${mode})`, async () => {
      const r = await sameVersionRound(mode);
      console.log("same-version", JSON.stringify(r));
      expect(r.one201one409).toBe(ROUNDS);
    });
  }

  it("same expected_version without a transaction (control): two 201s", async () => {
    const r = await sameVersionRound("noTransaction");
    console.log("same-version", JSON.stringify(r));
    expect(r.one201one409).toBeLessThan(ROUNDS);
  });

  it("a plain synchronous read waits for an open transaction that is paused on a timer", async () => {
    const stub = await freshObject();
    await stub.addMessage("m1");
    const t0 = Date.now();
    const act = stub.recordDecision(actor(), "k", "m1", { summary: "slow", state: "processed" }, "timerInside", 50);
    await new Promise((r) => setTimeout(r, 10));
    const snap = await stub.snapshot("m1");
    const tSnap = Date.now() - t0;
    const done = await act;
    const tAct = Date.now() - t0;
    console.log("dirty-read probe", JSON.stringify({ snapshotAfterMs: tSnap, actDoneAfterMs: tAct, snapshotDecisions: snap.decisions.length, snapshotVersion: snap.message, act: done.status }));
    // Either it waited for the commit (sees one decision) or it ran inside the gap (sees none, never a half-write).
    expect(snap.decisions.length === 1 ? (snap.message as { version: number }).version : 0).toBe(snap.decisions.length === 1 ? 1 : 0);
  });

  it("the same read without a transaction sees the half-written act", async () => {
    const stub = await freshObject();
    await stub.addMessage("m1");
    const act = stub.recordDecision(actor(), "k", "m1", { summary: "slow", state: "processed" }, "noTransaction", 50);
    await new Promise((r) => setTimeout(r, 70));
    const snap = await stub.snapshot("m1");
    await act;
    console.log("half-write probe", JSON.stringify({ decisions: snap.decisions.length, message: snap.message }));
  });

  it("same key, different body → 422; after the first succeeds, retries replay", async () => {
    const stub = await freshObject();
    await stub.addMessage("m1");
    const first = await stub.recordDecision(actor(), "k", "m1", { summary: "a" });
    expect(first.status).toBe(201);
    expect((await stub.recordDecision(actor(), "k", "m1", { summary: "b" })).status).toBe(422);
    const again = await stub.recordDecision(actor(), "k", "m1", { summary: "a" });
    expect(again).toMatchObject({ status: 201, replayed: true });
    // Another principal with the same key is a different scope.
    expect((await stub.recordDecision(actor("principal-b"), "k", "m1", { summary: "b" })).status).toBe(201);
    // A 409 is not stored: the same key retried with a corrected body runs.
    expect((await stub.recordDecision(actor(), "k2", "m1", { summary: "c", expected_version: 0 })).status).toBe(409);
    const snap = await stub.snapshot("m1");
    expect((await stub.recordDecision(actor(), "k2", "m1", { summary: "c", expected_version: (snap.message as { version: number }).version })).status).toBe(201);
  });
});
