#!/usr/bin/env node
// Spike 0007 (throwaway): one agent read of each kind, for event sizes and for
// what the invocation log records (search terms in `q`). Needs INBOX_ID and
// AGENT_API_SMOKE_READER_TOKEN (from `sigillo run`); reuses the smoke client.
import { call } from "../deploy-smoke-caller/http.mjs";
const I = process.env.INBOX_ID;
const R = "AGENT_API_SMOKE_READER_TOKEN";
const marker = process.argv[2] ?? `spike0007marker${Date.now()}`;
const list = await call(R, "GET", `/v1/inboxes/${I}/messages`);
console.log(new Date().toISOString(), "list", list.status, list.data.messages?.length);
const first = list.data.messages?.[0];
if (first) {
  const read = await call(R, "GET", `/v1/inboxes/${I}/messages/${first.id}`);
  console.log(new Date().toISOString(), "read", read.status, first.untrusted?.subject?.value);
}
const search = await call(R, "GET", `/v1/inboxes/${I}/search?q=${encodeURIComponent(marker)}`);
console.log(new Date().toISOString(), "search", search.status, search.data.messages?.length, "q =", marker);
