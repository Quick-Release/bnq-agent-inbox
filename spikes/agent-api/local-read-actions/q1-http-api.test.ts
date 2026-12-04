// Question 1 (R7-L1, R8-L7): HttpApi query/param codecs, streamed and raw
// binary responses through the agent wrapper, OpenAPI, Idempotency-Key, 429.
import { env as testEnv } from "cloudflare:test";
import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as OpenApi from "effect/http-api/OpenApi";
import { beforeAll, describe, expect, it } from "vitest";
import agentApiSource from "../../../src/agent-api.ts?raw";
import type { ProbeEnv } from "./env.d.ts";
import { ATTACHMENT_KEY, makeProbeHandler, ProbeApi, wrapResponse } from "./http-api-probe.ts";

const env = testEnv as unknown as ProbeEnv;
const SIZE = 3 * 1024 * 1024 + 17;
const bytes = new Uint8Array(SIZE).map((_, i) => (i * 31) & 0xff);
let handler: ReturnType<typeof makeProbeHandler>;

const call = async (path: string, init?: RequestInit) =>
  wrapResponse(await handler(new Request(`https://agent.example.test${path}`, init)));

beforeAll(async () => {
  await env.MAIL.put(ATTACHMENT_KEY, bytes);
  handler = makeProbeHandler(env.MAIL);
});

it("the wrapper under test is a verbatim copy of handleAgentFetch's", () => {
  for (const line of [
    "const extra = response.status === 401 && !response.headers.has(\"www-authenticate\")",
    "    : response.status === 429 && !response.headers.has(\"retry-after\")",
    "  if (extra === undefined) return response;",
    "  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });",
  ]) expect(agentApiSource).toContain(line);
});

describe("query and path codecs (R7-L1)", () => {
  it("decodes Schema.Int, Schema.Boolean and repeated keys from the query string; :inboxId from the path", async () => {
    const r = await call("/v1/inboxes/inbox-1/messages?limit=25&cursor=abc&has_attachments=true&in=subject&in=body");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ inboxId: "inbox-1", limit: 25, cursor: "abc", has_attachments: true, in: ["subject", "body"] });
    const none = await call("/v1/inboxes/inbox-1/messages");
    expect(await none.json()).toEqual({ inboxId: "inbox-1", limit: null, cursor: null, has_attachments: null, in: null });
  });

  it("a single `in=` value decodes as a one-element array; a comma list stays one string", async () => {
    expect((await (await call("/v1/inboxes/i/messages?in=subject")).json() as { in: unknown }).in).toEqual(["subject"]);
    expect((await (await call("/v1/inboxes/i/messages?in=subject,body")).json() as { in: unknown }).in).toEqual(["subject,body"]);
  });

  it("refuses non-integers and out-of-range limits with 400", async () => {
    const seen: Record<string, unknown> = {};
    for (const q of ["limit=abc", "limit=1.5", "limit=0", "limit=101", "limit=", "limit=1e2", "limit=0x10", "limit=%2025", "limit=25&limit=26", "has_attachments=yes"]) {
      const r = await call(`/v1/inboxes/i/messages?${q}`);
      seen[q] = r.status === 200 ? await r.json() : r.status;
    }
    console.log("query edge cases →", JSON.stringify(seen));
    for (const q of ["limit=abc", "limit=1.5", "limit=0", "limit=101", "has_attachments=yes", "limit=25&limit=26"]) expect(seen[q], q).toBe(400);
  });

  it("percent-decodes path params; an encoded slash stays inside the param", async () => {
    const enc = await (await call("/v1/inboxes/a%2Fb%20c/messages")).json() as { inboxId: string };
    console.log("encoded path param →", JSON.stringify(enc.inboxId));
    expect(enc.inboxId).toBe("a/b c");
    expect((await call("/v1/inboxes/a/b/messages")).status).toBe(404);
  });
});

describe("binary responses through the wrapper (R7-L1)", () => {
  it("StreamUint8Array + WithHeaders: status, typed headers, bytes; no Content-Length", async () => {
    const r = await call("/v1/inboxes/i/messages/m/attachments/0/stream");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toBe(`attachment; filename="a.bin"`);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("content-type")).toBe("application/octet-stream");
    const body = new Uint8Array(await r.arrayBuffer());
    expect(body.length).toBe(SIZE);
    expect(body).toEqual(bytes);
    console.log("stream response headers →", JSON.stringify(Object.fromEntries(r.headers)));
    expect(r.headers.get("content-length")).toBeNull();
  });

  it("control: a Response built from an R2 body shows no Content-Length header in-process either", async () => {
    const object = (await env.MAIL.get(ATTACHMENT_KEY))!;
    const direct = new Response(object.body);
    expect(direct.headers.get("content-length")).toBeNull();
    await direct.arrayBuffer();
    const fixed = new FixedLengthStream(SIZE);
    const viaFixed = new Response(fixed.readable);
    expect(viaFixed.headers.get("content-length")).toBeNull();
    void fixed.writable.close().catch(() => undefined);
  });

  it("HttpServerResponse.raw(new Response(r2.body)): status and every header survive, an explicit Content-Length too", async () => {
    const r = await call("/v1/inboxes/i/messages/m/attachments/0?cl=1");
    console.log("raw 200 headers →", JSON.stringify(Object.fromEntries(r.headers)));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-length")).toBe(String(SIZE));
    expect(r.headers.get("etag")).toMatch(/^".+"$/);
    expect(r.headers.get("accept-ranges")).toBe("bytes");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes);
  });

  it("without an explicit header no Content-Length is visible in process (the wire is question 9)", async () => {
    // Without ?cl no header is set; the body is the R2 stream itself, so on the wire
    // workerd can still send Content-Length (to be confirmed deployed, question 9).
    const r = await call("/v1/inboxes/i/messages/m/attachments/0");
    expect(r.headers.get("content-length")).toBeNull();
    expect(new Uint8Array(await r.arrayBuffer()).length).toBe(SIZE);
  });

  it("a single range gives 206 with Content-Range and the right Content-Length and bytes", async () => {
    const r = await call("/v1/inboxes/i/messages/m/attachments/0?cl=1", { headers: { range: "bytes=100-1123" } });
    console.log("raw 206 headers →", JSON.stringify(Object.fromEntries(r.headers)));
    expect(r.status).toBe(206);
    expect(r.headers.get("content-range")).toBe(`bytes 100-1123/${SIZE}`);
    expect(r.headers.get("content-length")).toBe("1024");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes.slice(100, 1124));
    const suffix = await call("/v1/inboxes/i/messages/m/attachments/0", { headers: { range: "bytes=-10" } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe(`bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`);
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(bytes.slice(SIZE - 10));
  });

  it("unsatisfiable, multiple and malformed ranges (local R2)", async () => {
    const out: Record<string, unknown> = {};
    for (const range of [`bytes=${SIZE}-`, `bytes=${SIZE + 10}-${SIZE + 20}`, "bytes=0-1,5-6", "bytes=abc", "items=0-1", "bytes=5-1"]) {
      const r = await call("/v1/inboxes/i/messages/m/attachments/0", { headers: { range } });
      out[range] = { status: r.status, length: (await r.arrayBuffer()).byteLength, r2Range: r.headers.get("x-r2-range"), r2Error: r.headers.get("x-r2-error") };
    }
    console.log("range edge cases →", JSON.stringify(out));
    // Local R2 never throws (10039): every one of these serves the whole object with 200.
    for (const v of Object.values(out)) expect(v).toMatchObject({ status: 200, length: SIZE, r2Error: null });
  });

  it("a 404 from a raw endpoint is the declared NotFound", async () => {
    await env.MAIL.delete(ATTACHMENT_KEY);
    const r = await call("/v1/inboxes/i/messages/m/attachments/0");
    expect(r.status).toBe(404);
    await env.MAIL.put(ATTACHMENT_KEY, bytes);
  });
});

describe("OpenAPI (R7-L1)", () => {
  const spec = OpenApi.fromApi(ProbeApi);
  const paths = spec.paths as Record<string, Record<string, { parameters?: Array<{ name: string; in: string; required?: boolean; schema?: unknown }>; responses: Record<string, { content?: Record<string, unknown>; headers?: Record<string, unknown> }> }>>;

  it("documents the path parameter, the query fields, the stream, its headers and the declared 206", () => {
    console.log(JSON.stringify(paths, null, 1).slice(0, 6000));
    const list = paths["/v1/inboxes/{inboxId}/messages"]!.get!;
    expect(list.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "inboxId", in: "path", required: true }),
      expect.objectContaining({ name: "limit", in: "query", required: false }),
    ]));
    const stream = paths["/v1/inboxes/{inboxId}/messages/{messageId}/attachments/{index}/stream"]!.get!;
    expect(stream.responses["200"]!.content!["application/octet-stream"]).toMatchObject({ schema: { type: "string", format: "binary" } });
    expect(Object.keys(stream.responses["200"]!.headers ?? {})).toEqual(expect.arrayContaining(["content-disposition", "etag"]));
    expect(stream.responses["206"]).toBeDefined();
    const raw = paths["/v1/inboxes/{inboxId}/messages/{messageId}/attachments/{index}"]!.get!;
    expect(Object.keys(raw.responses).sort()).toEqual(["200", "206", "404"]);
    const post = paths["/v1/inboxes/{inboxId}/messages/{messageId}/decisions"]!.post!;
    expect(post.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: "idempotency-key", in: "header", required: true })]));
    expect(Object.keys(post.responses)).toContain("201");
  });

  it("refuses two streaming successes (200 and 206 both as StreamUint8Array)", () => {
    let error: unknown;
    try {
      HttpApiEndpoint.get("twoStreams", "/x", {
        success: [HttpApiSchema.StreamUint8Array(), HttpApiSchema.StreamUint8Array().pipe(HttpApiSchema.status(206))],
      });
    } catch (e) {
      error = e;
    }
    expect(String(error)).toMatch(/Multiple streaming success responses are not supported/);
  });

  it("refuses a streaming and a buffered success with the same status and content type", () => {
    expect(() => HttpApiEndpoint.get("clash", "/y", {
      success: [HttpApiSchema.StreamUint8Array(), Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array())],
    })).toThrow(/Cannot combine buffered and streaming/);
  });
});

describe("Idempotency-Key and Retry-After (R8-L7)", () => {
  const post = (headers: Record<string, string>, path = "/v1/inboxes/i/messages/m/decisions") =>
    call(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ summary: "s" }) });

  it("reaches the handler whatever case the client sends", async () => {
    for (const name of ["Idempotency-Key", "idempotency-key", "IDEMPOTENCY-KEY"]) {
      const r = await post({ [name]: "4f1c-key" });
      expect(r.status, name).toBe(201);
      expect(await r.json()).toEqual({ key: "4f1c-key", summary: "s" });
    }
  });

  it("missing or empty key → 400", async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ "idempotency-key": "" })).status).toBe(400);
    expect((await post({ "idempotency-key": "x".repeat(256) })).status).toBe(400);
  });

  it("a schema declared with a capitalised header name never matches", async () => {
    const r = await post({ "Idempotency-Key": "k" }, "/v1/capital-header");
    console.log("capitalised schema key →", r.status, await r.text());
    expect(r.status).toBe(400);
  });

  it("the wrapper adds Retry-After to a TooManyRequests 429", async () => {
    const r = await call("/v1/limited");
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("60");
    expect(await r.json()).toEqual({ _tag: "TooManyRequests" });
  });
});
