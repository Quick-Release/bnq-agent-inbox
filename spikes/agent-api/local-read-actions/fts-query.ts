// Question 2: the FTS5 query builder recommended in agent-read-api.md §5.

/** Columns an agent may name in `in=`; anything else is a `400`. */
export const SEARCH_COLUMNS = {
  subject: "subject",
  body: "body",
  from: "author_address author_name",
  attachments: "attachment_filenames",
} as const;
export type SearchColumn = keyof typeof SEARCH_COLUMNS;

export const MAX_QUERY_BYTES = 512;
export const MAX_TERMS = 16;
export const MAX_TERM_BYTES = 128;

export type BuiltQuery =
  | { readonly ok: true; readonly match: string; readonly terms: ReadonlyArray<string> }
  | { readonly ok: false; readonly code: "empty" | "too_long" | "too_many_terms" | "term_too_long" | "bad_column" };

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** An FTS5 string (§3.1): wrapped in `"`, embedded `"` doubled. */
export const ftsString = (term: string) => `"${term.replaceAll('"', '""')}"`;

/**
 * C0 and C1 controls. FTS5 ends a quoted string at NUL ("unterminated
 * string"), so the note's builder needs this step; `indexMessage` already
 * indexes controls as word breaks, so treating them as whitespace matches it.
 */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/gu;

export const buildMatch = (q: string, columns?: ReadonlyArray<string>, options: { readonly controlsAsSpace?: boolean } = {}): BuiltQuery => {
  if (bytes(q) > MAX_QUERY_BYTES) return { ok: false, code: "too_long" };
  const text = options.controlsAsSpace === false ? q : q.replace(CONTROLS, " ");
  const terms = text.split(/\s+/u).filter((t) => t !== "");
  if (terms.length === 0) return { ok: false, code: "empty" };
  if (terms.length > MAX_TERMS) return { ok: false, code: "too_many_terms" };
  if (terms.some((t) => bytes(t) > MAX_TERM_BYTES)) return { ok: false, code: "term_too_long" };
  const body = terms.map(ftsString).join(" ");
  if (columns === undefined || columns.length === 0) return { ok: true, match: body, terms };
  const names: string[] = [];
  for (const c of columns) {
    if (!Object.hasOwn(SEARCH_COLUMNS, c)) return { ok: false, code: "bad_column" };
    names.push(SEARCH_COLUMNS[c as SearchColumn]);
  }
  return { ok: true, match: `{${names.join(" ")}} : (${body})`, terms };
};

/**
 * The structure check: remove every FTS5 string the builder wrote; what is
 * left may only be whitespace and, at most, the one column filter we wrote.
 */
export const residue = (match: string): string => match.replace(/"(?:[^"]|"")*"/gu, "").replace(/\s+/gu, " ").trim();
