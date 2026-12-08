/**
 * Page cursors for the agent read operations (spec #36, research note
 * `agent-read-api.md` §2): base64url of a small JSON object,
 * `{"v":1,"i":<inboxId>,"k":<kind>,"s":<sequence>,"f":<filters digest>}`,
 * plus `"o":<offset>` and `"r":<ranking id>` for a relevance-ranked search
 * page (the inbox stores the ranking: `searchMessages`). `f` is a fixed-size
 * digest of the query's normalised filters (`filtersDigest`), so a cursor
 * stays short however long the filters are.
 *
 * Opaque to agents but not secret, and unsigned: every request is
 * grant-checked on the inbox in its path, and a cursor carries only a
 * position and the query's filters, never an authorization, so a forged one
 * names nothing the query parameters could not. A cursor is accepted only for
 * the inbox, kind and filters it was issued for; anything else is
 * `400 bad_cursor`.
 */
import { createHash } from "node:crypto";
import { Option, Schema } from "effect";
import { canonicalJson } from "./canonical-json.ts";

/**
 * What a cursor is for: `list` (newest first, `s` a delivery sequence),
 * `changes` (a `changed_since` list, `s` a version), `feed` (`s` a delivery
 * sequence), `search` (`s` a delivery sequence; when ranked, `o` and `r`),
 * `decisions` (one message's history, `s` a version).
 */
const CursorKind = Schema.Literals(["list", "changes", "feed", "search", "decisions"]);
export type CursorKind = typeof CursorKind.Type;

/** A query's filters, by their public (snake_case) names; absent filters are left out. */
export type CursorFilters = Readonly<Record<string, string | number | boolean>>;

/** Far more than any cursor we issue (a 64-character inbox id at most); bounds the text decoded from a request. */
export const MAX_CURSOR_LENGTH = 2048;

/**
 * The cursor's binding to its query: base64url of the first 128 bits of
 * SHA-256 over the canonical filters. Not a secret or a signature (a cursor
 * authorizes nothing); it only tells page 2 of another query apart.
 */
export const filtersDigest = (filters: CursorFilters): string =>
  createHash("sha256").update(canonicalJson(filters)).digest("base64url").slice(0, 22);

const CursorJson = Schema.Struct({
  v: Schema.Literal(1),
  i: Schema.String,
  k: CursorKind,
  s: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  f: Schema.String,
  o: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  r: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
});

const decodeCursorJson = Schema.decodeUnknownOption(CursorJson);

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

/**
 * A cursor's position: a sequence, or for a relevance-ranked search page the
 * stored ranking (`snapshot`, the inbox's id for it) and the offset into it.
 */
export interface CursorPosition {
  readonly sequence: number;
  readonly offset?: number | undefined;
  readonly snapshot?: string | undefined;
}

export const encodeCursor = (scope: CursorScope, position: number | CursorPosition): string => {
  const { sequence, offset, snapshot } = typeof position === "number" ? { sequence: position, offset: undefined, snapshot: undefined } : position;
  const o = offset === undefined ? "" : `,"o":${offset}`;
  const r = snapshot === undefined ? "" : `,"r":${JSON.stringify(snapshot)}`;
  return toBase64Url(
    `{"v":1,"i":${JSON.stringify(scope.inboxId)},"k":"${scope.kind}","s":${sequence},"f":"${filtersDigest(scope.filters)}"${o}${r}}`,
  );
};

/** The cursor's sequence, if it is well formed, names a plain sequence (no ranking) and was issued for exactly this inbox, kind and filters. */
export const readCursor = (cursor: string, scope: CursorScope): Option.Option<number> =>
  readCursorPosition(cursor, scope).pipe(
    Option.filter((position) => position.offset === undefined && position.snapshot === undefined),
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
      decoded.i === scope.inboxId && decoded.k === scope.kind && decoded.f === filtersDigest(scope.filters)
    ),
    Option.map((decoded) => ({ sequence: decoded.s, offset: decoded.o, snapshot: decoded.r })),
  );
};
