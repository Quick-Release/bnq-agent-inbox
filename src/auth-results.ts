/**
 * Cloudflare's `Authentication-Results` (RFC 8601), read the way Cloudflare's
 * docs require: only the FIRST field of the top-level header block, taken from
 * raw header lines (never `message.headers`, which joins repeated fields), with
 * authserv-id `mx.cloudflare.net`. Anything else is "unavailable", and a later
 * field is never consulted (research note §2, spike 0004 question 4).
 *
 * The parser is strict: whatever it cannot read exactly is `malformed`, which
 * the policy treats as unavailable and so quarantines.
 */

export const CLOUDFLARE_AUTHSERV_ID = "mx.cloudflare.net";
/** RFC 8601 §7.8: cap the field before parsing it. Cloudflare's own field is a few hundred bytes. */
export const AUTH_RESULTS_MAX_LENGTH = 16 * 1024;

export interface DmarcResult {
  readonly result: string;
  /** `header.from`: the author domain Cloudflare evaluated, lower-cased. */
  readonly headerFrom: string | undefined;
  /** `policy.dmarc`: the published policy. */
  readonly policy: string | undefined;
}

export interface DkimResult {
  readonly result: string;
  readonly domain: string | undefined;
  readonly selector: string | undefined;
}

export interface SpfResult {
  readonly result: string;
  readonly mailfrom: string | undefined;
  readonly helo: string | undefined;
}

export interface AuthResults {
  readonly authservId: string;
  readonly version: number;
  readonly dmarc: DmarcResult | undefined;
  /** Same as `dmarc.headerFrom`. */
  readonly headerFrom: string | undefined;
  readonly dkim: ReadonlyArray<DkimResult>;
  /** Cloudflare reports one SPF result per identity checked (HELO and MAIL FROM; spike 0004). */
  readonly spf: ReadonlyArray<SpfResult>;
  /** `smtp.remote-ip` (Cloudflare puts it on the `arc` result): the connecting client, for rate keys. */
  readonly remoteIp: string | undefined;
  /** Recorded only; v1 ignores ARC for trust (research note §2). */
  readonly arc: string | undefined;
  /** Methods we do not interpret, or results we ignored (unknown result code, method version or ptype). */
  readonly ignored: ReadonlyArray<string>;
}

export type AuthResultsUnavailable = "missing" | "too_long" | "malformed" | "unsupported_version" | "wrong_authserv_id";

export type AuthResultsOutcome =
  | { readonly ok: true; readonly results: AuthResults }
  | { readonly ok: false; readonly reason: AuthResultsUnavailable };

// ---------------------------------------------------------------------------
// Header block scanning

interface RawField {
  readonly name: string;
  readonly value: string;
}

/**
 * The fields of the top-level header block, in order. The block ends at the
 * first empty line (CRLF or LF). A value keeps its folding (line breaks and
 * the whitespace after them); leading whitespace after the colon is dropped.
 */
export function* rawHeaderFields(block: string): Generator<RawField> {
  let pos = 0;
  let current: { name: string; start: number; end: number } | undefined;
  while (pos < block.length) {
    const nl = block.indexOf("\n", pos);
    const lineEnd = nl < 0 ? block.length : nl;
    const contentEnd = lineEnd > pos && block[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
    const next = nl < 0 ? block.length : nl + 1;
    if (contentEnd === pos) break; // empty line: end of the header block
    const first = block[pos];
    if ((first === " " || first === "\t") && current) {
      current.end = contentEnd;
    } else {
      if (current) yield { name: current.name, value: block.slice(current.start, current.end).replace(/^[ \t]+/, "") };
      const colon = block.indexOf(":", pos);
      current = colon > pos && colon < contentEnd ? { name: block.slice(pos, colon).trim().toLowerCase(), start: colon + 1, end: contentEnd } : undefined;
    }
    pos = next;
  }
  if (current) yield { name: current.name, value: block.slice(current.start, current.end).replace(/^[ \t]+/, "") };
}

/** Every occurrence of a field in the top-level header block, raw (folding kept), in order. */
export const headerFields = (block: string, name: string): string[] => {
  const wanted = name.toLowerCase();
  const out: string[] = [];
  for (const f of rawHeaderFields(block)) if (f.name === wanted) out.push(f.value);
  return out;
};

/**
 * Cloudflare's results from the top-level header block (the raw text up to
 * the first empty line; text after it is ignored).
 */
export const readCloudflareAuthResults = (block: string): AuthResultsOutcome => {
  for (const f of rawHeaderFields(block)) {
    if (f.name !== "authentication-results") continue;
    if ("authentication-results:".length + f.value.length > AUTH_RESULTS_MAX_LENGTH) return { ok: false, reason: "too_long" };
    const parsed = parseAuthenticationResults(f.value);
    if (!parsed.ok) return parsed;
    if (parsed.results.authservId !== CLOUDFLARE_AUTHSERV_ID) return { ok: false, reason: "wrong_authserv_id" };
    return parsed;
  }
  return { ok: false, reason: "missing" };
};

// ---------------------------------------------------------------------------
// RFC 8601 §2.2 parser

class Malformed extends Error {}
class UnsupportedVersion extends Error {}

/** RFC 2045 tspecials plus space; `token` is 1* of anything else that is visible ASCII or UTF-8. */
const TSPECIALS = new Set([..."()<>@,;:\\\"/[]?= "]);
const isCtl = (c: number) => c < 0x20 || c === 0x7f;
const isTokenChar = (ch: string) => !TSPECIALS.has(ch) && !isCtl(ch.charCodeAt(0));
/** RFC 5321 Keyword (Ldh-str), plus `_` as some implementations emit. */
const KEYWORD = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const KEYWORD_CHAR = /[A-Za-z0-9_-]/;

class Reader {
  pos = 0;
  constructor(readonly s: string) {}

  get done(): boolean {
    return this.pos >= this.s.length;
  }

  peek(): string | undefined {
    return this.s[this.pos];
  }

  /** Skips CFWS: spaces, tabs, folding (CRLF or LF followed by WSP) and nested comments with quoted-pairs. */
  cfws(): void {
    for (;;) {
      const ch = this.s[this.pos];
      if (ch === " " || ch === "\t") {
        this.pos++;
      } else if (ch === "\r" || ch === "\n") {
        const lf = ch === "\r" ? this.s[this.pos + 1] === "\n" ? this.pos + 1 : -1 : this.pos;
        const after = this.s[lf + 1];
        if (lf < 0 || (after !== " " && after !== "\t")) throw new Malformed();
        this.pos = lf + 2;
      } else if (ch === "(") {
        this.comment();
      } else {
        return;
      }
    }
  }

  private comment(): void {
    let depth = 0;
    while (this.pos < this.s.length) {
      const ch = this.s[this.pos++]!;
      if (ch === "(") depth++;
      else if (ch === ")") {
        if (--depth === 0) return;
      } else if (ch === "\\") {
        if (this.pos >= this.s.length) break;
        this.pos++;
      } else if (ch === "\r" || ch === "\n") {
        this.pos--;
        const before = this.pos;
        this.foldInComment();
        if (this.pos === before) throw new Malformed();
      } else if (isCtl(ch.charCodeAt(0)) && ch !== "\t") throw new Malformed();
    }
    throw new Malformed();
  }

  private foldInComment(): void {
    const ch = this.s[this.pos];
    const lf = ch === "\r" ? (this.s[this.pos + 1] === "\n" ? this.pos + 1 : -1) : this.pos;
    const after = this.s[lf + 1];
    if (lf >= 0 && (after === " " || after === "\t")) this.pos = lf + 2;
  }

  expect(ch: string): void {
    if (this.s[this.pos] !== ch) throw new Malformed();
    this.pos++;
  }

  token(): string {
    const start = this.pos;
    while (this.pos < this.s.length && isTokenChar(this.s[this.pos]!)) this.pos++;
    if (this.pos === start) throw new Malformed();
    return this.s.slice(start, this.pos);
  }

  keyword(): string {
    const start = this.pos;
    while (this.pos < this.s.length && KEYWORD_CHAR.test(this.s[this.pos]!)) this.pos++;
    const t = this.s.slice(start, this.pos);
    if (!KEYWORD.test(t)) throw new Malformed();
    return t;
  }

  /** A quoted-string, returned unquoted (quoted-pairs resolved). */
  quoted(): string {
    this.expect('"');
    let out = "";
    while (this.pos < this.s.length) {
      const ch = this.s[this.pos++]!;
      if (ch === '"') return out;
      if (ch === "\\") {
        if (this.pos >= this.s.length) break;
        out += this.s[this.pos++];
      } else if (isCtl(ch.charCodeAt(0)) && ch !== "\t") {
        throw new Malformed();
      } else out += ch;
    }
    throw new Malformed();
  }

  /** RFC 2045 `value`: token or quoted-string. */
  value(): string {
    return this.peek() === '"' ? this.quoted() : this.token();
  }

  /**
   * RFC 8601 `pvalue` without its CFWS: value, or [local-part] "@" domain-name.
   * A quoted value is returned unquoted; an address keeps its quoted local part as written.
   */
  pvalue(): string {
    const start = this.pos;
    if (this.peek() === '"') {
      const unquoted = this.quoted();
      if (this.peek() !== "@") return unquoted;
    }
    // A dot-atom local part or domain: atext and dots, plus "@".
    while (this.pos < this.s.length && /[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~.@\u0080-\uffff]/.test(this.s[this.pos]!)) this.pos++;
    if (this.pos === start) throw new Malformed();
    const v = this.s.slice(start, this.pos);
    if ((v.match(/@/g) ?? []).length > 1) throw new Malformed();
    return v;
  }
}

/** IANA "Email Authentication Result Names", for the methods we interpret. */
const RESULT_CODES: Record<string, ReadonlySet<string>> = {
  dmarc: new Set(["none", "pass", "fail", "temperror", "permerror"]),
  dkim: new Set(["none", "pass", "fail", "policy", "neutral", "temperror", "permerror"]),
  spf: new Set(["none", "neutral", "pass", "fail", "softfail", "temperror", "permerror"]),
  arc: new Set(["none", "pass", "fail"]),
};
const PTYPES = new Set(["smtp", "header", "body", "policy"]);

interface ResInfo {
  readonly method: string;
  readonly methodVersion: string | undefined;
  readonly result: string;
  readonly props: ReadonlyMap<string, string>;
}

const resinfo = (r: Reader): ResInfo => {
  r.cfws();
  const method = r.keyword().toLowerCase();
  r.cfws();
  let methodVersion: string | undefined;
  if (r.peek() === "/") {
    r.pos++;
    r.cfws();
    methodVersion = r.token();
    if (!/^[0-9]+$/.test(methodVersion)) throw new Malformed();
    r.cfws();
  }
  r.expect("=");
  r.cfws();
  const result = r.keyword().toLowerCase();
  const props = new Map<string, string>();
  for (;;) {
    r.cfws();
    if (r.done || r.peek() === ";") break;
    const name = r.keyword().toLowerCase();
    r.cfws();
    if (name === "reason" && r.peek() === "=") {
      r.pos++;
      r.cfws();
      r.value();
      continue;
    }
    r.expect(".");
    r.cfws();
    const property = r.keyword().toLowerCase();
    r.cfws();
    r.expect("=");
    r.cfws();
    const key = `${name}.${property}`;
    if (props.has(key)) throw new Malformed();
    props.set(key, r.pvalue());
  }
  return { method, methodVersion, result, props };
};

/** Parses one field value (everything after `Authentication-Results:`). Pure; does not check the authserv-id. */
export const parseAuthenticationResults = (value: string): AuthResultsOutcome => {
  try {
    return { ok: true, results: parse(value) };
  } catch (error) {
    if (error instanceof UnsupportedVersion) return { ok: false, reason: "unsupported_version" };
    if (error instanceof Malformed) return { ok: false, reason: "malformed" };
    throw error;
  }
};

const parse = (value: string): AuthResults => {
  const r = new Reader(value);
  r.cfws();
  const authservId = r.value().toLowerCase();
  // A method spec written where the authserv-id belongs ("dmarc=pass …") reads as a token followed by "=".
  if (r.peek() === "=") throw new Malformed();
  r.cfws();
  let version = 1;
  if (r.peek() !== undefined && /[0-9]/.test(r.peek()!)) {
    const v = r.token();
    if (!/^[0-9]+$/.test(v)) throw new Malformed();
    version = Number(v);
    if (version !== 1) throw new UnsupportedVersion();
    r.cfws();
  }
  r.expect(";");
  r.cfws();

  const infos: ResInfo[] = [];
  const save = r.pos;
  if (r.peek() !== undefined && /[Nn]/.test(r.peek()!)) {
    const word = r.token();
    r.cfws();
    if (word.toLowerCase() === "none" && (r.done || r.peek() === ";")) {
      if (r.peek() === ";") {
        r.pos++;
        r.cfws();
      }
      if (!r.done) throw new Malformed();
      return results(authservId, version, infos);
    }
    r.pos = save;
  }
  for (;;) {
    infos.push(resinfo(r));
    r.cfws();
    if (r.done) break;
    r.expect(";");
    r.cfws();
    if (r.done) break; // a trailing ";"
  }
  return results(authservId, version, infos);
};

const results = (authservId: string, version: number, infos: ReadonlyArray<ResInfo>): AuthResults => {
  const ignored: string[] = [];
  let dmarc: DmarcResult | undefined;
  const spf: SpfResult[] = [];
  let remoteIp: string | undefined;
  let arc: string | undefined;
  const dkim: DkimResult[] = [];
  for (const info of infos) {
    const codes = RESULT_CODES[info.method];
    const label = info.methodVersion === undefined ? info.method : `${info.method}/${info.methodVersion}`;
    const unknownPtype = [...info.props.keys()].some((k) => !PTYPES.has(k.slice(0, k.indexOf("."))));
    if (!codes || !codes.has(info.result) || (info.methodVersion !== undefined && info.methodVersion !== "1") || unknownPtype) {
      ignored.push(label);
      continue;
    }
    const lower = (k: string) => info.props.get(k)?.toLowerCase();
    remoteIp ??= info.props.get("smtp.remote-ip");
    switch (info.method) {
      case "dmarc":
        // Two verdicts for one message cannot both be Cloudflare's: refuse to choose.
        if (dmarc) throw new Malformed();
        dmarc = { result: info.result, headerFrom: lower("header.from"), policy: lower("policy.dmarc") };
        break;
      case "spf":
        spf.push({ result: info.result, mailfrom: info.props.get("smtp.mailfrom"), helo: info.props.get("smtp.helo") });
        break;
      case "dkim":
        dkim.push({ result: info.result, domain: lower("header.d"), selector: info.props.get("header.s") });
        break;
      case "arc":
        arc = info.result;
        break;
    }
  }
  return { authservId, version, dmarc, headerFrom: dmarc?.headerFrom, dkim, spf, remoteIp, arc, ignored };
};
