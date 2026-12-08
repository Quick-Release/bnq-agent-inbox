// Question 2: a bare SQLite Durable Object for FTS5 measurements. Two layouts:
// "current" is `1_init` today (implicit rowid, `id UNINDEXED`); "seq" makes the
// FTS rowid the delivery sequence (agent-read-api.md §5).
import { DurableObject } from "cloudflare:workers";

export type FtsLayout = "current" | "seq";

export interface ExecResult {
  readonly rows: ReadonlyArray<Record<string, SqlStorageValue>>;
  readonly rowsRead: number;
  readonly rowsWritten: number;
  readonly error?: string;
}

/** Deterministic PRNG (mulberry32), so 10k and 100k corpora are reproducible. */
const prng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const VOCABULARY = Array.from({ length: 5000 }, (_, i) => `w${i.toString(36)}`);

/** Term frequencies used by the measurements. */
export const CORPUS_TERMS = { common: "invoice", medium: "quarterly", rare: "zebracorn" } as const;

export class FtsProbeDO extends DurableObject {
  setup(layout: FtsLayout): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE messages (
      id TEXT PRIMARY KEY, delivery_sequence INTEGER UNIQUE, state TEXT NOT NULL, subject TEXT)`);
    sql.exec(`CREATE VIRTUAL TABLE messages_fts USING fts5(
      id UNINDEXED, subject, body, author_address, author_name, attachment_filenames,
      tokenize = 'unicode61 remove_diacritics 2')`);
    this.ctx.storage.kv.put("layout", layout);
  }

  /** Inserts `count` delivered messages with sequences `from`, `from + 1`, … */
  seed(from: number, count: number): number {
    const layout = this.ctx.storage.kv.get<FtsLayout>("layout");
    const sql = this.ctx.storage.sql;
    const rand = prng(from);
    const word = () => VOCABULARY[Math.floor(rand() ** 2 * VOCABULARY.length)]!;
    this.ctx.storage.transactionSync(() => {
      for (let seq = from; seq < from + count; seq++) {
        const id = `m-${seq.toString().padStart(7, "0")}`;
        const extra = [
          seq % 2 === 0 ? CORPUS_TERMS.common : "",
          seq % 20 === 0 ? CORPUS_TERMS.medium : "",
          seq % 1000 === 0 ? CORPUS_TERMS.rare : "",
        ].join(" ");
        const subject = `${Array.from({ length: 6 }, word).join(" ")} ${seq % 2 === 0 ? CORPUS_TERMS.common : ""}`;
        const body = `${Array.from({ length: 80 }, word).join(" ")} ${extra}`;
        sql.exec("INSERT INTO messages (id, delivery_sequence, state, subject) VALUES (?, ?, 'delivered', ?)", id, seq, subject);
        const cols = [subject, body, `sender${seq % 97}@example.test`, `Sender ${seq % 97}`, seq % 10 === 0 ? "report.pdf" : ""];
        if (layout === "seq") {
          sql.exec(`INSERT INTO messages_fts (rowid, id, subject, body, author_address, author_name, attachment_filenames)
            VALUES (?, ?, ?, ?, ?, ?, ?)`, seq, id, ...cols);
        } else {
          sql.exec(`INSERT INTO messages_fts (id, subject, body, author_address, author_name, attachment_filenames)
            VALUES (?, ?, ?, ?, ?, ?)`, id, ...cols);
        }
      }
    });
    return count;
  }

  /** Inserts one hand-written document (hostile-corpus checks). */
  insertDoc(seq: number, doc: { subject: string; body: string; author_address?: string; author_name?: string; attachment_filenames?: string }): void {
    const sql = this.ctx.storage.sql;
    const id = `doc-${seq}`;
    sql.exec("INSERT INTO messages (id, delivery_sequence, state, subject) VALUES (?, ?, 'delivered', ?)", id, seq, doc.subject);
    sql.exec(`INSERT INTO messages_fts (rowid, id, subject, body, author_address, author_name, attachment_filenames)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, seq, id, doc.subject, doc.body, doc.author_address ?? "", doc.author_name ?? "", doc.attachment_filenames ?? "");
  }

  /** One statement; rows read and written as the storage API reports them. Errors are returned, not thrown. */
  exec(query: string, ...params: SqlStorageValue[]): ExecResult {
    try {
      const cursor = this.ctx.storage.sql.exec(query, ...params);
      const rows = cursor.toArray();
      return { rows, rowsRead: cursor.rowsRead, rowsWritten: cursor.rowsWritten };
    } catch (error) {
      return { rows: [], rowsRead: 0, rowsWritten: 0, error: String(error) };
    }
  }

  /** The same statement `n` times inside one call (for timing without RPC overhead dominating). */
  execRepeated(n: number, query: string, ...params: SqlStorageValue[]): { readonly rowsRead: number; readonly rows: number } {
    let rowsRead = 0;
    let rows = 0;
    for (let i = 0; i < n; i++) {
      const cursor = this.ctx.storage.sql.exec(query, ...params);
      rows = cursor.toArray().length;
      rowsRead += cursor.rowsRead;
    }
    return { rowsRead, rows };
  }

  noop(): number {
    return 0;
  }
}
