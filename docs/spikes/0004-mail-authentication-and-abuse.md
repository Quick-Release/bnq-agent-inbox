# Spike 0004 — Mail authentication and abuse

**Status:** planned (2026-12-02); waiting for the go-ahead for the deployed
part. Research order step 4 (feature 11). Settles the open details of
[ADR 0007](../adr/0007-sender-policy-and-untrusted-content.md) and the
threat-model proposals for ADRs 0001, 0005 and 0006.

Built on the reading-only research in
[threat-model-mail-security.md](../research/threat-model-mail-security.md). Its
"Open for a spike" and "Open for a local test" lists are the source of the
questions below. The numbers in brackets are the items on those lists.

## Goal

Find out what reading could not settle about what Cloudflare passes to the
Worker. Can a sender forge Cloudflare's `Authentication-Results` or spam score?
Which DMARC outcomes reach the Worker, and how are they written? Does the Rate
Limiting binding work in `email()`? How much memory headroom does a lower size
cap buy? Locally, pin down what postal-mime returns for hostile headers and
hidden HTML, and build the `Authentication-Results` parser the policy check
needs.

The product code on `main` changes only where a finding says it should: the
`Authentication-Results` parser, the `text_source` flag, clean-up of control
characters, and removing the `fail-consumer` hook. Probes live in
`spikes/auth/` and are thrown away.

## Questions to answer

**Local first (no Cloudflare)**

1. **Control characters from encoded words** (item 8). Run `Subject`, display
   names, `Content-Description` and filenames through postal-mime. Inputs:
   encoded CR, LF, NUL, ESC, bidi overrides (U+202A–U+202E, U+2066–U+2069) and
   tag characters (U+E0000 block), for example `=?utf-8?q?a=0D=0Ab?=`. Record
   what comes out. Write a clean-up function for display fields: strip C0/C1
   controls except tab, strip bidi controls, flag `@` in display names. Keep
   the raw value next to the cleaned one.
2. **Hidden HTML corpus** (item 9). Run `display:none`, `font-size:0`, the
   `hidden` attribute, white-on-white, `<template>`, `<noscript>`, `<title>`,
   `alt` text and comments with a bare CR through `htmlToText`. Record which
   reach `text`. Expected from reading: everything hidden by CSS survives.
3. **`text_source` detection** (item 10). For HTML-only,
   `multipart/alternative`, and mixed messages with an inline HTML part, check
   that our flag (`text/plain` or `html_derived`) matches what postal-mime did
   for each part. Implement it in `src/parse.ts`.
4. **`Authentication-Results` parser corpus** (item 11). Build an RFC 8601
   parser for the first field of the top header block, with a length cap. Test
   it on comments, quoted values, folding, version tokens, `none`, unknown
   methods, a missing authserv-id, a second (forged) field below Cloudflare's,
   and a 100 KiB field. Output: `{ authservId, dmarc, headerFrom, dkim[], spf }`
   or "unavailable". Then the policy rule from the research note, as a pure
   function with tests: `dmarc=pass`, exactly one `From` mailbox, its domain
   equal to `header.from`, and an allowlist match. Otherwise quarantine.
5. **Housekeeping:** remove the `fail-consumer` hook (`FAIL_PREFIX`) from
   `src/ingest.ts` (threat model T17).

**Deployed (staging stage, `quickcloud.dev`)**

6. **Can a sender forge headers?** (item 1). Send a message carrying
   `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=paypal.com`
   and `X-CF-SpamH-Score: -100` in its own headers. Does Cloudflare remove,
   rename or keep them? Is Cloudflare's own field still the first? Send the
   same message to an outside mailbox as well, so a header that Email Sending
   strips is not mistaken for one that Email Routing strips.
7. **DMARC outcomes** (item 2). Send from four `From` domains under
   `quickcloud.dev`:
   - `_dmarc` with `p=none`, `p=quarantine` and `p=reject`, each with
     `adkim=s; aspf=s`;
   - no record at all.

   Relaxed alignment would otherwise pass every `*.quickcloud.dev` address,
   because Email Sending signs for `send.quickcloud.dev`. `quickcloud.dev`
   itself has no `_dmarc` record (checked 2026-12-02), so the no-record case
   works. Record which messages reach the Worker, what the sender sees for the
   rest, and the exact `Authentication-Results`: does `dmarc=none` appear, and
   are `header.d` and `smtp.mailfrom` there?
8. **Several authors** (item 3). Send two `From` fields, and one `From` with
   two mailboxes in different domains. Record Cloudflare's verdict, whether it
   rejects, and what postal-mime returns.
9. **Rate Limiting binding in `email()`** (item 5). Alchemy has no Rate
   Limiting binding, so use a small probe Worker deployed with Wrangler
   (`spikes/auth/`). One literal routing rule sends
   `ratelimit-probe@quickcloud.dev` to it. Its binding allows 5 per 10 s.
   Send 10 in a row. Does `limit()` count and throttle in `email()`, and what
   does the sender see when the probe throws?
10. **Client IP** (item 6). Log Cloudflare's top `Received` header from Email
    Sending and from one or two outside mailboxes. Can the client IP be parsed
    reliably?
11. **Size cap under load** (item 7, carried over from spike 0003). Repeat
    spike 0003's sequential runs with 10 MiB and 15 MiB messages. Count the
    first attempts of `email()` that fail. Does a lower cap remove the failures
    that one heavy message causes its neighbours?

**Only with your help (optional)**

12. **ARC** (item 4). Relay one message through a list that adds ARC, for
    example a Google Group you own, to a spike address. Does `arc=` appear,
    and does Cloudflare's DMARC verdict change? If we skip it, v1 ignores ARC
    anyway (research note §2), so nothing waits on it.

## What it changes

| Where | Change | Undo |
| --- | --- | --- |
| Workers | Alchemy stack `bnq-agent-inbox`, stage `skeleton` (as in spikes 0002 and 0003): Worker, D1, R2, Queue + DLQ, `InboxDO`, all EU. Probe logs the raw top header block, the parsed `Authentication-Results` and the postal-mime `from` | `alchemy destroy`, checked by hand; empty the bucket first |
| Workers | Probe Worker `bnq-agent-inbox-spike-ratelimit` with one Rate Limiting binding, deployed with Wrangler | Delete it through the API (`wrangler delete` fails with account tokens) |
| `quickcloud.dev` | The same routing change as spikes 0001–0003: remove `MX 10 mail.quickcloud.dev`, enable Email Routing, catch-all to the skeleton Worker. Plus one literal rule for `ratelimit-probe@` | The same undo, then compare DNS with a fresh export |
| `quickcloud.dev` DNS | Three TXT records: `_dmarc.dmarc-none`, `_dmarc.dmarc-quarantine`, `_dmarc.dmarc-reject` (`v=DMARC1; p=…; adkim=s; aspf=s`). No `rua`, so no reports go anywhere | Delete them; compare DNS |
| `send.quickcloud.dev` | Email Sending domain again, for the corpus | Delete the sending subdomain and its `_dmarc.send` record; compare DNS |

Nothing on `bnq.pt` or `banquinha.pt`. Every forged header and spoofed `From`
uses our own domains or goes to our own addresses. The `paypal.com` value only
appears inside a forged header, in mail to our own inbox. Cost: within Workers
Paid allowances, about 60 messages.

## Credentials

A token minted with `scripts/mint-skeleton-token.mjs` (`SPIKE_LABEL="spike 0004"`),
48 h expiry, stored in Sigillo `dev`, revoked at the end. It already has DNS
Write and Email Routing Rules Write on `quickcloud.dev`, and Workers Scripts
Write for the probe Worker. Alchemy state stays local and is deleted at
teardown.

## Test sends

`scripts/send-test-mail.mjs --mime-file` with a corpus generated in
`spikes/auth/`. Read the sender side from `emailSendingAdaptive` and the
Worker side from Workers Logs (the helpers in `spikes/ingestion/`). Send large
messages one at a time.

**Risk to check first:** Email Sending may refuse a MIME `From` outside the
sending domain, or strip the forged headers or a second `From`. One test send
of each kind at the start shows this. Fallbacks:

- onboard each test subdomain as its own sending domain, then send with an
  envelope or DKIM domain that does not match;
- or ask you for a few sends from a client that allows raw headers.

If neither works, the question is recorded as not answered, with the reason.

## Done when

- Every question has an answer with evidence in a **Findings** section here.
- ADR 0007 has the authentication rule, the response-shape and clean-up rules,
  and the ARC and spam-score stance.
- ADR 0005 always quarantines policy failures and has the quarantine budget;
  ADR 0006 has the scope table; ADR 0001's claim about hiding which addresses
  exist is reworded.
- Feature 11 reflects all of this.
- The new parser, policy and clean-up tests pass with `npm test`, and
  `npm run typecheck` is clean.
- Every change in the table is undone, and DNS matches the pre-spike export.

The five decisions in the research note (who releases quarantine, a full
quarantine budget, quarantine metadata for agents, alignment for domains
without DMARC, ClamAV) are **not** part of this spike. They go to the Ingestion
grilling.

## Needs from you

- **Go-ahead** for the deployed part (questions 6–11). The local part
  (questions 1–5) needs no Cloudflare and can start right away.
- Optional: one or two sends from an outside mailbox (question 10), and a
  Google Group or similar for ARC (question 12).
