#!/usr/bin/env node
// Spike 0007 (throwaway): what reached the spike inbox (delivered and quarantined), to
// confirm Monitor and Issues notifications by email. Needs INBOX_ID,
// AGENT_API_SMOKE_READER_TOKEN, SMOKE_CALLER_URL, AGENT_API_SMOKE_PROBE_KEY.
import { call } from "../deploy-smoke-caller/http.mjs";
import { rpc } from "../deploy-smoke-caller/rpc.mjs";
const I = process.env.INBOX_ID;
const list = await call("AGENT_API_SMOKE_READER_TOKEN", "GET", `/v1/inboxes/${I}/messages`);
for (const m of list.data.messages ?? []) console.log("delivered", m.received_at ?? m.delivered_at ?? "", JSON.stringify(m.untrusted?.from ?? m.from ?? ""), JSON.stringify(m.untrusted?.subject?.value));
const q = await rpc("listQuarantine", { inboxId: I });
for (const m of q.result?.messages ?? q.result?.items ?? []) console.log("quarantined", JSON.stringify(m).slice(0, 400));
if (!q.result?.ok) console.log("listQuarantine", JSON.stringify(q).slice(0, 300));
