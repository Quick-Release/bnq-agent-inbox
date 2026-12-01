# 06 — Agent read API

**Status:** not researched

## What it must do

A Hono HTTP API, designed for agents rather than people:

- list inboxes the credential can see (with their purpose)
- list messages: filter by state, label, sender, date; cursor pagination
- read one message: headers, text body, attachment list, thread
- download an attachment
- search message text
- fetch only new messages since a cursor

Responses should be compact and predictable for LLMs: plain text bodies,
stable field names, explicit truncation markers.

## Open questions

- OpenAPI from the Hono routes (`@hono/zod-openapi`?) so agents and Banquinha
  get a schema.
- Validation library: Zod, Valibot, or Effect Schema.
- How to present HTML-only mail as text.
- Attachment access: stream through the Worker, or short-lived signed R2 URLs?

## Start from

- Hono: https://hono.dev/docs/
- Hono Zod OpenAPI: https://hono.dev/examples/zod-openapi
- R2 presigned URLs: https://developers.cloudflare.com/r2/api/s3/presigned-urls/
