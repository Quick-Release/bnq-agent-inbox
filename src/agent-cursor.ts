/**
 * Page cursors for the agent read operations (spec #36, research note
 * `agent-read-api.md` §2): base64url of a small JSON object,
 * `{"v":1,"i":<inboxId>,"k":<kind>,"s":<sequence>,"f":{…filters}}`, plus
 * `"o":<offset>` for a relevance-ranked search page (`s` is then the
 * delivery high-water mark the ranking is limited to).
 *
 * Opaque to agents but not secret, and unsigned: every request is
 * grant-checked on the inbox in its path, and a cursor carries only a
 * position and the query's filters, never an authorization, so a forged one
 * names nothing the query parameters could not. A cursor is accepted only for
 * the inbox, kind and filters it was issued for; anything else is
 * `400 bad_cursor`.
 */
import { Option, Schema } from "effect";

/**
 * What a cursor is for: `list` (newest first, `s` a delivery sequence),
 * `changes` (a `changed_since` list, `s` a version), `feed` (`s` a delivery
 * sequence), `search` (`s` a delivery sequence, plus `o` when ranked),
 * `decisions` (one message's history, `s` a version).
 */
const CursorKind = Schema.Literals(["list", "changes", "feed", "search", "decisions"]);
export type CursorKind = typeof CursorKind.Type;

/** A query's filters, by their public (snake_case) names; absent filters are left out. */
export type CursorFilters = Readonly<Record<string, string | number | boolean>>;

/** Long enough for any cursor we issue; bounds the text decoded from a request. */
export const MAX_CURSOR_LENGTH = 2048;

const CursorJson = Schema.Struct({
  v: Schema.Literal(1),
  i: Schema.String,
  k: CursorKind,
  s: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  f: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
  o: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

const decodeCursorJson = Schema.decodeUnknownOption(CursorJson);

/** The filters with keys sorted, so equal queries compare equal. */
const canonical = (filters: CursorFilters) =>
  JSON.stringify(Object.fromEntries(Object.entries(filters).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));

const toBase64Url = (text: string) => {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (text: string): string | undefined => {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return undefined;
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return undefined;
  }
};

export interface CursorScope {
  readonly inboxId: string;
  readonly kind: CursorKind;
  readonly filters: CursorFilters;
}

/** A cursor's position: a delivery sequence, and an offset for ranked pages. */
export interface CursorPosition {
  readonly sequence: number;
  readonly offset?: number | undefined;
}

export const encodeCursor = (scope: CursorScope, position: number | CursorPosition): string => {
  const { sequence, offset } = typeof position === "number" ? { sequence: position, offset: undefined } : position;
  const o = offset === undefined ? "" : `,"o":${offset}`;
  return toBase64Url(
    `{"v":1,"i":${JSON.stringify(scope.inboxId)},"k":"${scope.kind}","s":${sequence},"f":${canonical(scope.filters)}${o}}`,
  );
};

/** The cursor's sequence, if it is well formed, has no offset and was issued for exactly this inbox, kind and filters. */
export const readCursor = (cursor: string, scope: CursorScope): Option.Option<number> =>
  readCursorPosition(cursor, scope).pipe(
    Option.filter((position) => position.offset === undefined),
    Option.map((position) => position.sequence),
  );

/** The cursor's position, if it is well formed and was issued for exactly this inbox, kind and filters. */
export const readCursorPosition = (cursor: string, scope: CursorScope): Option.Option<CursorPosition> => {
  const text = fromBase64Url(cursor);
  if (text === undefined) return Option.none();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return Option.none();
  }
  return decodeCursorJson(json).pipe(
    Option.filter((decoded) =>
      decoded.i === scope.inboxId && decoded.k === scope.kind && canonical(decoded.f) === canonical(scope.filters)
    ),
    Option.map((decoded) => ({ sequence: decoded.s, offset: decoded.o })),
  );
};
