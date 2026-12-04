# Spike 0006, question 6 (MCP), local: findings

**Date:** 2026-12-04. **Scope:** question 6 of
[spike 0006](../../../docs/spikes/0006-agent-api-on-the-platform.md): items
R9-L1 to R9-L6 of
[mcp-interface.md](../../../docs/research/mcp-interface.md), "Open for a local
test", plus the scratch checks that note already ran (§2.2, §2.3, §3.2, §4,
§5), now kept in the repo. Nothing ran on Cloudflare. No product code
changed. The parent thread merges these findings into `docs/`.

**Rerun** (from the repo root, after `npm ci`):

```sh
npx vitest run --config spikes/agent-api/local-mcp/vitest.config.ts --silent=false
npx tsc -p spikes/agent-api/local-mcp   # typechecks the probes
```

Each test prints what it saw as `OBSERVED <label> {…}`. The answers below quote
those lines. 14 tests, all passing, 3 runs in a row (about 5 s each).

## Setup

- **Runtime:** workerd through `@cloudflare/vitest-plugin` 1.10.2, using the
  repo's own pool (`vitest.config.ts`). That means real D1 migrations, the
  provisioning RPC to create organizations, inboxes, principals, credentials
  and grants, the real `AGENT_READ_LIMIT` / `AUTH_FAIL_LIMIT` Rate Limiting
  bindings, and the real `handleAgentFetch` for `/v1`.
- **New devDependencies, pinned exactly** (ADR 0003 style; the same versions as
  `spikes/identity/package.json` in spike 0005 and the note's scratch run):
  `agents` **0.34.1**, `@modelcontextprotocol/server` **2.4.0**, `zod`
  **4.6.7** (the SDK imports `zod/v4` at runtime; `agents` lists it as a
  peer). Spike 0005 installed them into `spikes/identity/` (its own
  `package.json`, `npm install` there). This spike puts them in the root
  `devDependencies` instead, so the probes run in the repo's pool with no
  extra step. `npm audit` reports 4 high findings. All of them are `ws` under
  `miniflare` (through `wrangler` and `@cloudflare/vitest-plugin`), and they
  exist without these packages too. Installing `agents` also pulls in
  `esbuild@0.28.2` and `core-js-pure`, whose install scripts `allowScripts`
  does not cover. They did not run, and nothing here needs them.
- **Files:** [`gate.ts`](gate.ts) (`authenticateRequest` plus the `/mcp` and
  `/v1` front door), [`server.ts`](server.ts) (the factory, Effect schemas
  through `toMcpSchema`, an in-memory message store and idempotency store),
  [`mcp.test.ts`](mcp.test.ts) (the probes), [`vitest.config.ts`](vitest.config.ts),
  [`tsconfig.json`](tsconfig.json).
- **Probe artefacts, not design:** `src/agent-api.ts` was not refactored. So
  the gate is a copy of the bearer middleware's logic, and gated `/v1`
  requests pass through `handleAgentFetch`, which authenticates and charges a
  second time. Messages live in an in-memory map, because the read API does
  not exist yet. Idempotency is an in-memory map; the design keeps it in the
  inbox DO.
- **Request shapes.** Modern lane: `MCP-Protocol-Version: 2026-07-28`,
  `Mcp-Method`, `Mcp-Name` (for `tools/call`), and
  `params._meta` = `{ "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {} }`. Legacy lane:
  `MCP-Protocol-Version: 2025-06-18` and a bare JSON-RPC request.

## Answers

| # | Question | Answer | Evidence |
| --- | --- | --- | --- |
| 1a | Same `401` + challenge on `/v1` and `/mcp` for missing, bad, expired and revoked tokens | **Yes, byte for byte, once the gate copies Effect's encoding.** Seven failure kinds (missing, `Bearer` with no token, `Basic`, malformed, unknown, expired, revoked), each sent to the real `/v1`, the gated `/v1`, and `/mcp` on both lanes: 28 responses, one distinct `{status, headers, body}`. The real `/v1` `401` is **not empty**. It is `content-type: application/json`, `content-length: 23`, `www-authenticate: Bearer realm="bnq-agent-inbox", error="invalid_token"`, body `{"_tag":"Unauthorized"}`. A shared gate has to emit exactly that (and `{"_tag":"TooManyRequests"}`, length 26, for `429`), including an explicit `Content-Length`. No `resource_metadata` anywhere. | `1. one gate … > answers every failed authentication…`; `OBSERVED 401 variants`. The first run, with an empty-bodied gate `401`, failed: 2 variants. |
| 1b | IP block list on both doors | **Yes, with one list in the gate.** 10 failures on `/mcp` plus 10 on `/v1` from one IP, then the 21st → `429`, `Retry-After: 60`. After that, a **valid** token from that IP gets `429` on both doors, and `env.CONTROL.prepare` is never called (refused before D1). The gate's `429` matches the real `/v1` `429` byte for byte. The `AUTH_FAIL_LIMIT` binding already counts across doors today, because both use the same key (the IP). Only the in-isolate `blockedUntil` map is per module: the real `/v1` still answered `200` to the valid token, because its own map was never written. Other IPs, and requests with no `CF-Connecting-IP`, are unaffected. | `1. … > shares the per-IP block list…`; `OBSERVED blocked IP` |
| 1c | `400` for a JSON-RPC array body | **Yes, from the gate, before the handler and before any charge.** A 2-element legacy batch, a modern-envelope batch and `[]` all get `400` `{"jsonrpc":"2.0","id":null,"error":{"code":-32600,…}}`, and the read limiter saw 0 calls. **Reconfirmed the reason:** the same 2-request batch sent straight to `handler.fetch` with `MCP-Protocol-Version: 2025-06-18` gets `200`, with SSE carrying **both** results (`id` 1 and 2). | `1. … > refuses a JSON-RPC array body…`; `OBSERVED batch through the gate`, `OBSERVED batch without the gate` |
| 1d | Read budget charged once per POST | **Yes: one charge per POST, keyed by `principalId`, on both lanes.** 7 POSTs (`server/discover`, `tools/list`, `tools/call` modern; `initialize`, `notifications/initialized`, `tools/list`, `tools/call` legacy) → statuses `[200,200,200,200,202,200,200]` and exactly 7 limiter calls, all with the principal id. **Contradicts the note's arithmetic (§5 rec. 1):** a 2025 client spends **two** extra units per conversation (`initialize` and the `notifications/initialized` POST, which returns `202`), not one. Still harmless at 600/60 s. A spent budget → `429`, `Retry-After: 60`, and the factory never runs. | `1. … > charges the read budget exactly once per POST…`; `OBSERVED statuses for 7 POSTs` |
| 2 | Not-found and no-grant byte-identical, with no attacker text | **Yes, on both lanes.** Five cases get the same body: message exists but no grant; granted inbox, no such message; another organization's inbox; no such inbox; attacker text (injection string plus bidi controls) as the `messageId`. Modern: `{"result":{"content":[{"type":"text","text":"{\"error\":\"not_found\"}"}],"isError":true,"resultType":"complete","_meta":{…serverInfo…}},"jsonrpc":"2.0","id":1}`. None contains the injection subject, the bidi filename (U+202E, U+2066, U+2069), the inbox ids or the message id. Positive control: a principal **with** the grant gets both hostile strings under `untrusted`, so the probe would see a leak. **Extra:** the SDK's input-validation error names the field and the allowed values, never the value sent (`state: Expected "processed" \| "ignored" \| "needs_human"`, with the injection string as `state`). | `2. … > are byte-identical…`, `> input validation errors name the field…`; `OBSERVED not-found bodies (modern\|legacy)`, `OBSERVED input validation error` |
| 3 | Idempotency key as a tool argument | **Works on both lanes.** Same key and same arguments → the identical `result` (`structuredContent` `{"messageId":"m1","state":"processed","write":1}`), and the write counter does not move. Same key with different arguments → `isError: true`, `{"error":"idempotency_conflict"}`. The same key from another principal is a new write: keys are scoped by principal, inbox and tool. A `read`-only inbox → `{"error":"forbidden"}`. A principal with no `act` grant anywhere has no act tool: JSON-RPC `-32602` "Tool set_message_state not found". **Order matters:** the probe looks up the key before checking that the message exists, so a replay returns the first result even if the message has since gone. The real design must choose this on purpose. | `3. …`; `OBSERVED idempotency (modern\|legacy)` |
| 4 | Does `listChanged: false` stop the SDK advertising it? What does `subscriptions/listen` do then? | **Yes, and it changes listen.** Default (a tool registered): `capabilities.tools = {listChanged: true}` in both `server/discover` and legacy `initialize`. With `new McpServer(info, { capabilities: { tools: { listChanged: false } } })`: `{listChanged: false}` on both lanes. (With no tools registered, `capabilities` is `{}`.) `subscriptions/listen` with `{notifications:{toolsListChanged:true}}`: **default** → `200` SSE, `notifications/subscriptions/acknowledged` echoing the filter, then the stream **stays open** (keep-alive 15 s by default); **`listChanged: false`** → `200` SSE, acknowledged with an **empty** filter `{}`, then the final result at once (`{"resultType":"complete","_meta":{"io.modelcontextprotocol/subscriptionId":1,…}}`), and the stream closes. **Recommend:** set `listChanged: false`. An idle listen never holds a Worker request open, and the in-memory bus problem (note §2.3) goes away. | `4. …`; `OBSERVED capabilities`, `OBSERVED subscriptions/listen` |
| 5 | A throwing factory → `-32603`, `500`, nothing leaked | **Yes, on both lanes and for every method tried** (`tools/list`, `tools/call`, `server/discover`). Status `500`, body `{"jsonrpc":"2.0","error":{"code":-32603,"message":"Internal server error"},"id":…}`. The error text, including the fake IP and `secret-detail`, is not in any body. `onerror` received the original `Error` each time (5 of 5). Difference: the modern lane echoes the request `id`; the **legacy lane answers `"id":null`**. | `5. …`; `OBSERVED factory throws` |
| 6a | `toStandardJSONSchemaV1(toStandardSchemaV1(s))` works; the plain form fails | **Confirmed.** Plain `toStandardJSONSchemaV1(s)` as `inputSchema` → `tools/list` is `500` `-32603` "Internal server error" on both lanes (legacy with `id: null`). Both adapters: `inputSchema` has `$schema` 2020-12, `type: "object"`, the annotation `description`, `additionalProperties: true`. `limit: 500` against `isBetween(1,100)` → tool error "limit: Expected a value between 1 and 100". **Typing correction for the note's helper:** `<S extends Schema.Top>` does not compile, because `toStandardSchemaV1` needs a decoder with no services. `<S extends Schema.Decoder<unknown>>` compiles, and the tool callbacks then get typed arguments. | `6. … > the plain … form breaks every request…`; `OBSERVED plain vs both`; `server.ts` `toMcpSchema` |
| 6b | `optionalKey` vs `optional` | **Confirmed.** `optional(Int)` advertises `anyOf [integer, null]` but rejects `null` ("Expected number \| undefined"). `optionalKey(Int)` advertises `integer` (not required) and rejects `null`. `optionalKey(NullOr(Int))` advertises `anyOf [integer, null]` and accepts `null`. Absent is accepted by all three. An unknown extra argument is accepted and dropped from the decoded arguments (`{}`). | `6. … > optional advertises null…`; `OBSERVED optional variants` |
| 6c | Output schema with a transform (`Schema.Date`) | **The note's suspicion is confirmed in general, with a nuance for dates.** The SDK advertises `outputSchema` from the **type** side (`standardSchemaToJsonSchema(…, "output")`) but validates `structuredContent` by **decoding**, which expects the **encoded** side. `Schema.Date` (no transform; type = encoded = `Date`) advertises `{type:"string"}`, passes only with a `Date` object (an ISO string → "Expected a valid Date"), and goes out as an ISO string after JSON serialisation. Consistent on the wire. `Schema.DateFromString` advertises `{type:"string"}` and passes only with the ISO **string** (a `Date` → "Expected string"). Also consistent on the wire, but the handler must return the encoded form, not the decoded type. **`Schema.NumberFromString`** shows a real mismatch: it advertises `anyOf [number, string enum Infinity/-Infinity/NaN]`, but the only value that passes is the string `"5"`, which goes out as `{"at":"5"}` and violates the advertised schema. `structuredContent` is typed `Record<string, unknown>`, so TypeScript catches none of this. Same on both lanes. **Rule stands:** output structs stay JSON-native, or at least free of transforms whose encoded and type JSON Schemas differ. | `6. … > output schemas with transforms…`; `OBSERVED transform output schemas` |
| 7 | Both protocol lanes | **Confirmed.** Same tool list for the same principal on both lanes (`[get_message, set_message_state]` with `act`, `[get_message]` with read only; the per-principal list works). No `mcp-session-id` on either lane. The modern lane answers `application/json`; the legacy lane answers `text/event-stream`. `server/discover` → `supportedVersions:["2026-07-28"]`, `ttlMs:0`, `cacheScope:"private"`. `initialize` → `protocolVersion:"2025-06-18"`. A modern `tools/call` without `Mcp-Name` → `400` `-32020` ("the required Mcp-Name header is absent"). | `8. both protocol lanes`; `OBSERVED lanes` |
| 8 | Host and origin checks: `allowedHostnames`, `allowedOriginHostnames: []`, `corsOptions: false` | **Confirmed.** With all three set: spoofed `Host: evil.test` → `403` `-32000` "Invalid Host: evil.test". **Any** `Origin` → `403` "Invalid Origin", including our own host and `http://localhost:3000`. No `access-control-*` header on any response. `GET /mcp` → `405`. An authenticated `OPTIONS` with an `Origin` → `403`. Defaults on a custom domain (no options): spoofed `Host` → `200` (no Host check), CORS `access-control-allow-origin: *`; a foreign `Origin` → `403` even by default. **Ordering:** the gate runs first, so without a valid token every one of these (`OPTIONS` preflights included) is a `401`. That is fine with no browser clients. | `7. host, origin and CORS options`; `OBSERVED host/origin/cors` |

## Per item: confirms or contradicts the note

| Note item | Verdict |
| --- | --- |
| R9-L1 the gate (Summary 5, §3.4, §5 rec. 1) | **Confirms**, with two corrections. (a) "The same `401`" means reproducing Effect's encoded `{"_tag":"Unauthorized"}` JSON body with an explicit `Content-Length`, not a bare `401`; the same holds for the `429`. (b) A 2025-lane client costs two extra read units per conversation (`initialize` plus the `notifications/initialized` POST), not one. |
| R9-L2 tool errors | **Confirms.** Also: SDK input-validation errors do not echo the value sent. |
| R9-L3 idempotency on the MCP path | **Confirms** (semantics as the note states; the store here is in memory). Open for the design: key lookup before or after the existence and grant checks. |
| R9-L4 `listChanged` | **Answers the "Unconfirmed".** The default is `true`. `listChanged: false` is honoured on both lanes and makes `subscriptions/listen` close at once instead of holding the request open. Recommend setting it. |
| R9-L5 factory failure | **Confirms** (`-32603`, `500`, no leak, `onerror` gets the error). New: the legacy lane's error has `id: null`. |
| R9-L6 transform schemas | **Confirms the mismatch** for transforms whose encoded and type JSON Schemas differ (`NumberFromString`). For dates there is no wire-level mismatch, but `DateFromString` requires the handler to return the encoded string. The note's rule (JSON-native output structs) stands. |
| §4 adapters, `optional`/`optionalKey` (scratch run) | **Confirms** every row of the §4 table. Correction: the helper's type parameter must be `Schema.Decoder<unknown>`, not `Schema.Top`. |
| §2.2 host, origin, CORS (scratch run) | **Confirms.** Also: with `allowedOriginHostnames: []`, even a same-host or localhost `Origin` is refused. |
| §2.3 / §3.2 lanes, per-principal list, `Mcp-Name` (scratch run) | **Confirms.** |
| §5 legacy batches (scratch run) | **Confirms**: without the gate, the legacy lane runs every request in a batch. |

## Noticed outside the scope

- **Pre-existing bug in the root `vitest.config.ts`.** Line 39 calls
  `isInboxRefusal(error)`, which is not defined or imported anywhere in the
  repo. It has been undefined since cb6910c ("#21: Inbox DO provisioned
  marker"). `npm test` passes because the hook runs only when an unhandled
  error occurs. When one does, the filter throws `ReferenceError` instead of
  ignoring inbox refusals. `tsc` misses it because neither tsconfig includes
  `vitest.config.ts`. Not fixed here, since it is product test config.
