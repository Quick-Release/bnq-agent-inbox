# 0007 — Sender policy and untrusted content (prompt-injection defence)

**Status:** accepted (2026-12-01); details added 2026-12-02 from the
[threat-model note](../research/threat-model-mail-security.md) and
[spike 0004](../spikes/0004-mail-authentication-and-abuse.md).

## Context

Anyone can email an inbox, and agents act on what they read, so inbound mail is
a prompt-injection channel. Labelling content as untrusted is not a boundary on
its own. Cloudflare accepts mail that passes SPF *or* DKIM, which proves
nothing about the visible From domain; DMARC alignment does
([postmaster](https://developers.cloudflare.com/email-service/reference/postmaster/)).

## Decision

- **Allowlist on by default.** A new inbox delivers to agents only mail from
  allowlisted senders whose header From domain passes **DMARC**. Banquinha can
  widen an inbox's policy per purpose (for example an invoices inbox open to
  unknown suppliers).
- Mail that fails the policy is **quarantined**: stored, but not returned to
  agents by default. Quarantine is not rejection, so legitimate senders are not
  bounced while a policy is tuned.
- **Scopes** separate read from act (ADR 0006).
- API and MCP responses **mark every attacker-controlled field as untrusted
  data**: body, subject, sender display name, attachment filenames, `+tag`.
  This is defence in depth, not the boundary.
- Prefer the `text/plain` part. Text derived from HTML is flagged as derived
  (hidden HTML text can carry instructions).
- **Thread membership confers no trust:** forged `References` headers can join
  any thread.
- The inbox **purpose** written in Banquinha is returned as data, never as
  instructions, since a Banquinha customer can write it.
- `bnq.pt` moves to DMARC `p=reject` after a `p=none` reporting period
  (ADR 0001).
- Outbound mail (09), when built, is gated by recipient allowlists and
  approval, since it would give an injected agent an exfiltration channel.

## Consequences

- Some legitimate mail is quarantined until an inbox's policy is set.
- Banquinha needs a way to view and edit sender policy per inbox.

## Details (2026-12-02)

**Authentication rule** (`src/sender-policy.ts`). Deliver to agents only when
all hold; otherwise quarantine with a reason code:

1. Cloudflare's `Authentication-Results` is readable: the **first** field of
   the top-level header block, read from raw header lines (never
   `message.headers`), under 16 KiB, parsed per RFC 8601, authserv-id
   `mx.cloudflare.net`. Spike 0004 showed Cloudflare **keeps** sender-forged
   `Authentication-Results` and `X-CF-SpamH-Score` fields below its own, so
   position is the only thing that identifies Cloudflare's.
2. `dmarc=pass` (DMARC is RFC 9989 now). Real mail often passes through SPF
   alone, with no aligned DKIM (Gmail, Outlook in spike 0004); that is
   accepted.
3. Exactly one `From` field with exactly one mailbox, whose domain equals
   `header.from`.
4. The domain is not `bnq.pt` or a subdomain of it.
5. The sender matches the inbox allowlist. **An allowlist entry is only as
   strong as its domain:** DMARC proves the domain, not the person, and
   allowlisting a mailing list's domain trusts everyone who can post to it.

**Ignored for trust:** ARC (`arc=` does carry real verdicts, but ARC is
Experimental and "not a trust framework", RFC 8617), and `X-CF-SpamH-Score`
(undocumented; stored as a label from the first field only). The client IP
comes from `smtp.remote-ip` in Cloudflare's field (IPv6 is quoted).

**Response shape** for the API and MCP:
- mail is returned as JSON; attacker-controlled strings appear only as JSON
  string values;
- every message carries provenance fields (source, trust, the authentication
  verdict, `text_source`, `hidden_nested_message`);
- no imperative text is ever written into a result; usage guidance lives in
  the tool description;
- agent-written decisions carry their own provenance (which principal wrote
  them), since other agents read them later.

**Clean-up** before agents see header-derived values (`src/display.ts`): strip
C0/C1 controls (except tab), bidi controls and invisible characters; NFC;
keep the raw value and a flag when anything changed; flag `@` in display
names; reduce filenames to a safe last segment. HTML-derived text is flagged
(`text_source: html_derived`); CSS-hidden text survives conversion (spike
0004), which is why the flag matters.

**Attachments** are never rendered or run: served through the Worker as
`application/octet-stream`, `Content-Disposition: attachment`,
`X-Content-Type-Options: nosniff`, not as presigned R2 URLs. Cloudflare has
no scanner a Worker can call.

**Open, for the Ingestion grilling:** who releases quarantined mail; what
happens when the quarantine budget is full; whether agents see quarantine
metadata; computing alignment for domains without DMARC; calling Banquinha's
ClamAV.
