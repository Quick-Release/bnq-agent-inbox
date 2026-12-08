/**
 * Attachment download (spec #36, ticket #42) through the Worker's `fetch`:
 * `GET /v1/inboxes/:inboxId/messages/:messageId/attachments/:index` with an
 * optional single byte range, and the metadata-only MCP
 * `get_attachment_info` tool. Mail is ingested through the real mail
 * handlers; bytes come from the real local R2 binding.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import * as OpenApi from "effect/http-api/OpenApi";
import { AgentApi } from "../src/agent-api.ts";
import { inboxStub } from "../src/inbox-do.ts";
import { attachmentKey } from "../src/mail-keys.ts";
import { agent, freshIp, HOST, ok } from "./agent-test-helpers.ts";
import { callTool, LANES, mcpFetch, readRpc, rpc, toolResult } from "./mcp-test-helpers.ts";
import { attachmentPart, deliverRaw, multipartMail, NOT_FOUND, outward, readableInbox, SENDER } from "./agent-mail-helpers.ts";

const download = (token: string, inboxId: string, messageId: string, index: number | string, headers: Record<string, string> = {}) =>
  exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages/${messageId}/attachments/${index}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp(), ...headers },
  }));

/** `length` bytes that differ at every position modulo 256, as a binary string the MIME helpers can base64. */
const binaryContent = (length: number) => String.fromCharCode(...Array.from({ length }, (_, i) => (i * 7 + 3) & 0x7f));

const bytesOf = (content: string) => new TextEncoder().encode(content);

const sha256Hex = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A message from `SENDER` with the given attachments; returns its id. */
const deliverAttachments = async (address: string, attachments: ReadonlyArray<{ filename: string; type: string; content: string }>) =>
  deliverRaw(address, multipartMail(address, [`From: <${SENDER}>`, "Subject: files"], "see attached",
    attachments.map(({ filename, type, content }) => attachmentPart(filename, type, content))));

describe("downloading an attachment over HTTP", () => {
  it("streams the whole attachment as octet-stream with a safe disposition, nosniff, no-store and its length", async () => {
    const { inbox, reader } = await readableInbox();
    const content = binaryContent(3000);
    const id = await deliverAttachments(inbox.address, [{ filename: "report.pdf", type: "application/pdf", content }]);

    const response = await download(reader.token, inbox.id, id, 0);

    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "application/octet-stream",
      "content-length": "3000",
      "content-disposition": 'attachment; filename="report.pdf"',
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "accept-ranges": "bytes",
      etag: `"${await sha256Hex(bytesOf(content))}"`,
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytesOf(content));
  });

  it("serves a satisfiable single range as 206 with Content-Range and the range's length", async () => {
    const { inbox, reader } = await readableInbox();
    const content = bytesOf(binaryContent(3000));
    const id = await deliverAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: binaryContent(3000) }]);

    const cases: ReadonlyArray<[range: string, first: number, last: number]> = [
      ["bytes=100-1123", 100, 1123],
      ["bytes=2990-", 2990, 2999],
      ["bytes=-10", 2990, 2999],
      ["bytes=2900-999999", 2900, 2999],
      ["bytes=0-0", 0, 0],
      ["bytes=-5000", 0, 2999],
      ["Bytes=7-9", 7, 9],
    ];
    for (const [range, first, last] of cases) {
      const response = await download(reader.token, inbox.id, id, 0, { range });
      expect(response.status, range).toBe(206);
      expect(response.headers.get("content-range"), range).toBe(`bytes ${first}-${last}/3000`);
      expect(response.headers.get("content-length"), range).toBe(String(last - first + 1));
      expect(response.headers.get("content-type"), range).toBe("application/octet-stream");
      expect(response.headers.get("content-disposition"), range).toBe('attachment; filename="a.bin"');
      expect(new Uint8Array(await response.arrayBuffer()), range).toEqual(content.slice(first, last + 1));
    }
  });

  it("answers 416 with the size for an unsatisfiable range and for more than one range", async () => {
    const { inbox, reader } = await readableInbox();
    const id = await deliverAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: binaryContent(3000) }]);

    for (const range of ["bytes=3000-", "bytes=3000-3005", "bytes=-0", "bytes=0-1,5-9", "bytes=0-1, 2990-"]) {
      const response = await download(reader.token, inbox.id, id, 0, { range });
      expect(response.status, range).toBe(416);
      expect(response.headers.get("content-range"), range).toBe("bytes */3000");
      expect(response.headers.get("content-type"), range).toBe("application/json");
      expect(await response.text(), range).toBe('{"_tag":"RangeNotSatisfiable","code":"range_not_satisfiable"}');
    }
  });

  it("ignores a Range header in another unit or with invalid syntax and serves the whole attachment", async () => {
    const { inbox, reader } = await readableInbox();
    const content = bytesOf(binaryContent(3000));
    const id = await deliverAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: binaryContent(3000) }]);

    for (const range of ["items=0-1", "bytes=abc", "bytes=9-2", "bytes=", "bytes 0-1", "bytes=0-1,x", "BYTES = 7 - 9", "bytes=--1"]) {
      const response = await download(reader.token, inbox.id, id, 0, { range });
      expect(response.status, range).toBe(200);
      expect(response.headers.get("content-range"), range).toBeNull();
      expect(response.headers.get("content-length"), range).toBe("3000");
      expect(new Uint8Array(await response.arrayBuffer()), range).toEqual(content);
    }
  });

  it("builds the disposition from the cleaned filename: tabs and paths stripped, an ASCII fallback and an RFC 8187 name", async () => {
    const { inbox, reader } = await readableInbox();
    const names: ReadonlyArray<[raw: string, disposition: string]> = [
      ["relatório\tfinal.pdf", `attachment; filename="relat_riofinal.pdf"; filename*=UTF-8''relat%C3%B3riofinal.pdf`],
      ['../../x "q";.pdf', `attachment; filename="x__q__.pdf"; filename*=UTF-8''x%20%22q%22%3B.pdf`],
      ["it's (1)*.txt", `attachment; filename="it_s__1__.txt"; filename*=UTF-8''it%27s%20%281%29%2A.txt`],
      ["100%.txt", `attachment; filename="100_.txt"; filename*=UTF-8''100%25.txt`],
      ["\u202egnp.exe", `attachment; filename="gnp.exe"`],
    ];
    const id = await deliverAttachments(inbox.address, names.map(([filename]) => ({ filename, type: "text/plain", content: "x" })));

    for (const [index, [raw, disposition]] of names.entries()) {
      const response = await download(reader.token, inbox.id, id, index);
      expect(response.headers.get("content-disposition"), raw).toBe(disposition);
      await response.arrayBuffer();
    }
  });

  it("answers the same not_found for no grant, unknown or quarantined mail, a missing index, another inbox's mail and a deleting inbox", async () => {
    const { org, inbox, reader } = await readableInbox();
    const file = [{ filename: "a.bin", type: "application/octet-stream", content: binaryContent(100) }];
    const delivered = await deliverAttachments(inbox.address, file);
    const quarantined = await deliverRaw(inbox.address, multipartMail(inbox.address, ["From: <stranger@outside.test>", "Subject: held"],
      "held", [attachmentPart("held.bin", "application/octet-stream", "held")]));
    const outsider = await agent(org);
    const elsewhere = await readableInbox();
    const foreign = await deliverAttachments(elsewhere.inbox.address, file);

    const answers = [
      await download(outsider.token, inbox.id, delivered, 0),
      await download(outsider.token, inbox.id, delivered, 0, { range: "bytes=999-" }),
      await download(reader.token, inbox.id, crypto.randomUUID(), 0),
      await download(reader.token, inbox.id, quarantined, 0),
      await download(reader.token, inbox.id, quarantined, 0, { range: "bytes=999-" }),
      await download(reader.token, inbox.id, delivered, 1),
      await download(reader.token, inbox.id, foreign, 0),
      await download(reader.token, elsewhere.inbox.id, foreign, 0),
    ];
    // The inbox DO is deleting while D1 still shows the inbox and its grant.
    await inboxStub(env, inbox.id).markDeleting();
    answers.push(await download(reader.token, inbox.id, delivered, 0));

    for (const answer of answers) expect(await outward(answer)).toEqual(NOT_FOUND);
  });

  it("refuses an index that is not a non-negative integer with an empty 400", async () => {
    const { inbox, reader } = await readableInbox();
    const id = await deliverAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: "x" }]);
    for (const index of ["-1", "abc", "1.5"]) {
      const response = await download(reader.token, inbox.id, id, index);
      expect({ status: response.status, body: await response.text() }, index).toEqual({ status: 400, body: "" });
    }
  });

  it("keeps a paused inbox's attachments downloadable", async () => {
    const { org, inbox, reader } = await readableInbox();
    const id = await deliverAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: "paused" }]);
    ok(await org.pauseInbox(inbox.id));
    const response = await download(reader.token, inbox.id, id, 0);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("paused");
  });
});

describe("download accounting", () => {
  type Counter = { day: string; principal_id: string; operation: string; reads: number };
  type Access = { message_id: string; principal_id: string; kind: string; first_at: number; last_at: number };

  const accounting = (inboxId: string) =>
    runInDurableObject(env.INBOX.getByName(inboxId), (_instance, state) => ({
      counters: state.storage.sql.exec<Counter>("SELECT day, principal_id, operation, reads FROM read_counters").toArray(),
      access: state.storage.sql.exec<Access>("SELECT message_id, principal_id, kind, first_at, last_at FROM message_access").toArray(),
    }));

  it("counts served downloads and records first and last attachment access per principal and message, not refusals", async () => {
    const { org, inbox, reader } = await readableInbox();
    const refused = await agent(org);
    ok(await org.setGrant(refused.principalId, inbox.id, ["read"]));
    const id = await deliverAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: binaryContent(100) }]);
    const today = new Date().toISOString().slice(0, 10);

    const before = Date.now();
    expect((await download(reader.token, inbox.id, id, 0)).status).toBe(200);
    const first = (await accounting(inbox.id)).access[0]!;
    expect((await download(reader.token, inbox.id, id, 0, { range: "bytes=0-9" })).status).toBe(206);
    expect((await download(refused.token, inbox.id, id, 0, { range: "bytes=500-" })).status).toBe(416);
    expect((await download(refused.token, inbox.id, id, 3)).status).toBe(404);

    const { counters, access } = await accounting(inbox.id);
    expect(counters).toEqual([{ day: today, principal_id: reader.principalId, operation: "download_attachment", reads: 2 }]);
    expect(access).toEqual([{ message_id: id, principal_id: reader.principalId, kind: "attachment", first_at: first.first_at, last_at: access[0]!.last_at }]);
    expect(first.first_at).toBeGreaterThanOrEqual(before);
    expect(access[0]!.last_at).toBeGreaterThanOrEqual(first.last_at);
  });

  it("answers 404 without counting or recording access when storage no longer holds the bytes", async () => {
    const { inbox, reader } = await readableInbox();
    const id = await deliverAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: binaryContent(100) }]);
    await env.MAIL.delete(attachmentKey(inbox.id, id, 0));

    expect(await outward(await download(reader.token, inbox.id, id, 0))).toEqual(NOT_FOUND);
    expect(await outward(await download(reader.token, inbox.id, id, 0, { range: "bytes=0-9" }))).toEqual(NOT_FOUND);

    expect(await accounting(inbox.id)).toEqual({ counters: [], access: [] });
  });
});

describe("get_attachment_info over MCP", () => {
  it.each(LANES)("returns the cleaned metadata get_message shows and the HTTP path, never the bytes (%s lane)", async (lane) => {
    const { inbox, reader } = await readableInbox();
    const secret = "SECRET-ATTACHMENT-BYTES";
    const id = await deliverAttachments(inbox.address, [
      { filename: "notes.txt", type: "text/plain", content: "first" },
      { filename: "../\u202einvoice\t.exe", type: "application/x-msdownload", content: secret },
    ]);

    const response = await mcpFetch(callTool("get_attachment_info", { inboxId: inbox.id, messageId: id, index: 1 }, { lane, token: reader.token }));
    const raw = await response.clone().text();
    const tool = await toolResult(response);
    const message = await (await exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inbox.id}/messages/${id}`, {
      headers: { authorization: `Bearer ${reader.token}`, "cf-connecting-ip": freshIp() },
    }))).json() as { attachments: unknown[] };

    expect(tool).toEqual({ ...message.attachments[1] as object, http_path: `/v1/inboxes/${inbox.id}/messages/${id}/attachments/1` });
    expect(tool).toMatchObject({
      index: 1,
      size: secret.length,
      risky: true,
      untrusted: { filename: { value: "invoice.exe", flags: ["controls_stripped", "bidi_stripped", "path_stripped"] } },
    });
    for (const leak of [secret, btoa(secret), "r2_key", "http://", "https://"]) expect(raw).not.toContain(leak);

    const download_ = await download(reader.token, inbox.id, id, 1);
    expect(await download_.text()).toBe(secret);
  });

  it.each(LANES)("answers not_found for no grant, unknown mail and a missing index (%s lane)", async (lane) => {
    const { org, inbox, reader } = await readableInbox();
    const id = await deliverAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: "x" }]);
    const outsider = await agent(org);

    const results = [
      await readRpc(await mcpFetch(callTool("get_attachment_info", { inboxId: inbox.id, messageId: id, index: 0 }, { lane, token: outsider.token }))),
      await readRpc(await mcpFetch(callTool("get_attachment_info", { inboxId: inbox.id, messageId: crypto.randomUUID(), index: 0 }, { lane, token: reader.token }))),
      await readRpc(await mcpFetch(callTool("get_attachment_info", { inboxId: inbox.id, messageId: id, index: 1 }, { lane, token: reader.token }))),
    ];
    for (const result of results) {
      expect(result.result).toMatchObject({ isError: true, content: [{ type: "text", text: '{"error":"not_found"}' }] });
      expect(result.result.structuredContent).toBeUndefined();
    }
  });

  it.each(LANES)("is listed as a read-only tool with the index bound (%s lane)", async (lane) => {
    const { reader } = await readableInbox();
    const { result } = await readRpc(await mcpFetch(rpc("tools/list", {}, { lane, token: reader.token })));
    const tool = result.tools.find((candidate: { name: string }) => candidate.name === "get_attachment_info");
    expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(tool.inputSchema).toMatchObject({ type: "object", required: ["inboxId", "messageId", "index"], properties: { index: { minimum: 0 } } });
    expect(tool.outputSchema).toMatchObject({ type: "object", required: expect.arrayContaining(["index", "http_path", "untrusted"]) });
  });

  it("counts a metadata read without recording attachment access", async () => {
    const { inbox, reader } = await readableInbox();
    const id = await deliverAttachments(inbox.address, [{ filename: "a.bin", type: "application/octet-stream", content: "x" }]);
    await toolResult(await mcpFetch(callTool("get_attachment_info", { inboxId: inbox.id, messageId: id, index: 0 }, { token: reader.token })));

    const { counters, access } = await runInDurableObject(env.INBOX.getByName(inbox.id), (_instance, state) => ({
      counters: state.storage.sql.exec("SELECT principal_id, operation, reads FROM read_counters").toArray(),
      access: state.storage.sql.exec("SELECT * FROM message_access").toArray(),
    }));
    expect(counters).toEqual([{ principal_id: reader.principalId, operation: "get_attachment_info", reads: 1 }]);
    expect(access).toEqual([]);
  });
});

describe("published HTTP schema", () => {
  it("documents the download with its path parameters, the streamed 200, the declared 206, the 416 and the 404", () => {
    const spec = OpenApi.fromApi(AgentApi) as unknown as { paths: Record<string, { get: Record<string, any> }> };
    const operation = spec.paths["/v1/inboxes/{inboxId}/messages/{messageId}/attachments/{index}"]!.get;
    expect(operation["parameters"].map((parameter: { name: string; in: string }) => `${parameter.in}:${parameter.name}`).sort())
      .toEqual(["path:inboxId", "path:index", "path:messageId"]);
    expect(Object.keys(operation["responses"]).sort()).toEqual(["200", "206", "401", "404", "416", "429"]);
    for (const status of ["200", "206"]) {
      expect(operation["responses"][status].content["application/octet-stream"], status).toMatchObject({ schema: { type: "string", format: "binary" } });
    }
  });
});

