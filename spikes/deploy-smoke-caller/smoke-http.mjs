// HTTP smoke test of a deployed agent API (first Agent API deploy). Needs
// INBOX_ID, AGENT_API_SMOKE_READER_TOKEN (read grant), AGENT_API_SMOKE_ACTOR_TOKEN
// (read + act) and, for the needsHuman check, SMOKE_CALLER_URL and
// AGENT_API_SMOKE_PROBE_KEY. ATTACHMENT_SHA256 optionally checks the download.
// Prints one line per check; exits 1 when any fails.
import { createHash } from "node:crypto";
import { call } from "./http.mjs";
import { rpc } from "./rpc.mjs";

const I = process.env.INBOX_ID;
const R = "AGENT_API_SMOKE_READER_TOKEN", A = "AGENT_API_SMOKE_ACTOR_TOKEN";
const results = [];
const check = (name, pass, evidence) => { results.push(pass); console.log(`${pass ? "PASS" : "FAIL"} ${name} — ${evidence}`); };
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const run = `${Date.now()}`;

// Reads
let r = await call(R, "GET", "/v1/inboxes");
check("list inboxes", r.status === 200 && r.data.inboxes?.some((x) => x.id === I), `${r.status} ${r.ms}ms ${r.data.inboxes?.length} inbox(es), scopes ${JSON.stringify(r.data.inboxes?.[0]?.scopes)}`);
r = await call(R, "GET", `/v1/inboxes/${I}`);
check("inbox detail", r.status === 200, `${r.status} ${r.ms}ms keys ${Object.keys(r.data).join(",")}`);
const unknown = await call(R, "GET", `/v1/inboxes/00000000-0000-4000-8000-000000000000`);
check("unknown inbox is 404", unknown.status === 404, `${unknown.status} ${JSON.stringify(unknown.data)}`);
r = await call(R, "GET", `/v1/inboxes/${I}/messages`);
const messages = r.data.messages ?? [];
check("list messages", r.status === 200 && messages.length >= 3, `${r.status} ${r.ms}ms ${messages.length} messages, subjects ${JSON.stringify(messages.map((m) => m.untrusted.subject.value))}`);
r = await call(R, "GET", `/v1/inboxes/${I}/feed?limit=2`);
const page2 = await call(R, "GET", `/v1/inboxes/${I}/feed?cursor=${encodeURIComponent(r.data.cursor)}&limit=10`);
check("feed (two pages)", r.status === 200 && r.data.has_more === true && page2.status === 200 && r.data.messages.length + page2.data.messages.length === messages.length,
  `${r.status} ${r.ms}ms page 1 ${r.data.messages?.length} (has_more ${r.data.has_more}), page 2 ${page2.data.messages?.length} (has_more ${page2.data.has_more}) seq ${JSON.stringify([...r.data.messages, ...page2.data.messages].map((m) => m.delivery_sequence))}`);
const withAttachment = messages.find((m) => m.attachment_count > 0);
const plain = messages.find((m) => /pelican/.test(m.untrusted.subject.value));
if (withAttachment === undefined || plain === undefined) {
  check("expected test mail present", false, `attachment message ${withAttachment !== undefined}, pelican message ${plain !== undefined}`);
  process.exit(1);
}
r = await call(R, "GET", `/v1/inboxes/${I}/messages/${withAttachment.id}`);
const att = r.data.attachments?.[0];
check("read message", r.status === 200 && att !== undefined, `${r.status} ${r.ms}ms text ${JSON.stringify(r.data.untrusted?.text?.value ?? r.data.text ?? "").slice(0, 80)}… attachment ${JSON.stringify(att)}`);
r = await call(R, "GET", `/v1/inboxes/${I}/search?q=pelican`);
check("search (body word)", r.status === 200 && r.data.messages.length === 1 && r.data.messages[0].id === plain.id, `${r.status} ${r.ms}ms ${r.data.messages?.length} hit(s)`);
r = await call(R, "GET", `/v1/inboxes/${I}/search?q=invoice&in=attachments`);
check("search (attachment filename)", r.status === 200 && r.data.messages.length === 1 && r.data.messages[0].id === withAttachment.id, `${r.status} ${r.ms}ms ${r.data.messages?.length} hit(s)`);
const full = await call(R, "GET", `/v1/inboxes/${I}/messages/${withAttachment.id}/attachments/${att.index}`);
check("attachment download (full)", full.status === 200 && full.data.length === att.size && (!process.env.ATTACHMENT_SHA256 || sha(full.data) === process.env.ATTACHMENT_SHA256),
  `${full.status} ${full.ms}ms ${full.data.length} bytes, content-length ${full.headers.get("content-length")}, type ${full.headers.get("content-type")}, sha256 ${process.env.ATTACHMENT_SHA256 ? (sha(full.data) === process.env.ATTACHMENT_SHA256 ? "matches sent file" : "DIFFERS") : sha(full.data).slice(0, 16)}`);
const ranged = await call(R, "GET", `/v1/inboxes/${I}/messages/${withAttachment.id}/attachments/${att.index}`, { headers: { range: "bytes=100-199" } });
check("attachment download (range)", ranged.status === 206 && ranged.data.length === 100 && ranged.headers.get("content-range") === `bytes 100-199/${att.size}` && Buffer.from(ranged.data).equals(Buffer.from(full.data.subarray(100, 200))),
  `${ranged.status} ${ranged.ms}ms ${ranged.data.length} bytes, content-range ${ranged.headers.get("content-range")}`);
const badRange = await call(R, "GET", `/v1/inboxes/${I}/messages/${withAttachment.id}/attachments/${att.index}`, { headers: { range: `bytes=${att.size + 10}-` } });
check("attachment range past end is 416", badRange.status === 416, `${badRange.status}`);

// Acts
const m = withAttachment.id;
r = await call(A, "POST", `/v1/inboxes/${I}/messages/${m}/state`, { body: { state: "processed" }, headers: { "idempotency-key": `smoke-state-${run}` } });
check("set state", r.status === 200, `${r.status} ${r.ms}ms ${JSON.stringify(r.data).slice(0, 200)}`);
r = await call(A, "POST", `/v1/inboxes/${I}/messages/${m}/labels`, { body: { add: ["smoke", "invoice"] }, headers: { "idempotency-key": `smoke-labels-${run}` } });
check("change labels", r.status === 200, `${r.status} ${r.ms}ms ${JSON.stringify(r.data).slice(0, 200)}`);
const decision = { summary: "Invoice 4471 recorded for payment on Friday.", data: { invoice: "4471", amount_known: false }, labels: { add: ["payable"] } };
const d1 = await call(A, "POST", `/v1/inboxes/${I}/messages/${m}/decisions`, { body: decision, headers: { "idempotency-key": `smoke-decision-${run}` } });
check("record decision", d1.status === 201, `${d1.status} ${d1.ms}ms decision ${d1.data.decision?.id}, message version ${JSON.stringify(d1.data.message?.version ?? d1.data)}`.slice(0, 300));
const d2 = await call(A, "POST", `/v1/inboxes/${I}/messages/${m}/decisions`, { body: decision, headers: { "idempotency-key": `smoke-decision-${run}` } });
// A replay is the stored result with `replayed: true`; nothing else may differ.
const same = JSON.stringify({ ...d2.data, replayed: false }) === JSON.stringify(d1.data);
check("decision replay (same key, same body)", d2.status === 201 && d1.data.replayed === false && d2.data.replayed === true && same, `${d2.status} ${d2.ms}ms replayed ${d2.data.replayed}, otherwise identical: ${same}`);
const d3 = await call(A, "POST", `/v1/inboxes/${I}/messages/${m}/decisions`, { body: { ...decision, summary: "Different." }, headers: { "idempotency-key": `smoke-decision-${run}` } });
check("same key, different body is refused", d3.status >= 400 && d3.status < 500, `${d3.status} ${JSON.stringify(d3.data).slice(0, 160)}`);
r = await call(A, "GET", `/v1/inboxes/${I}/messages/${m}/decisions`);
check("list decisions", r.status === 200 && r.data.decisions?.length >= 1, `${r.status} ${r.ms}ms ${r.data.decisions?.length} decision(s)`);
r = await call(R, "POST", `/v1/inboxes/${I}/messages/${m}/state`, { body: { state: "ignored" }, headers: { "idempotency-key": `smoke-ro-${run}` } });
check("read-only principal cannot act (403)", r.status === 403, `${r.status} ${JSON.stringify(r.data)}`);
r = await call(A, "POST", `/v1/inboxes/${I}/messages/${plain.id}/state`, { body: { state: "needs_human" }, headers: { "idempotency-key": `smoke-nh-${run}` } });
check("set needs_human", r.status === 200, `${r.status} ${r.ms}ms`);
const status = await rpc("getInboxStatus", { inboxId: I });
check("getInboxStatus needsHuman (via service binding)", status.result?.ok && status.result.needsHuman >= 1,
  `rpc ${status.ms}ms ${JSON.stringify({ needsHuman: status.result?.needsHuman, delivered: status.result?.delivered, quarantine: status.result?.quarantine?.messages, overQuota: status.result?.overQuota })}`);
const bad = await fetch(`${process.env.AGENT_URL ?? "https://agent-inbox.quickcloud.dev"}/v1/inboxes`, { headers: { authorization: "Bearer bnq_not_a_real_token" } });
check("bad token is 401 with challenge", bad.status === 401 && /Bearer/.test(bad.headers.get("www-authenticate") ?? ""), `${bad.status} ${bad.headers.get("www-authenticate")}`);

const failed = results.filter((p) => !p).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
