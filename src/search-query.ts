/**
 * The FTS5 expression for an agent search (spec #36, research note
 * `agent-read-api.md` §5, spike 0006 question 2). The caller's text never
 * reaches `MATCH` as written: it is split into terms, each term becomes an
 * FTS5 string (wrapped in `"`, embedded `"` doubled), the terms are joined by
 * implicit AND, and the only column filter is one we write from a fixed
 * allowlist. So operators (`OR`, `NOT`, `NEAR`), prefixes (`*`), `^` and
 * `column :` typed by the caller are searched as text.
 */

/** The columns an agent may name in `in`, and the FTS columns each one covers. */
export const SEARCH_COLUMNS = {
  subject: "subject",
  body: "body",
  from: "author_address author_name",
  attachments: "attachment_filenames",
} as const;

export type SearchColumn = keyof typeof SEARCH_COLUMNS;

export const SEARCH_COLUMN_NAMES = Object.keys(SEARCH_COLUMNS) as ReadonlyArray<SearchColumn>;

/** Bounds on the caller's query, in UTF-8 bytes and terms. */
export const MAX_QUERY_BYTES = 512;
export const MAX_TERMS = 16;
export const MAX_TERM_BYTES = 128;

/**
 * C0 and C1 controls. FTS5 ends a quoted string at NUL, and indexing already
 * treats controls as word breaks, so they become whitespace before splitting.
 */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/gu;

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

/** The caller's terms: controls turned into whitespace, split on whitespace. */
export const searchTerms = (query: string): ReadonlyArray<string> =>
  query.replace(CONTROLS, " ").split(/\s+/u).filter((term) => term !== "");

/** Why a query is refused, or undefined when it is within bounds. */
export const searchQueryProblem = (query: string): string | undefined => {
  if (utf8Bytes(query) > MAX_QUERY_BYTES) return `at most ${MAX_QUERY_BYTES} bytes`;
  const terms = searchTerms(query);
  if (terms.length === 0) return "at least one term";
  if (terms.length > MAX_TERMS) return `at most ${MAX_TERMS} terms`;
  if (terms.some((term) => utf8Bytes(term) > MAX_TERM_BYTES)) return `terms of at most ${MAX_TERM_BYTES} bytes`;
  return undefined;
};

/** An FTS5 string (§3.1 of the FTS5 page). */
const ftsString = (term: string) => `"${term.replaceAll('"', '""')}"`;

/**
 * The `MATCH` expression for terms already bounded by `searchQueryProblem`,
 * restricted to `columns` when any are given (all columns otherwise).
 */
export const buildMatch = (terms: ReadonlyArray<string>, columns: ReadonlyArray<SearchColumn>): string => {
  const body = terms.map((term) => ftsString(term.replace(CONTROLS, " "))).join(" ");
  if (columns.length === 0) return body;
  const names = [...new Set(columns)].map((column) => SEARCH_COLUMNS[column]);
  return `{${names.join(" ")}} : (${body})`;
};
