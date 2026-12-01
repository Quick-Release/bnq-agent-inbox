# 10 — MCP interface

**Status:** not researched

## What it must do

Optionally expose the read and action APIs as MCP tools, so agents can use an
inbox without custom HTTP code.

## Open questions

- Tool input schemas: the MCP SDK uses Zod; can it take Standard Schema or
  JSON Schema generated from our Effect Schema, or do we need an adapter?

- Remote MCP server on Workers: Cloudflare `agents` SDK (`McpAgent`, needs
  Durable Objects) vs a stateless MCP handler mounted in Hono.
- Auth: reuse the bearer tokens from 05, or MCP's OAuth flow?
- Which tools to expose, and how to keep their output compact.

## Start from

- Remote MCP on Cloudflare: https://developers.cloudflare.com/agents/guides/remote-mcp-server/
- MCP specification: https://modelcontextprotocol.io/specification
- Hono MCP middleware: https://github.com/honojs/middleware/tree/main/packages/mcp
