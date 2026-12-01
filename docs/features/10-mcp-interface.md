# 10 — MCP interface

**Status:** not researched.

## What it must do

Expose the read and action APIs as MCP tools, so agents can use an inbox
without custom HTTP code. Use the stateless `createMcpHandler` from the
`agents` SDK (`McpAgent` is deprecated), with the same credentials and scopes
as the HTTP API (ADR 0006). Do not use Effect's MCP HTTP transport on Workers
(in-memory sessions).

## Open questions

- Tool input schemas from Effect Schema: the MCP SDK v2 accepts Standard
  Schema with JSON Schema, and Effect has `toStandardJSONSchemaV1`; confirm by
  running it.
- Tool list: start from agentic-inbox's 13 tools minus `mailboxId` (see
  `docs/research/cloudflare-agentic-inbox.md`).
- How tool output marks untrusted fields (11).

## Start from

- MCP on Cloudflare (`createMcpHandler`): https://developers.cloudflare.com/agents/model-context-protocol/
- `.claude/skills/agents-sdk/references/mcp.md`
- MCP specification: https://modelcontextprotocol.io/specification
