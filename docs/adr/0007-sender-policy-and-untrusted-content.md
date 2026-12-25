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

(Gap found in step 7, 2026-12-04, [agent-read-api.md](../research/agent-read-api.md)
§4: `hidden_nested_message` is not stored yet. postal-mime flags
`rfc822DepthExceeded` on the attachment, and ingestion drops it. The Agent API
unit adds the column to `1_init` before the first deploy.)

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

## Ingestion grilling (2026-12-02)

**Release: retroactive allowlist only.** Adding an allowlist entry through the
provisioning RPC releases that author's existing quarantined mail whose reason
is `not_allowlisted` (it authenticated, only trust was missing). No other
reason is ever releasable: mail that failed authentication or the `From`
checks stays quarantined. There is no per-message release and no agent path.
Banquinha gets a read-only `listQuarantine(inbox)` RPC with metadata only
(author address, authentication verdict, reason, size, date; never subject or
body), so the customer can see whom to allowlist without reading attacker
text. A release records who changed the allowlist and when, and never changes
the message's authentication verdict.
Considered: per-message release in a Banquinha UI (shows attacker-written
subjects to people and needs a UI; deferred), no release at all (a new
supplier's first message is lost), an agent `quarantine` scope (the agent that
reads quarantine is the injection channel this ADR closes), agents proposing
and Banquinha approving (needs both a UI and a new state; deferred), the
operator path (deferred, #4).

**Domains without DMARC: strict alignment computed by us.** When Cloudflare's
field says `dmarc=none` (no record in the domain's tree, spike 0004), the
author domain still authenticates if `dkim=pass` with `header.d` exactly equal
to it, or `spf=pass` for `smtp.mailfrom` with its domain exactly equal to it.
Exact equality only: no organizational domain, no PSL, no DNS lookups. The
verdict is `aligned_no_dmarc`, kept distinct from `dmarc_pass` in storage and
in the API. The rest of the rule (one `From`, one mailbox, not `bnq.pt`,
allowlist) is unchanged; `temperror` and `permerror` stay quarantined.
Why: small suppliers often publish no DMARC, and an exact DKIM or SPF match is
real authentication of the domain. Strict, not relaxed, because relaxed needs
the organizational domain and lets any subdomain owner pass.

**The sender policy lives in the inbox's Durable Object** (mode and
allowlist), written only through provisioning RPCs (`getSenderPolicy`,
`setPolicyMode`, `addAllowlistEntries`, `removeAllowlistEntries`,
`listQuarantine`), and is decided inside the DO's `ingest` transaction. A
release (policy change → re-check releasable mail → state, search index,
counters) is then one atomic DO transaction, and ingestion cannot race a
policy change. Considered: policy in D1, decided by the consumer (a release
would span D1 and the DO). Each policy change (organization and acting user from
the provisioning context, ADR 0004, time, what changed) is stored in the same DO, not
in D1's control-plane audit (ADR 0002), so a change and the release it causes
commit together and each released message points at its change (amended
2026-12-02, #8). Removing an entry affects only later mail; it never
re-quarantines delivered mail, which agents may already have acted on.

**Two policy modes:** `allowlist` (default, empty list at creation) and
`any_authenticated` (any author whose verdict is `dmarc_pass` or
`aligned_no_dmarc`, never `bnq.pt`). No mode delivers unauthenticated mail.
Switching to `any_authenticated` releases every releasable message. A released
message gets a new delivery time, so it is new mail to agents; its arrival time
stays as a fact.

**Quarantine budget full** (bytes and messages, per inbox, in the DO). The
budget is enforced in the DO after the sender got `250`, since `email()` cannot
know a message will be quarantined. When a new quarantined message does not
fit: evict the oldest **non-releasable** quarantined messages until it fits;
if none are left, keep the new message as a **stub** (raw MIME and
attachments deleted from R2, metadata, verdict and reason kept). Every eviction
and stub is counted. So spoofed mail can never push out a real supplier's
first message, and a flood ends up as stubs.
Considered: deferring all mail with a 4xx (would defer allowlisted mail too,
since `email()` cannot tell them apart), rejecting (same problem, and
permanent), plain drop-oldest (a spoofing flood evicts the releasable mail).

(amended 2026-12-02, #12) A stub has `body_dropped` set and is ineligible for
release, including when its reason is `not_allowlisted`. Only full quarantined
messages count toward budget usage. `listQuarantine` reports that usage and
cumulative counts of stubs and evictions for the inbox. Every eviction also
counts as a stub. Eviction is all or nothing: if evicting every non-releasable
message would still not make room (or the message is bigger than the whole
budget), nothing is evicted and the new message becomes the stub, so content
is never dropped without admitting the new message. `listQuarantine` marks
each stub (`body_dropped`), so Banquinha can tell what an allowlist change
would release.

The inbox DO commits the stub and its R2 cleanup record together. After the
commit, the queue consumer deletes the recorded prefixes and retries R2
failures, even when an earlier attempt already removed the raw object. A replay
checks for a stub before reading raw MIME or uploading attachments. A durable DO
alarm rechecks the affected prefixes after 16 minutes, beyond the queue
consumer's 15-minute invocation limit. This covers exhausted retries and any
attachment write that started before the message became a stub.

**Quarantine expiry:** after 30 days (config), a quarantined message becomes a
stub and frees its budget; stubs follow the inbox's normal retention
(feature 12). A scheduled job runs expiry through each inbox's DO.

**Clean-up runs on read.** Only raw header values are stored; `src/display.ts`
runs in the API layer, so a fix to it applies to old mail. The exception is the
full-text index, which indexes cleaned subject and body so invisible and bidi
characters cannot hide words from search.

**Over-limit headers** (amended 2026-12-02, #9). A stored header value is cut
at 512 KiB with its name recorded as truncated, so the message row stays
within the SQLite row limit; the whole value stays in the raw MIME in R2. Only
unparsed mail can reach the cap, since postal-mime limits the whole header
block to 512 KiB.

**Unparsed mail** goes through the same policy: its inputs come from the raw
header block, not the parser. Delivered unparsed mail shows metadata and
authentication only.

**No attachment scanning in v1.** Banquinha's ClamAV runs as one sleeping
container (`max_instances: 1`), scans one buffered attachment per call with a
tickets-only file policy (PDF, PNG, JPEG), and is private to the tickets
Worker; using it would need a new Banquinha entrypoint and couple two deploys.
Attachments are never rendered or run anyway (above) and carry a risky-type
label. Each attachment records a scan state (`not_scanned` for now), so an
asynchronous scanner (our own container) can be added later without a schema
change (reminder issue in the deferred list).

## Provisioning and identity grilling (2026-12-03)

**Banquinha sees no delivered mail.** The skeleton's `listMessages` and
`searchMessages` (subjects, `From` headers, full-text search over attacker
text) are removed. Banquinha gets `getInboxStatus` instead: counts and bytes
of delivered and quarantined mail, the quarantine budget, the over-quota
flag and the last delivery time, and no attacker-written text.
`listQuarantine` stays as above (metadata only). Any human view of delivered
mail belongs to the deferred operator path (#4). The acting user of a policy
change now comes from the provisioning context (ADR 0004), not a separate
argument; the policy-change record keeps the organization and the acting
user.

## Attended inboxes (2026-12-25)

ADR 0019 is the one exception to "Banquinha sees no delivered mail": on an
attended inbox, owners and admins read delivered and quarantined mail in
Banquinha. The content stays untrusted: the service returns cleaned plain text,
never HTML, and files only as downloads. The quarantine budget doesn't apply
there, so a flood can't push out a message nobody has seen.
