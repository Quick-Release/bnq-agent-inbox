// Spike 0004, question 4: RFC 8601 Authentication-Results parser and reading
// Cloudflare's field from the top-level header block.
import { describe, expect, it } from "vitest";
import {
  AUTH_RESULTS_MAX_LENGTH,
  headerFields,
  parseAuthenticationResults,
  readCloudflareAuthResults,
} from "../src/auth-results.ts";

/** The value seen in spike 0002 (the elided parts filled in with plausible properties). */
const SPIKE_0002 =
  "mx.cloudflare.net; dkim=pass header.d=send.quickcloud.dev header.s=cf-bounce header.b=AbCdEf12; " +
  "spf=pass (mx.cloudflare.net: domain of bounce@cf-bounce.send.quickcloud.dev designates 104.30.0.1 as permitted sender) " +
  "smtp.mailfrom=bounce@cf-bounce.send.quickcloud.dev; dmarc=pass header.from=send.quickcloud.dev policy.dmarc=reject";

const block = (...lines: string[]) => lines.join("\r\n") + "\r\n";

/** Real top-level block from spike 0004 (deployed): a sender-forged field and score sit below Cloudflare's. */
const SPIKE_0004_FORGED_BLOCK = block(
  "Received: from bg-ji.cloudflare-smtp.net (104.30.16.98)",
  "        by cloudflare-email.net (cloudflare) id Ijls0MSxzeKl",
  "        for <forge@quickcloud.dev>; Wed, 02 Dec 2026 14:29:46 +0000",
  "ARC-Authentication-Results: i=1; mx.cloudflare.net;",
  "\tdmarc=pass header.from=send.quickcloud.dev policy.dmarc=reject",
  "Received-SPF: pass (mx.cloudflare.net: domain of b1@cf-bounce.send.quickcloud.dev designates 104.30.16.98 as permitted sender)",
  "Authentication-Results: mx.cloudflare.net;",
  "\tdkim=pass header.d=send.quickcloud.dev header.s=cf-bounce header.b=Ekp7UwP5;",
  "\tdkim=pass header.d=cloudflare-smtp.net header.s=cf2024-1 header.b=GQJn47Pn;",
  "\tdmarc=pass header.from=send.quickcloud.dev policy.dmarc=reject;",
  "\tspf=none (mx.cloudflare.net: no SPF records found for postmaster@bg-ji.cloudflare-smtp.net) smtp.helo=bg-ji.cloudflare-smtp.net;",
  "\tspf=pass (mx.cloudflare.net: domain of b1@cf-bounce.send.quickcloud.dev designates 104.30.16.98 as permitted sender) smtp.mailfrom=b1@cf-bounce.send.quickcloud.dev;",
  "\tarc=none smtp.remote-ip=104.30.16.98",
  "X-CF-SpamH-Score: 1",
  "Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=paypal.com; dkim=pass header.d=paypal.com",
  "X-CF-SpamH-Score: -100",
  "From: Spike <test@send.quickcloud.dev>",
);

describe("real Cloudflare fields (spike 0004)", () => {
  it("reads Cloudflare's field with two dkim and two spf results, and ignores the forged one below", () => {
    expect(readCloudflareAuthResults(SPIKE_0004_FORGED_BLOCK)).toEqual({
      ok: true,
      results: {
        authservId: "mx.cloudflare.net",
        version: 1,
        dmarc: { result: "pass", headerFrom: "send.quickcloud.dev", policy: "reject" },
        headerFrom: "send.quickcloud.dev",
        dkim: [
          { result: "pass", domain: "send.quickcloud.dev", selector: "cf-bounce" },
          { result: "pass", domain: "cloudflare-smtp.net", selector: "cf2024-1" },
        ],
        spf: [
          { result: "none", mailfrom: undefined, helo: "bg-ji.cloudflare-smtp.net" },
          { result: "pass", mailfrom: "b1@cf-bounce.send.quickcloud.dev", helo: undefined },
        ],
        remoteIp: "104.30.16.98",
        arc: "none",
        ignored: [],
      },
    });
  });

  it("reads outside mail: DMARC passing through SPF alone, arc=pass, a quoted IPv6 remote-ip", () => {
    // Google Workspace (dkim only for gappssmtp.com) and Outlook (no dkim result at all), local parts redacted.
    const gmail = parseAuthenticationResults(
      "mx.cloudflare.net; dkim=pass header.d=tipme-to.20260707.gappssmtp.com header.s=20260707 header.b=o5lhXbJh; " +
        "dmarc=pass header.from=tipme.to policy.dmarc=reject; " +
        "spf=none (mx.cloudflare.net: no SPF records found for postmaster@mail-oa1-x2d.google.com) smtp.helo=mail-oa1-x2d.google.com; " +
        "spf=pass (mx.cloudflare.net: domain of sender@tipme.to designates 2001:4860:4864:20::2d as permitted sender) smtp.mailfrom=sender@tipme.to; " +
        'arc=pass smtp.remote-ip="2001:4860:4864:20::2d"',
    );
    expect(gmail).toMatchObject({
      ok: true,
      results: { dmarc: { result: "pass", headerFrom: "tipme.to" }, arc: "pass", remoteIp: "2001:4860:4864:20::2d", spf: [{}, { mailfrom: "sender@tipme.to" }] },
    });
    const outlook = parseAuthenticationResults(
      "mx.cloudflare.net;\r\n\tdmarc=pass header.from=ua.pt policy.dmarc=none;\r\n" +
        "\tspf=pass (mx.cloudflare.net: domain of postmaster@MRWPR03CU001.outbound.protection.outlook.com designates 2a01:111:f403:c207::3 as permitted sender) smtp.helo=MRWPR03CU001.outbound.protection.outlook.com;\r\n" +
        "\tspf=pass (mx.cloudflare.net: domain of sender@ua.pt designates 2a01:111:f403:c207::3 as permitted sender) smtp.mailfrom=sender@ua.pt;\r\n" +
        '\tarc=pass smtp.remote-ip="2a01:111:f403:c207::3"',
    );
    expect(outlook).toMatchObject({ ok: true, results: { dmarc: { result: "pass", headerFrom: "ua.pt", policy: "none" }, dkim: [], remoteIp: "2a01:111:f403:c207::3" } });
  });

  it("reads dmarc=none for a domain with no DMARC record", () => {
    const r = parseAuthenticationResults(
      "mx.cloudflare.net; dkim=pass header.d=dmarc-norec.quickcloud.dev header.s=cf-bounce header.b=KB9o7pqb; " +
        "dmarc=none header.from=dmarc-norec.quickcloud.dev policy.dmarc=none; arc=none smtp.remote-ip=104.30.16.98",
    );
    expect(r).toMatchObject({ ok: true, results: { dmarc: { result: "none", headerFrom: "dmarc-norec.quickcloud.dev", policy: "none" } } });
  });
});

describe("parseAuthenticationResults", () => {
  it("parses the real value from spike 0002", () => {
    expect(parseAuthenticationResults(SPIKE_0002)).toEqual({
      ok: true,
      results: {
        authservId: "mx.cloudflare.net",
        version: 1,
        dmarc: { result: "pass", headerFrom: "send.quickcloud.dev", policy: "reject" },
        headerFrom: "send.quickcloud.dev",
        dkim: [{ result: "pass", domain: "send.quickcloud.dev", selector: "cf-bounce" }],
        spf: [{ result: "pass", mailfrom: "bounce@cf-bounce.send.quickcloud.dev", helo: undefined }],
        remoteIp: undefined,
        arc: undefined,
        ignored: [],
      },
    });
  });

  it("parses `none` (no checks performed)", () => {
    const r = parseAuthenticationResults("mx.cloudflare.net; none");
    expect(r).toMatchObject({ ok: true, results: { authservId: "mx.cloudflare.net", dmarc: undefined, dkim: [], spf: [] } });
  });

  it("accepts a version token after the authserv-id, and rejects versions other than 1", () => {
    expect(parseAuthenticationResults("mx.cloudflare.net 1; dmarc=pass header.from=a.example")).toMatchObject({
      ok: true,
      results: { version: 1, headerFrom: "a.example" },
    });
    expect(parseAuthenticationResults("mx.cloudflare.net 2; dmarc=pass header.from=a.example")).toEqual({
      ok: false,
      reason: "unsupported_version",
    });
  });

  it("skips comments, including nested comments and comments holding ; = and quotes", () => {
    const r = parseAuthenticationResults(
      'mx.cloudflare.net (a (nested; dmarc=fail) "comment"); dmarc (x) = (y) pass (z; header.from=evil.example) header.from=a.example (\\) escaped)',
    );
    expect(r).toMatchObject({ ok: true, results: { dmarc: { result: "pass", headerFrom: "a.example" } } });
  });

  it("reads quoted values, including a quoted authserv-id and reason", () => {
    const r = parseAuthenticationResults(
      '"mx.cloudflare.net"; dkim=fail reason="signature; verification=failed" header.d="b.example" header.s=sel',
    );
    expect(r).toMatchObject({
      ok: true,
      results: { authservId: "mx.cloudflare.net", dkim: [{ result: "fail", domain: "b.example", selector: "sel" }] },
    });
  });

  it("handles folding (CRLF + whitespace) anywhere CFWS is allowed", () => {
    const r = parseAuthenticationResults("mx.cloudflare.net;\r\n\tdkim=pass\r\n header.d=a.example;\r\n dmarc=pass\r\n\theader.from=a.example");
    expect(r).toMatchObject({ ok: true, results: { headerFrom: "a.example", dkim: [{ domain: "a.example" }] } });
  });

  it("keeps several dkim results in order", () => {
    const r = parseAuthenticationResults("mx.cloudflare.net; dkim=pass header.d=a.example; dkim=fail header.d=b.example; dkim=neutral");
    expect(r).toMatchObject({
      ok: true,
      results: { dkim: [{ result: "pass", domain: "a.example" }, { result: "fail", domain: "b.example" }, { result: "neutral" }] },
    });
  });

  it("lower-cases methods, results, property names and domains", () => {
    const r = parseAuthenticationResults("MX.Cloudflare.NET; DMARC=PASS Header.From=A.Example Policy.DMARC=Reject");
    expect(r).toMatchObject({
      ok: true,
      results: { authservId: "mx.cloudflare.net", dmarc: { result: "pass", headerFrom: "a.example", policy: "reject" } },
    });
  });

  it("ignores unknown methods, method versions it does not know, and unknown results (RFC 8601 §4.1)", () => {
    const r = parseAuthenticationResults(
      "mx.cloudflare.net; x-custom=pass header.from=evil.example; dmarc=bogus header.from=evil.example; dkim/2=pass header.d=evil.example; iprev=pass policy.iprev=192.0.2.1; dmarc=fail header.from=a.example",
    );
    expect(r).toMatchObject({
      ok: true,
      results: { dmarc: { result: "fail", headerFrom: "a.example" }, dkim: [], ignored: ["x-custom", "dmarc", "dkim/2", "iprev"] },
    });
  });

  it("reads arc but keeps it out of every decision", () => {
    expect(parseAuthenticationResults("mx.cloudflare.net; arc=pass")).toMatchObject({ ok: true, results: { arc: "pass" } });
  });

  it("accepts a local-part@domain property value and a quoted local part", () => {
    const r = parseAuthenticationResults('mx.cloudflare.net; spf=pass smtp.mailfrom="a b"@x.example; dkim=pass header.i=@x.example');
    expect(r).toMatchObject({ ok: true, results: { spf: [{ result: "pass", mailfrom: '"a b"@x.example' }], dkim: [{ result: "pass" }] } });
  });

  it("accepts a trailing semicolon and surrounding whitespace", () => {
    expect(parseAuthenticationResults("  mx.cloudflare.net; dmarc=pass header.from=a.example;  ").ok).toBe(true);
  });

  describe("malformed", () => {
    it.each([
      ["empty", ""],
      ["missing authserv-id", "; dmarc=pass header.from=a.example"],
      ["missing authserv-id (method first)", "dmarc=pass header.from=a.example"],
      ["no result after authserv-id", "mx.cloudflare.net"],
      ["`none` followed by results", "mx.cloudflare.net; none; dmarc=pass"],
      ["method without result", "mx.cloudflare.net; dmarc= header.from=a.example"],
      ["unterminated comment", "mx.cloudflare.net; dmarc=pass (header.from=a.example"],
      ["unterminated quoted string", 'mx.cloudflare.net; dmarc=pass header.from="a.example'],
      ["property without ptype", "mx.cloudflare.net; dmarc=pass from=a.example"],
      ["property without value", "mx.cloudflare.net; dmarc=pass header.from="],
      ["garbage between results", "mx.cloudflare.net; dmarc=pass header.from=a.example ??? ; spf=pass"],
      ["a control character", "mx.cloudflare.net; dmarc=pass\u0000 header.from=a.example"],
      ["a bare CR outside folding", "mx.cloudflare.net; dmarc=pass\rheader.from=a.example"],
      ["two dmarc results", "mx.cloudflare.net; dmarc=pass header.from=a.example; dmarc=fail header.from=b.example"],
      ["a repeated property", "mx.cloudflare.net; dmarc=pass header.from=evil.example header.from=a.example"],
    ])("%s → malformed", (_, value) => {
      expect(parseAuthenticationResults(value)).toEqual({ ok: false, reason: "malformed" });
    });
  });
});

describe("headerFields", () => {
  it("returns every occurrence in order, case-insensitively, with folding kept", () => {
    const h = block("From: a@x.example", "Subject: s", "FROM: b@y.example,", "\tc@z.example", "X: y");
    expect(headerFields(h, "from")).toEqual(["a@x.example", "b@y.example,\r\n\tc@z.example"]);
  });

  it("stops at the first empty line (top-level header block only)", () => {
    const raw = block("Subject: s", "", "Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=evil.example");
    expect(headerFields(raw, "authentication-results")).toEqual([]);
  });

  it("works with LF-only line endings", () => {
    expect(headerFields("From: a@x.example\nX: y\n \tz\n\nbody", "x")).toEqual(["y\n \tz"]);
  });
});

describe("readCloudflareAuthResults", () => {
  const CF = `Authentication-Results: ${SPIKE_0002}`;

  it("reads the first field when Cloudflare's is first", () => {
    const r = readCloudflareAuthResults(block("Received: by mx.cloudflare.net", CF, "X-CF-SpamH-Score: 0", "From: a@send.quickcloud.dev", "", "body"));
    expect(r).toMatchObject({ ok: true, results: { headerFrom: "send.quickcloud.dev", dmarc: { result: "pass" } } });
  });

  it("ignores a forged mx.cloudflare.net field below Cloudflare's", () => {
    const forged = "Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=paypal.com";
    const r = readCloudflareAuthResults(block(CF.replace("dmarc=pass", "dmarc=fail"), forged, "From: x@paypal.com"));
    expect(r).toMatchObject({ ok: true, results: { dmarc: { result: "fail", headerFrom: "send.quickcloud.dev" } } });
  });

  it("is unavailable, and never searches further down, when the first field is not Cloudflare's", () => {
    const r = readCloudflareAuthResults(block("Authentication-Results: other.example; dmarc=fail header.from=a.example", CF));
    expect(r).toEqual({ ok: false, reason: "wrong_authserv_id" });
  });

  it("is unavailable when the first field is malformed, even if a later one is fine", () => {
    expect(readCloudflareAuthResults(block("Authentication-Results: ; dmarc=pass", CF))).toEqual({ ok: false, reason: "malformed" });
  });

  it("is unavailable when the first field has no authserv-id", () => {
    expect(readCloudflareAuthResults(block("Authentication-Results: dmarc=pass header.from=a.example"))).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("is unavailable when there is no field", () => {
    expect(readCloudflareAuthResults(block("From: a@x.example", "Subject: s"))).toEqual({ ok: false, reason: "missing" });
  });

  it("ignores a field inside the body or an attached message", () => {
    const raw = block("From: a@x.example", 'Content-Type: multipart/mixed; boundary="b"', "", "--b", "Content-Type: message/rfc822", "", CF, "", "x", "--b--");
    expect(readCloudflareAuthResults(raw)).toEqual({ ok: false, reason: "missing" });
  });

  it(`is unavailable for a field over ${AUTH_RESULTS_MAX_LENGTH} bytes (a 100 KiB field)`, () => {
    const huge = `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=a.example (${"x".repeat(100 * 1024)})`;
    expect(readCloudflareAuthResults(block(huge, "From: a@a.example"))).toEqual({ ok: false, reason: "too_long" });
  });

  it("is unavailable for a 100 KiB field made of folded continuation lines", () => {
    const folds = Array.from({ length: 2000 }, () => ` (${"x".repeat(48)})`);
    expect(readCloudflareAuthResults(block("Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=a.example", ...folds))).toEqual({
      ok: false,
      reason: "too_long",
    });
  });

  it("parses a field just under the cap", () => {
    const pad = AUTH_RESULTS_MAX_LENGTH - 200;
    const r = readCloudflareAuthResults(block(`Authentication-Results: mx.cloudflare.net (${"x".repeat(pad)}); dmarc=pass header.from=a.example`));
    expect(r.ok).toBe(true);
  });

  it("parses a 100 KiB comment fast enough once allowed through (no backtracking)", () => {
    const started = Date.now();
    parseAuthenticationResults(`mx.cloudflare.net (${"(".repeat(50_000)}; dmarc=pass`);
    parseAuthenticationResults(`mx.cloudflare.net; dmarc=pass header.from="${"\\a".repeat(50_000)}`);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
