// Question 2 (R7-L2, R7-L3): the FTS5 query builder over a hostile corpus, and
// rows read / time with the FTS rowid = delivery sequence.
import { env as testEnv } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ProbeEnv } from "./env.d.ts";
import { CORPUS_TERMS, type FtsLayout } from "./fts-do.ts";
import { buildMatch, MAX_QUERY_BYTES, residue } from "./fts-query.ts";

const env = testEnv as unknown as ProbeEnv;

const HOSTILE = [
  `"`, `""`, `"""`, `"unbalanced`, `unbalanced"`, `'single`, `*`, `foo*`, `* foo`, `:`, `subject:secret`, `body : secret`,
  `{subject body}:secret`, `{subject body} : secret`, `{}`, `{`, `}`, `NEAR(a b)`, `NEAR(`, `NEAR(a b, 2)`, `^`, `^hello`,
  `-`, `-secret`, `a - b`, `+`, `a+b`, `AND`, `OR`, `NOT`, `a AND b`, `a OR`, `NOT a`, `hello NOT secret`, `(`, `)`, `(a OR b)`,
  `😀`, `hello 😀`, `👨‍👩‍👧`, `naïve`, `日本語`, `\u0000`, `a\u0000b`, `\ud800`, `x.y@z.example`, `%`, `_`, `\\`, `col:"x"`,
  `rank:1`, `rowid:1`, `id:doc-1`, `messages_fts:secret`, `*:secret`, `- subject : secret`, `"" ""`, `\t\n`, `‮secret`,
];

/** 512 bytes: the limit exactly, one byte over, many-term and long-term forms. */
const SIZED = [
  "a".repeat(MAX_QUERY_BYTES + 1),
  Array.from({ length: 16 }, () => "b".repeat(31)).join(" ").padEnd(MAX_QUERY_BYTES, " "),
  "c".repeat(129),
  Array.from({ length: 17 }, () => "d").join(" "),
  "é".repeat(64), // 128 bytes: allowed
  "é".repeat(65), // 130 bytes: one term too long
  "😀".repeat(32), // 128 bytes of emoji: allowed, tokenizes to nothing
];

describe("query builder over a hostile corpus (R7-L2)", () => {
  it("never produces a syntax error, and only our column filter", async () => {
    const stub = env.FTS_PROBE.getByName(`hostile-${crypto.randomUUID()}`);
    await stub.setup("seq");
    await stub.insertDoc(1, { subject: "hello world", body: "secret plan" });
    await stub.insertDoc(2, { subject: "subject secret", body: "nothing here" });
    await stub.insertDoc(3, { subject: "naïve 日本語", body: "x.y@z.example a b NEAR and or not" });
    const report: Array<{ q: string; raw: string; built: string; hits?: number }> = [];
    let rawErrors = 0;
    for (const q of [...HOSTILE, ...SIZED]) {
      const raw = await stub.exec("SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?", q);
      if (raw.error) rawErrors++;
      for (const columns of [undefined, ["subject"], ["subject", "body"], ["from", "attachments"]]) {
        const built = buildMatch(q, columns);
        if (!built.ok) {
          if (columns === undefined) report.push({ q: JSON.stringify(q).slice(0, 40), raw: raw.error ? "error" : "ok", built: built.code });
          continue;
        }
        const r = await stub.exec("SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?", built.match);
        expect(r.error, `${JSON.stringify(q)} → ${built.match}`).toBeUndefined();
        const left = residue(built.match);
        if (columns === undefined) expect(left).toBe("");
        else expect(left).toMatch(/^\{[a-z_ ]+\} : \( ?\)$/);
        if (columns === undefined) report.push({ q: JSON.stringify(q).slice(0, 40), raw: raw.error ? "error" : "ok", built: "ok", hits: r.rows.length });
      }
    }
    console.log(`hostile corpus: ${HOSTILE.length + SIZED.length} inputs, raw MATCH errors on ${rawErrors}`);
    for (const r of report) console.log(`  ${r.q.padEnd(42)} raw=${r.raw.padEnd(5)} built=${r.built}${r.hits === undefined ? "" : ` hits=${r.hits}`}`);
    expect(rawErrors).toBeGreaterThan(20);
    // Unknown `in=` names are refused, never passed on.
    expect(buildMatch("x", ["rowid"])).toEqual({ ok: false, code: "bad_column" });
    expect(buildMatch("x", ["__proto__"])).toEqual({ ok: false, code: "bad_column" });
  });

  it("the note's builder exactly (no control clean-up) fails on NUL", async () => {
    const stub = env.FTS_PROBE.getByName(`nul-${crypto.randomUUID()}`);
    await stub.setup("seq");
    await stub.insertDoc(1, { subject: "hello", body: "a b" });
    const failures: string[] = [];
    for (const q of [...HOSTILE, ...SIZED]) {
      const built = buildMatch(q, undefined, { controlsAsSpace: false });
      if (!built.ok) continue;
      const r = await stub.exec("SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?", built.match);
      if (r.error) failures.push(`${JSON.stringify(q)} → ${r.error}`);
    }
    console.log("note's builder, syntax errors:", failures);
    expect(failures).toEqual([`"\\u0000" → Error: unterminated string: SQLITE_ERROR`, `"a\\u0000b" → Error: unterminated string: SQLITE_ERROR`]);
  });

  it("a column name typed by the agent is text, not a filter", async () => {
    const stub = env.FTS_PROBE.getByName(`column-${crypto.randomUUID()}`);
    await stub.setup("seq");
    await stub.insertDoc(1, { subject: "hello world", body: "secret plan" });
    await stub.insertDoc(2, { subject: "subject secret", body: "nothing here" });
    const hits = async (match: string) => (await stub.exec("SELECT rowid FROM messages_fts WHERE messages_fts MATCH ? ORDER BY rowid", match)).rows.map((r) => r.rowid);
    // Raw: `body:secret` is a column filter and finds doc 1.
    expect(await hits("body:secret")).toEqual([1]);
    // Built: the same input is the phrase "body secret": no document has it.
    expect(await hits((buildMatch("body:secret") as { match: string }).match)).toEqual([]);
    // `subject:secret` built is the phrase "subject secret", which doc 2 has in its subject; not a filter.
    expect(await hits((buildMatch("subject:secret") as { match: string }).match)).toEqual([2]);
    // Our filter does restrict: `secret` in subject only.
    expect(await hits((buildMatch("secret", ["subject"]) as { match: string }).match)).toEqual([2]);
    expect(await hits((buildMatch("secret", ["body"]) as { match: string }).match)).toEqual([1]);
    // A term that tokenizes to nothing: alone it matches nothing; next to a real term it is ignored.
    expect(await hits((buildMatch("😀") as { match: string }).match)).toEqual([]);
    console.log("`hello 😀` →", JSON.stringify(await hits((buildMatch("hello 😀") as { match: string }).match)),
      "; `\"\"` →", JSON.stringify(await hits((buildMatch(`""`) as { match: string }).match)));
  });
});

/** Caller-observed time of `n` executions in one RPC, minus an empty RPC, per execution. */
const timed = async (stub: DurableObjectStub<import("./fts-do.ts").FtsProbeDO>, query: string, ...params: SqlStorageValue[]) => {
  const n = 20;
  const t0 = performance.now();
  await stub.noop();
  const t1 = performance.now();
  const r = await stub.execRepeated(n, query, ...params);
  const t2 = performance.now();
  return { rowsRead: r.rowsRead / n, rows: r.rows, ms: Math.max(0, (t2 - t1) - (t1 - t0)) / n };
};

const seeded = async (layout: FtsLayout, size: number) => {
  const stub = env.FTS_PROBE.getByName(`perf-${layout}-${size}-${crypto.randomUUID()}`);
  await stub.setup(layout);
  const t0 = performance.now();
  for (let from = 1; from <= size; from += 10_000) await stub.seed(from, Math.min(10_000, size - from + 1));
  return { stub, seedMs: performance.now() - t0 };
};

describe("FTS rowid = delivery sequence (R7-L3)", () => {
  for (const size of [10_000, 100_000]) {
    it(`rows read and time on ${size.toLocaleString("en")} messages`, async () => {
      const seq = await seeded("seq", size);
      const cur = await seeded("current", size);
      const mid = Math.floor(size / 2);
      const rows: Array<Record<string, string | number>> = [];
      for (const term of Object.values(CORPUS_TERMS)) {
        const match = (buildMatch(term) as { match: string }).match;
        const add = (form: string, r: { rowsRead: number; rows: number; ms: number }) =>
          rows.push({ term, form, rows: r.rows, rowsRead: r.rowsRead, ms: Number(r.ms.toFixed(2)) });
        add("seq: newest, page 1 (fts only)", await timed(seq.stub,
          "SELECT rowid, id FROM messages_fts WHERE messages_fts MATCH ? ORDER BY rowid DESC LIMIT 26", match));
        add("seq: newest, page 1 (join messages)", await timed(seq.stub,
          `SELECT m.id, m.delivery_sequence FROM messages_fts f JOIN messages m ON m.delivery_sequence = f.rowid
           WHERE messages_fts MATCH ? ORDER BY f.rowid DESC LIMIT 26`, match));
        add("seq: newest, keyset at middle", await timed(seq.stub,
          "SELECT rowid, id FROM messages_fts WHERE messages_fts MATCH ? AND rowid < ? ORDER BY rowid DESC LIMIT 26", match, mid));
        add("seq: ranked, page 1", await timed(seq.stub,
          "SELECT rowid, id FROM messages_fts WHERE messages_fts MATCH ? ORDER BY rank LIMIT 26", match));
        add("seq: ranked, window 200, offset 175", await timed(seq.stub,
          "SELECT rowid, id FROM messages_fts WHERE messages_fts MATCH ? AND rowid <= ? ORDER BY rank LIMIT 25 OFFSET 175", match, size));
        add("current: newest via join on id", await timed(cur.stub,
          `SELECT m.id, m.delivery_sequence FROM messages_fts f JOIN messages m ON m.id = f.id
           WHERE messages_fts MATCH ? ORDER BY m.delivery_sequence DESC LIMIT 26`, match));
        add("current: ranked, page 1", await timed(cur.stub,
          "SELECT id FROM messages_fts WHERE messages_fts MATCH ? ORDER BY rank LIMIT 26", match));
      }
      const id = `m-${mid.toString().padStart(7, "0")}`;
      const delSeq = await seq.stub.exec("DELETE FROM messages_fts WHERE rowid = ?", mid);
      const delCur = await cur.stub.exec("DELETE FROM messages_fts WHERE id = ?", id);
      const delCurByLookup = await cur.stub.exec("SELECT rowid FROM messages_fts WHERE id = ?", `m-${(mid + 1).toString().padStart(7, "0")}`);
      expect(delSeq.error).toBeUndefined();
      expect(delCur.error).toBeUndefined();
      rows.push({ term: "-", form: "seq: DELETE … WHERE rowid = ?", rows: 0, rowsRead: delSeq.rowsRead, ms: 0, rowsWritten: delSeq.rowsWritten });
      rows.push({ term: "-", form: "current: DELETE … WHERE id = ?", rows: 0, rowsRead: delCur.rowsRead, ms: 0, rowsWritten: delCur.rowsWritten });
      rows.push({ term: "-", form: "current: SELECT rowid … WHERE id = ?", rows: 1, rowsRead: delCurByLookup.rowsRead, ms: 0 });
      // The rows are gone from the index either way.
      expect((await seq.stub.exec("SELECT count(*) AS n FROM messages_fts WHERE rowid = ?", mid)).rows).toEqual([{ n: 0 }]);
      expect((await cur.stub.exec("SELECT count(*) AS n FROM messages_fts WHERE id = ?", id)).rows).toEqual([{ n: 0 }]);
      const plan = await seq.stub.exec("EXPLAIN QUERY PLAN SELECT rowid, id FROM messages_fts WHERE messages_fts MATCH ? AND rowid < ? ORDER BY rowid DESC LIMIT 26", "\"invoice\"", mid);
      console.log(`size ${size}: seeded seq in ${seq.seedMs.toFixed(0)} ms, current in ${cur.seedMs.toFixed(0)} ms; plan: ${plan.error ?? JSON.stringify(plan.rows.map((r) => r.detail))}`);
      for (const r of rows) console.log(`  ${String(r.term).padEnd(10)} ${String(r.form).padEnd(40)} rows=${String(r.rows).padEnd(4)} rowsRead=${String(r.rowsRead).padEnd(8)} ms=${r.ms}${r.rowsWritten === undefined ? "" : ` rowsWritten=${r.rowsWritten}`}`);
      // The keyset form must not read the whole doclist: page 1 newest reads fewer rows than ranked for the common term.
      const newest = rows.find((r) => r.term === CORPUS_TERMS.common && r.form === "seq: newest, page 1 (fts only)")!;
      const ranked = rows.find((r) => r.term === CORPUS_TERMS.common && r.form === "seq: ranked, page 1")!;
      expect(Number(newest.rowsRead)).toBeLessThanOrEqual(Number(ranked.rowsRead));
    });
  }
});
