# Spike 0001 — Mail domain behaviour (apex catch-all to a Worker)

**Status:** running (started 2026-12-01). Research order step 1. Confirms or corrects
[ADR 0001](../adr/0001-catch-all-on-bnq-pt-apex.md) and parts of
[ADR 0005](../adr/0005-ingestion-idempotency-and-limits.md).

**Zone:** `quickcloud.dev`, in the Quick-Release Cloudflare account (same
nameservers as `bnq.pt`). Chosen so the spike never touches `bnq.pt` or
`banquinha.pt`. Findings must still be re-checked on `bnq.pt` before go-live.

## Questions to answer

1. Does an apex catch-all deliver every address to the Worker, and do literal
   rules take precedence over it?
2. What does a sender see when the Worker calls `setReject()` (SMTP code and
   text, bounce message)?
3. What happens when the Worker throws (temporary failure)? Does the sender
   retry, how often, and are the raw bytes identical across attempts apart from
   transit headers?
4. One message to two recipients where one is rejected or fails: is the
   accepted recipient's handler called again on retry?
5. Which authentication headers arrive (`Authentication-Results`, ARC,
   `Received-SPF`), in what order, and what do they say for a DMARC-passing
   sender?
6. Is `+tag` preserved in `message.to`? Is case preserved?
7. A large message (about 20 MiB): `rawSize`, read time, and Worker memory and
   CPU.
8. Optional: does enabling Email Routing on a subdomain (`spike.quickcloud.dev`)
   add or change any records on the apex?

## What it changes

Everything is recorded before it changes, and undone at the end.

| Where | Change | Undo |
| --- | --- | --- |
| `quickcloud.dev` DNS | **Remove** the existing `MX 10 mail.quickcloud.dev` (that host is behind Cloudflare's proxy, which does not carry port 25, so it cannot be receiving mail today) | Re-create it exactly |
| `quickcloud.dev` Email Routing | **Enable** it. Cloudflare adds its MX records (`route1-3.mx.cloudflare.net`) and an SPF TXT record on the apex | Disable Email Routing; confirm its records are gone |
| Email Routing rules | **Catch-all → Worker `spike-mail-domain`**; one literal rule `literal-drop@quickcloud.dev` → Drop (precedence test) | Delete both rules |
| Optional | Enable Email Routing on `spike.quickcloud.dev`, one literal rule | Disable it |
| Workers | Deploy `spike-mail-domain` (email handler only, no routes, `workers.dev` off) | Delete the Worker |
| R2 | Bucket `spike-mail-raw` (EU jurisdiction) holding raw copies of small test messages for byte diffs | Empty and delete the bucket |

Not touched: the website records on `quickcloud.dev` (apex, `www`) and the
legacy Ploi sites such as `bruaa.quickcloud.dev`. Nothing on `bnq.pt` or
`banquinha.pt`.

## The spike Worker

Throwaway code in `spikes/mail-domain/`, deployed with Wrangler (it is
throwaway; Alchemy is exercised in step 2, the walking skeleton). For each
invocation it logs one JSON line to Workers Logs: `message.from`, `message.to`,
`rawSize`, all headers, SHA-256 of the raw bytes, SHA-256 of the raw bytes with
`Received`/ARC headers removed, timestamp, CPU time. Messages under 1 MiB are
also copied to R2. Behaviour is chosen by the local part of the recipient:

| Address | Behaviour |
| --- | --- |
| `accept-*@` | Log and accept |
| `reject-*@` | `setReject("generic test reason")` |
| `fail-*@` | Throw (temporary failure) for the first N attempts, then accept |
| `big-*@` | Read the full stream, log size, timing and memory |

## Test sends

Port 25 from the development machine is blocked (IPv4) or rejected (IPv6
without reverse DNS), so test mail comes from real mailboxes:

- a Gmail (or other DMARC-passing) mailbox, sending manually or through SMTP
  submission with an app password;
- a `banquinha.pt` staff mailbox if one exists;
- a DMARC-failing case is out of scope here unless a sender without SPF/DKIM
  is available; it moves to the threat model (11) otherwise.

Each question above maps to one or more sends; the results go into a
**Findings** section of this file, with raw log excerpts.

## Needs from you

- **Go-ahead** for the changes in the table above.
- A **Cloudflare API token** limited to the `quickcloud.dev` zone and this
  account, with: Zone — DNS Edit, Email Routing Rules Edit, Zone Settings
  Edit (enabling routing); Account — Workers Scripts Edit, Workers R2 Storage
  Edit. Requested through a private prompt, never pasted in chat. Delete it
  after the spike.
- **Test sends** from at least one real mailbox (about 10 emails), or SMTP
  submission credentials for a test mailbox, also through a private prompt.

## Done when

All questions have an answer with evidence, ADR 0001 and ADR 0005 are updated
(accepted or corrected), and every change in the table is undone and verified
with `dig`.

## Applied changes (for rollback)

Applied 2026-12-01 ~22:54 UTC with token `bnq-agent-inbox spike 0001` (id
`f08a48a2…`, expires 2026-12-02 22:53 UTC), minted per
`docs/agents/cloudflare-credentials.md`.

| Change | Detail | Undo |
| --- | --- | --- |
| Deleted MX | `quickcloud.dev MX 10 mail.quickcloud.dev`, TTL auto, not proxied. `mail.quickcloud.dev` had no record of its own; it resolved through the proxied `*.quickcloud.dev` wildcard, so the MX could not have received mail | Re-create exactly |
| Enabled Email Routing | Added MX `route1/2/3.mx.cloudflare.net`, TXT SPF `v=spf1 include:_spf.mx.cloudflare.net ~all` on the apex, and DKIM TXT `cf2024-1._domainkey.quickcloud.dev` | Disable Email Routing; confirm its records are removed |
| Catch-all rule | `all` → Worker `spike-mail-domain` | Disable catch-all |
| Literal rule | `literal-drop@quickcloud.dev` → Drop (rule id `89e27580…`) | Delete rule |
| Worker | `spike-mail-domain` (no routes, no `workers.dev`) | `wrangler delete` |
| R2 bucket | `spike-mail-raw` (EU) | Empty and delete |

Untouched: all A/CNAME records (Ploi sites), and the Amazon SES TXT/DKIM
records for `fpa-admin.quickcloud.dev` (SPF/DKIM are per name, so apex records
do not affect that subdomain's sending).

Early observation: the zone's routing settings report
`support_subaddress: false` (relevant to question 6).
