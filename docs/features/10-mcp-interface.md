# 10 — MCP interface

**Status:** researched (step 9, 2026-12-04):
[mcp-interface.md](../research/mcp-interface.md). Checked in [spike 0006](../spikes/0006-agent-api-on-the-platform.md) (done
2026-12-04): the shared gate, tool errors, idempotency, `listChanged: false`
and the schema adapters locally; Claude Code (2026-07-28 lane) and Codex
(2025 lane, so keep it) against a deployed probe. claude.ai and the Messages
API connector were not exercised.

## ChatGPT pilot (2026-12-16)

[Add custom MCP server](../clients/chatgpt.md) uses the separate OAuth
resource `/dot/mcp` with four read tools for one inbox. [ADR 0014](../adr/0014-private-dot-oauth.md)
defines the grant and [ADR 0015](../adr/0015-chatgpt-custom-mcp.md) covers
onboarding. The original research below describes the bearer API at `/mcp`.

## What it must do

Expose the read and action APIs as MCP tools, so agents can use an inbox
without custom HTTP code. Use the stateless `createMcpHandler` from the
`agents` SDK (`McpAgent` is deprecated), with the same credentials and scopes
as the HTTP API (ADR 0006). Do not use Effect's MCP HTTP transport on Workers
(in-memory sessions).

## What the research found

- **Plain bearer reaches the clients that matter.** claude.ai custom
  connectors (web, Desktop, mobile, Cowork) accept a fixed
  `Authorization: Bearer …` value through "Request headers" on every plan;
  so do Claude Code, the Messages API MCP connector, Codex, Cursor and VS
  Code. ChatGPT accepts only OAuth or no auth. A claude.ai connector's
  authentication cannot be edited after it is added, so rotating its token
  means removing and re-adding it (an Owner on Team and Enterprise). Sources
  in the note §1.
- **OAuth discovery** is confined to the Dot resource. A `401` from
  `/mcp` must omit `resource_metadata`.
- **Transport:** MCP 2026-07-28 is stateless (no sessions, no `initialize`,
  no GET stream, no batching). `@modelcontextprotocol/server` 2.4.0 serves it
  plus a stateless lane for 2025-era clients; both worked in a local check.
- **Auth gate:** our own gate in front of `createMcpHandler`, shared with
  `/v1`, rather than `requireBearerAuth`: the SDK verifier cannot see the
  client IP (the per-IP failed-auth limit) and refuses tokens without
  `expiresAt`. The gate refuses JSON-RPC batch bodies (the 2025 lane still
  accepts them), so one request cannot run many calls for one charge.
- **Handler options** for a custom domain: `allowedHostnames`,
  `allowedOriginHostnames: []`, `corsOptions: false` (the default allows any
  origin).
- **Schemas:** Effect Schema works as tool input and output schemas only
  through `toStandardJSONSchemaV1(toStandardSchemaV1(s))`; use
  `Schema.optionalKey`, not `optional` (ADR 0003).
- **Tools** mirror the HTTP API; a per-principal tool list is allowed by the
  spec, so act tools are registered only for principals with an `act` grant.
  (Amended 2026-12-19, ADR 0018: `delete_message`, `destructiveHint: true`,
  only for principals with a `delete` grant; never on the Dot resource.)
  Annotations are set explicitly (the spec defaults `destructiveHint` and
  `openWorldHint` to true). Not-found and no-grant give the same tool error.
  No resources or prompts in v1; `/mcp` on the agent API's hostname.

## Original decisions for the grilling

Credential lifetime for claude.ai connectors (365 days recommended);
ChatGPT unsupported in v1 or OAuth now; attachment bytes over MCP (metadata
and the HTTP path recommended); keep the 2025 lane; `add_labels` and
`remove_labels` or `set_labels`; the hostname (not `api`). Details in the
note's "Decisions for the user".
