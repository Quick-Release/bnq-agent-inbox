# Research: listing custom mail domains and filtering inboxes by domain

- **Question:** what it would take for an organization (in the dashboard first, agents later) to see which agent inboxes are on its custom mail domain, and which addresses are approved there, without an operator minting a Cloudflare token and querying D1. The note looks at two additions to the provisioning contract and at the Banquinha dashboard work they need. The first addition is a read-only `listMailDomains` RPC. The second is an optional `domain` filter on `listInboxes`. Registration, approval and disabling stay operator-only (ADR 0013), and this note does not reopen that.
- **Date researched:** 2026-12-15
- **Method:** I read primary sources only. Nothing ran against Cloudflare, Sigillo or production.
  - This repo at `84b36cb` (main, after PR #190): `src/contract/provisioning.ts`, `src/provisioning.ts`, `src/provisioning-schema.ts`, `src/control.ts`, `src/mail-domains.ts`, `src/address.ts`, `migrations/control/0001_init.sql`, `migrations/control/0012_custom_mail_domains.sql`, `scripts/custom-mail-domain.ts`, `test/provisioning-contract.test.ts`, `test/provisioning-surface.test.ts`, `test/custom-mail-domains.test.ts`, `.github/workflows/contract.yml`, `.github/workflows/ci.yml`, ADRs 0004 and 0013, `README.md`, `GLOSSARY.md`.
  - Banquinha (`Quick-Release/banquinha`) at `origin/main` = `3d49f1a9` (fetched 2026-12-15), read with `git show origin/main:<path>`. The local working tree is stale, so I did not use it. Files: `AGENTS.md`, `packages/contracts/src/{agent-inbox.ts,agent-inbox.test.ts}`, `packages/contracts/src/vendor/bnq-agent-inbox/SOURCE.md`, `packages/contracts/scripts/sync-agent-inbox-contract.mjs`, `apps/dashboard/src/lib/agent-inbox/*` (port, gateway, functions, call resolver, fake, conformance, page, list view, types, copy), `apps/dashboard/src/routes/agent-inboxes*.tsx`, `apps/dashboard/wrangler*.jsonc` and `docs/plans/agent-inbox/*`.
- **Builds on:** [identity-and-provisioning-contract.md](identity-and-provisioning-contract.md); ADRs [0004](../adr/0004-banquinha-service-binding.md) and [0013](../adr/0013-operator-verified-custom-mail-domains.md); the [custom mail domain runbook](../runbooks/custom-mail-domain.md).

Banquinha paths below are on `origin/main` and start with `apps/dashboard/src/lib/agent-inbox/` unless written in full. Line numbers are at the commits named above.

## Summary: what this implies

1. **Both additions fit the contract's compatibility rule.** A new method and a new optional input field are both allowed changes ("add methods or optional fields", `src/contract/provisioning.ts:5-7`). Neither needs a new `schemaVersion`. The contract still changes, so this repo's pinned hash moves (`test/provisioning-contract.test.ts:14`) and the PR needs the `contract-change` label (`.github/workflows/contract.yml:30-36`). Banquinha then vendors the new file with its sync script and moves its own pin (`packages/contracts/src/agent-inbox.test.ts:17-18`, `packages/contracts/src/agent-inbox.ts:10-15`).
2. **Deploy order matters for both additions.**
   - The inbox service decodes inputs strictly and refuses unknown keys (`src/provisioning-schema.ts:235-238`). Until the new inbox Worker is deployed, a `listInboxes` call that carries `domain` is `invalid_input`.
   - A call to a method the old Worker lacks is rejected over RPC. Banquinha's gateway turns that rejection into `unavailable` (`gateway.server.ts:164-173`).
   - So the inbox ships first, and Banquinha uses the new fields only after that. The UI should degrade when the service answers `unavailable` or `invalid_input` to these calls.
3. **`listMailDomains` should be a plain `"read"`**, open to every role, impersonating or not. ADR 0004 opens all reads that way (`docs/adr/0004-banquinha-service-binding.md:61-65`). `"restricted_read"` exists only for data-subject lookups (`src/contract/provisioning.ts:805-809`). The list holds no personal data and no secrets: it has domain names and the local parts the organization itself asked an operator to approve.
4. **Showing an organization its own approvals and the `enabled` flag is consistent with ADR 0013, and useful.**
   - ADR 0013 forbids callers from *claiming* domains or approvals. It does not forbid reading them (`docs/adr/0013-operator-verified-custom-mail-domains.md:3-7`).
   - Each domain belongs to exactly one organization: `organization_id NOT NULL UNIQUE` in `0012_custom_mail_domains.sql:6`, and the identity is immutable (`:31-37`). An organization-scoped read therefore cannot leak another tenant's data.
   - `enabled = false` is meaningful. While it is false, `createInbox` and `isAddressAvailable` answer `unavailable` "mail domain is disabled" (`src/provisioning.ts:353-354`, `:493-494`), and ingestion refuses the domain's mail. `listInboxes` still advertises the disabled domain as `mailDomain` (`src/provisioning.ts:452` with `src/mail-domains.ts:10-15`). Without the flag, the dashboard cannot explain why creates fail.
5. **Do not expose `zone_id`.** It is an operator detail used for the DNS check (`scripts/custom-mail-domain.ts:95-96`).
6. **The `domain` filter takes the domain as shown in addresses.** `"bnq.pt"` (the stage's `MAIL_DOMAIN`) maps to the stored `''`, because that is how `#inboxView` turns `''` into the shown domain (`src/provisioning.ts:419`). Any other domain is matched exactly. A domain the organization does not have gives an empty page, not an error, as `listControlAudit`'s filters already do.
7. **No new index is needed.** Every lookup either has an index already or is bounded per organization (§5).
8. **Banquinha cannot add the method piecemeal.** `forwardProvisioningPort` and the fake are object literals typed as `ProvisioningMethodsV1` (`port.ts:47-60`, `provisioning-fake.ts:39`, `:733`). After the contract sync, the dashboard does not typecheck until both implement `listMailDomains`. The sync PR therefore has to include the port, the fake and the conformance cases.

## 1. How custom mail domains are stored and enforced (this repo)

- **Tables** (`migrations/control/0012_custom_mail_domains.sql`):
  - `mail_domains` has the columns `domain` (PK, lower-case, contains a dot, no `@`), `organization_id NOT NULL UNIQUE`, `zone_id`, `verified_at` and `enabled` (0 or 1, **default 0**) (`:4-10`).
  - `mail_domain_recipients` has `(domain, local_part)` as its PK, with `approved_at` (`:12-17`).
  - `addresses` was rebuilt as `(domain, local_part)` PK with `domain DEFAULT ''`, `inbox_id UNIQUE` and `tombstoned_at`, and existing rows were copied over with `''` (`:19-29`). The comment at `:1` explains why: the empty domain keeps each stage's original addresses.
- **Enforced in D1 itself:**
  - Domain identity cannot be updated or deleted (`:31-37`), and neither can address identity (`:39-42`).
  - An insert into `addresses` with a non-empty domain needs an enabled domain owned by the inbox's organization and an approved local part (`:44-51`).
  - An inbox with a custom address cannot change organization (`:53-58`).
- **No RPC writes these rows.** `src/mail-domains.ts:1` says so. The operator tool `scripts/custom-mail-domain.ts` writes them:
  - It refuses the stages' primary domains (`:42`, `:60`).
  - It requires 1–50 distinct, valid, non-reserved recipients (`:62-64`) and checks each one against the zone's DNS hosts (`:95-96`).
  - It inserts the domain disabled, approves the exact names and enables the domain last (`:102-112`). Disabling keeps the registration and its approvals (`:116-138`).
- **Reads in the Worker:**
  - `organizationMailDomain(orgId)` returns `{ domain, enabled }` for disabled registrations too, so the Worker "never silently falls back to the shared domain" (`src/mail-domains.ts:10-15`).
  - `customRecipientApproved` needs the domain enabled and the local part approved (`:17-24`).
- **Inbox creation:** if the organization has a registration, *every* new inbox goes on that domain, and there is no choice of domain:
  - `registration?.domain ?? ""` (`src/provisioning.ts:353-356`).
  - A disabled registration makes creation `unavailable` (`:354`).
  - On a custom domain the address check is "approved or `reserved`", with no DNS lookup (`:311-315`).
- **Ingestion lookup:** an address on a custom domain resolves only while the domain is enabled and the recipient approved (`src/control.ts:50-62`).

The dashboard should show this as a fact: once an organization has a custom domain, it can no longer create inboxes on the shared domain. Its older shared-domain inboxes keep their addresses (ADR 0013 `:11-14`).

## 2. How `listInboxes` and the other lists are built

- **Contract shape:**
  - Input: `ListInboxesInputV1 { schemaVersion: 1; limit?: 1–100 (default 50); cursor?: InboxCursorV1; includeDeleted?: boolean }` (`src/contract/provisioning.ts:90-102`).
  - Output: `InboxListV1 { mailDomain?; inboxes; nextCursor: InboxCursorV1 | null }` (`:374-379`).
  - The order is oldest first (`:710-711`).
- **Schema:** `ListInboxesInputV1` in `src/provisioning-schema.ts:52-57`, with `PageLimit` at `:48`. Strict decoding refuses extra keys (`:235-238`), and a refused input is `invalid_input` with `details = { invalid: "input" }` (`src/provisioning.ts:262-266`).
- **Method** (`src/provisioning.ts:438-456`):
  - It audits `{ limit, includeDeleted }` and fetches `limit + 1` rows.
  - `nextCursor` comes from the last row (`createdAt`, `inboxId`).
  - `mailDomain` is the registered domain, else `env.MAIL_DOMAIN`.
- **Query** (`src/control.ts:189-201`): `inboxes i JOIN addresses a ON a.inbox_id = i.id`, filtered by organization and `provisioned_at IS NOT NULL` so half-created inboxes stay hidden, optionally excluding deleted inboxes, then a keyset on `(created_at, id)`, ordered the same way, `LIMIT limit+1`.
- **Shared conventions across lists** (`listPrincipals` `:812-829`, `listControlAudit` `:571-588`, `listGrants` `:1016-1041`):
  - Each takes `schemaVersion: 1`, an optional `limit` (1–100, default 50) and an optional typed cursor object (not opaque).
  - Each returns `{ <items>, nextCursor | null }` and audits `note.details` with the limit and filters.
  - Filters are optional keys on the input. A filter that matches nothing gives an empty page: see `ListControlAuditInputV1.method/targetId` (`src/contract/provisioning.ts:296-305`) and `ListInboxActivityInputV1.principalId/outcome` (`:273-283`).
- **Every call** goes through `#call`. It checks the caller from props, then the context, then the role for non-`read` methods, then the input, then runs the method, and writes one `control_audit` row whatever the outcome (`src/provisioning.ts:190-275`). The role check is `access !== "read"` → owner or admin and not impersonating (`:257-261`, `WRITE_ROLES` at `:135`).
- **Errors are values**, from the closed `ERROR_CODES` (`src/contract/provisioning.ts:42-64`; ADR 0004 `:51-56`, `:66-70`).

## 3. Contract versioning, hash and conformance

**This repo**

- The contract file imports nothing, so Banquinha can copy it byte for byte (`src/contract/provisioning.ts:1-11`, tested at `test/provisioning-contract.test.ts:183-186`).
- `CONTRACT_SHA256` pins the file (`test/provisioning-contract.test.ts:14`, `:179-181`). CI runs that test as its own step so drift fails by name (`.github/workflows/ci.yml:35-37`).
- A type-level table checks that every input Effect Schema equals the contract type (`test/provisioning-contract.test.ts:24-58`). An example table checks the exact accepted shape, including which keys are optional (`:65-...`, `listInboxes` at `:79-81`, the assertions at `:192-201`). A new method and the new field each need an entry in both tables.
- `test/provisioning-surface.test.ts:16-47` pins the entrypoint's public method list, and `:50-52` checks it equals `PROVISIONING_METHODS`. The new method goes in both places.
- The `contract` workflow fails any PR that changes the contract file until a human adds `contract-change` (`.github/workflows/contract.yml:1-6`, `:30-36`). It is deliberately not named `check`, which the production guard keeps for CI (AGENTS.md).

**Banquinha**

- The vendored file is `packages/contracts/src/vendor/bnq-agent-inbox/provisioning.ts`. It is currently at upstream `648a905` with hash `58448901…`, which is this repo's current hash, so Banquinha is in sync today (`SOURCE.md`; `packages/contracts/src/agent-inbox.ts:10-15`; `agent-inbox.test.ts:17-18`, `:28-43`).
- It is refreshed only by `packages/contracts/scripts/sync-agent-inbox-contract.mjs --commit <sha> --sha256 <hex>`. The script verifies the hash before writing (`:6-11`, `:74`, `:107`). The commit and hash appear in three places: `SOURCE.md`, `agent-inbox.ts` and `agent-inbox.test.ts`. The same note says `reserved-hostnames.json` records the same commit (`SOURCE.md` "Reserved `bnq.pt` hostnames"), so that file's `source.commit` must move too.
- The **conformance suite** `provisioning-conformance.test.ts` is written against the port:
  - It runs against the in-memory fake (`:1984-2000`), against a shared fake that simulates staging (`:2036-2042`), and against the skeleton stage through the `AGENT_INBOX` binding (`vitest.agent-inbox-conformance.config.mjs`; the comment at `:17-22`).
  - Abilities that only a fake can have (clock, scripted `unavailable`, seeding) are optional on the `Harness` (`:23-31`).
  - Staging creates fresh organizations per run (`:2003-2034`), so on staging `listMailDomains` always returns no domains. Custom-domain cases can only run on the fake, through an optional seeding ability on the harness.
- **Drift in the fake today:** the fake's `listInboxes` never returns `mailDomain` (`provisioning-fake.ts:399-433`), although the service always does (`src/provisioning.ts:452`). The fake knows only one domain, through `options.mailDomain` (`:233-235`, `:381`). Fixing this belongs in the same PR.

## 4. Banquinha: how the dashboard calls provisioning

- **Port** (`port.ts`):
  - `resolveAgentInboxPort` picks the `AGENT_INBOX` service binding, or the fake only when the target is local (`:18-28`).
  - `forwardProvisioningPort` lists every method explicitly and drops `undefined` input fields, because the service's `optionalKey` schemas refuse an explicit `undefined` (`:35-60`; `listInboxes` at `:89-92`).
- **Gateway** (`gateway.server.ts`, ADR 0032 in Banquinha):
  - It builds the context from the server session only (`:134-150`).
  - It retries `unavailable` twice and maps a rejected RPC to `unavailable` (`:157-182`).
  - `readAgentInbox` needs only membership. A disabled feature reads as `not_found`, and an organization mismatch reads as `stale` (`:234-266`).
  - The role comes from the strongest of the tenant's roles (`agent-inbox-call.server.ts:37-40`). `AGENT_INBOX_MAIL_DOMAIN` is the fallback domain for older services (`:69-72`; `apps/dashboard/wrangler*.jsonc`).
- **Server functions** (`agent-inbox.functions.ts`): `createServerFn` with strict zod input and `expectedOrganizationId` (`:60`). The `listAgentInboxes` input is at `:330-340` and the handler at `:342-366`. `readAllPages` exists for full reads (`:116-139`).
- **Page:**
  - The route `apps/dashboard/src/routes/agent-inboxes.tsx` loads the first page. The Agents tab (`routes/agent-inboxes_.agents.tsx:14-28`) is the pattern for a sibling tab: `getTenantContext`, call the server function, `notFound()` on `not_found`, render an error state otherwise.
  - Tabs are links in `agent-inbox-tabs.tsx:7-34` (`current: 'inboxes' | 'agents'`).
  - `agent-inboxes-page.tsx:18-142` keeps the list state, "Show deleted" and "Load more". `agent-inbox-list-view.tsx:8-31` is the pure view, with tests in `agent-inbox-list-view.test.tsx`.
- **Copy:** `copy.ts` maps Paraglide messages from `apps/dashboard/messages/{pt-PT,en}.json` (`project.inlang/settings.json`: base locale `pt-PT`). Generated `src/paraglide/messages/*.js` files are committed.
- **Tests per layer:** server functions (`agent-inbox.functions.test.ts`, e.g. `:262-283` for `mailDomain`), views (`*-view.test.tsx`), route loaders (`routes/-agent-inboxes*.route.test.ts`), port (`port.test.ts`), conformance, and the fake-bundle check (`apps/dashboard/scripts/verify-agent-inbox-fake-bundle.mjs`).
- **Process:** tickets are local Markdown under `docs/plans/<feature>/` (Banquinha `AGENTS.md`, "Issue tracker"). Requests to this service are recorded in `docs/plans/agent-inbox/inbox-requests.md`, and each contract pin is recorded in its ticket (e.g. `tickets/AIN-011-current-service-handover.md`, "Implementation evidence").

## 5. Index and performance

- **Filtering `listInboxes` by domain:**
  - The query already uses `inboxes_organization (organization_id, created_at, id)` (`0001_init.sql:34`) for the filter, the order and the keyset.
  - It joins `addresses` through the autoindex of `inbox_id UNIQUE` (`0012:22`). The old `addresses_inbox` index went with the rebuilt table, but the UNIQUE constraint replaces it.
  - Adding `AND a.domain = ?` is a check per joined row, bounded by the organization's inboxes: at most 50 not deleted (`src/contract/provisioning.ts:699-700`), plus deleted ones when `includeDeleted` is set.
  - SQLite may instead drive from the `(domain, local_part)` PK prefix. Either plan is indexed. No new index is needed.
- **`listMailDomains`:**
  - `mail_domains` by `organization_id` uses the UNIQUE autoindex (`0012:6`).
  - Recipients use the `(domain, local_part)` PK prefix (`:16`), and each recipient's address uses the `addresses` PK (`:24`).
  - One query with LEFT JOINs is enough. It returns at most one domain per organization today, with at most about 50 recipients per operator registration (`scripts/custom-mail-domain.ts:62`; D1 does not cap this).
  - **No pagination** is needed now. Open question 3 covers a future cap.

## 6. Primary domain and the filter

Primary-domain addresses are stored with `domain = ''` (`0012:1`, `:20`) and shown with `env.MAIL_DOMAIN` (`src/provisioning.ts:419`). The ingestion side already folds the primary domain onto `''` (`src/address.ts:32`), and the operator tool cannot register a stage's primary domain (`scripts/custom-mail-domain.ts:42`, `:60`), so the mapping is unambiguous. Therefore:

- The filter value is a domain as shown, lower-case ASCII, as `isValidMailDomain` requires (`src/address.ts:36-38`; at most 253 characters). Lower-casing before matching is friendlier, and `isAddressAvailable` already lower-cases its input (`src/provisioning.ts:491`).
- `domain === env.MAIL_DOMAIN` → `a.domain = ''`. Anything else → `a.domain = domain`.
- `''` is internal and should be refused as `invalid_input` by the schema. A domain the organization does not own matches nothing, so the page is empty. Inboxes on custom domains belong only to the owner organization (trigger `0012:44-51`), so no cross-tenant inbox can match.
- Cursors stay `(createdAt, inboxId)`, so a filtered page continues correctly. The UI should still restart from the first page when the filter changes, as it does for "Show deleted" (`agent-inboxes-page.tsx:43-60`).
- The audit details become `{ limit, includeDeleted, domain }`. A domain name is not personal data in this context.

## 7. Docs to update

- **This repo:**
  - `README.md:61-70` and `:105-110`: the provisioning method list.
  - ADR 0013 needs a short amendment saying the organization can read its registration and approvals but never write them. Its "Lists and the Agent API…" paragraph at `:15-17` is the place.
  - `GLOSSARY.md`: "Custom mail domain" (`:35-36`) is enough. Consider an entry for **approved recipient** if the UI uses that term.
  - `docs/features/01-inbox-provisioning.md`.
  - The `docs/research/README.md` build pipeline and session log, updated by the parent session, not this note.
- **Banquinha:**
  - `docs/plans/agent-inbox/inbox-requests.md`: record the request.
  - A new ticket under `docs/plans/agent-inbox/tickets/`, which also records the contract pin.
  - `packages/contracts/src/vendor/bnq-agent-inbox/SOURCE.md`, updated by the sync script.
  - The terminology table that `copy.ts:4` refers to.
  - Both message catalogues.

## Proposed shape

### Contract additions (`src/contract/provisioning.ts`)

```ts
// Inputs

export interface ListInboxesInputV1 {
  readonly schemaVersion: 1;
  /** 1 to 100; 50 when left out. */
  readonly limit?: number;
  readonly cursor?: InboxCursorV1;
  /** Deleted inboxes are left out unless asked for. */
  readonly includeDeleted?: boolean;
  /**
   * Only inboxes whose address is on this domain, as addresses show it: the
   * shared domain (such as `bnq.pt`) or the organization's custom mail
   * domain. Lower-cased before matching; a domain the organization has no
   * inbox on gives an empty page. Older services refuse it as `invalid_input`.
   */
  readonly domain?: string;
}

export interface ListMailDomainsInputV1 {
  readonly schemaVersion: 1;
}

// Outputs

export const MAIL_DOMAIN_RECIPIENT_STATES = ["available", "in_use", "tombstoned"] as const;
/**
 * `available`: approved and never used, so `createInbox` may take it while the
 * domain is enabled. `in_use`: an active or paused inbox (or one still being
 * created) holds it. `tombstoned`: its inbox was deleted; it can never be used again.
 */
export type MailDomainRecipientStateV1 = (typeof MAIL_DOMAIN_RECIPIENT_STATES)[number];

/** A local part an operator approved on a custom mail domain (ADR 0013). */
export interface MailDomainRecipientV1 {
  readonly localPart: string;
  /** `localPart@domain`. */
  readonly address: string;
  readonly approvedAt: number;
  readonly state: MailDomainRecipientStateV1;
  /** The inbox holding or last holding it; left out while `available` or while the inbox is still being created. */
  readonly inboxId?: string;
}

/**
 * One of the organization's custom mail domains, registered by an operator.
 * While `enabled` is false, mail to it is refused and `createInbox` and
 * `isAddressAvailable` answer `unavailable`; existing inboxes stay.
 */
export interface MailDomainV1 {
  readonly domain: string;
  readonly enabled: boolean;
  readonly verifiedAt: number;
  /** Ordered by local part. */
  readonly recipients: ReadonlyArray<MailDomainRecipientV1>;
}

/** Empty when the organization uses only the shared domain. */
export interface MailDomainListV1 {
  readonly mailDomains: ReadonlyArray<MailDomainV1>;
}

// Method table
//   /** The organization's custom mail domains and their approved recipients. Read-only: operators register and approve (ADR 0013). */
//   listMailDomains(ctx: ProvisioningContextV1, input: ListMailDomainsInputV1): Promise<ProvisioningResult<MailDomainListV1>>;
// PROVISIONING_METHODS: listMailDomains: "read",
```

The implementation goes in `src/mail-domains.ts`, next to the existing reads. It is one query: `mail_domains d WHERE d.organization_id = ?`, `JOIN mail_domain_recipients r`, `LEFT JOIN addresses a ON (a.domain, a.local_part) = (r.domain, r.local_part)`, `LEFT JOIN inboxes i ON i.id = a.inbox_id`.

- `state`: no `a` → `available`; `a.tombstoned_at` set → `tombstoned`; otherwise `in_use`.
- `inboxId` only when `i.provisioned_at IS NOT NULL`, the same hiding rule `listInboxes` uses.

The entrypoint method uses `decodeStrict(ListMailDomainsInputV1)` and audits `{ domains, recipients }` counts.

The `domain` filter is `domain: Schema.optionalKey(MailDomain)` in `ListInboxesInputV1`. `MailDomain` is a string of 1–253 characters, checked with `isValidMailDomain` after lower-casing. `control.ts` `listInboxes` gains `page.domain?: string` (already mapped to the stored form) and adds `AND a.domain = ?` only when it is set.

### Tests (this repo)

- `test/provisioning-contract.test.ts`: the new hash; `typeChecks.listMailDomains`; the `listInboxes` example with `domain` (optional); a `listMailDomains` example; bounds (254 characters refused, `''` refused, upper case lower-cased or refused, per the choice made).
- `test/provisioning-surface.test.ts`: add `listMailDomains` to the method list.
- `test/custom-mail-domains.test.ts` (reuse `register`, `:9-16`):
  - An organization without a domain gets `[]`.
  - A registered domain shows `enabled`, `verifiedAt` and recipients sorted.
  - The states change from `available` to `in_use` after `createInbox`, and to `tombstoned` after `deleteInbox`.
  - A half-created inbox is `in_use` without `inboxId`.
  - A disabled domain is still listed with `enabled: false`.
  - Another organization never sees the domain.
  - Every role, viewer and impersonating included, may read.
  - One audit row per call, refusals included.
- `test/provisioning-inboxes.test.ts` or `custom-mail-domains.test.ts`, for the `domain` filter:
  - Shared-domain and custom-domain inboxes split correctly, and `MAIL_DOMAIN` selects the `''` rows.
  - An unknown domain gives an empty page.
  - Cursor paging works under the filter, and so does `includeDeleted` combined with `domain`.
  - Upper-case input is handled as decided.
  - An organization with no custom domain that filters on another organization's domain gets nothing.

### Banquinha changes (one PR after the inbox deploys)

1. Sync the contract with `sync-agent-inbox-contract.mjs`. Update the pins in `packages/contracts/src/agent-inbox.ts`, `agent-inbox.test.ts`, `SOURCE.md` and the `source.commit` of `reserved-hostnames.json`.
2. In `port.ts`, add `listMailDomains` to `forwardProvisioningPort`. `listInboxes` already forwards any input through `definedFields`.
3. In `provisioning-fake.ts`:
   - Model custom domains with a fake-only `seedMailDomain({ organizationId, domain, enabled, recipients })`.
   - `createInbox`, `isAddressAvailable` and `listInboxes.mailDomain` follow the service: the registered domain is used, a disabled one is `unavailable`, and a non-approved name is `reserved`.
   - Implement `listMailDomains` and the `domain` filter.
   - Also fix the missing `mailDomain` in `listInboxes`.
4. In `provisioning-conformance.test.ts`, add an optional `seedMailDomain` to `Harness`. Cases run against every harness: empty list, every role can read, filter on the shared domain, unknown domain gives an empty page. Cases that need a seeded domain run against the fake only.
5. In `agent-inbox.functions.ts`:
   - `listAgentMailDomains` (GET, `readAgentInbox`, `expectedOrganizationId`).
   - `listAgentInboxesInput` gains `domain: z.string().max(253).optional()`, sent only when set.
6. Add `AgentMailDomainList` to `agent-inbox.types.ts`.
7. For the UI, either:
   - (a) a third tab, "Domains", on a new route `routes/agent-inboxes_.domains.tsx`. It takes the Agents route's loader pattern, a `mail-domains-page.tsx` and a pure `mail-domains-view.tsx`: the domain, an enabled or disabled badge with an explanation, and an approved-address table with state and a link to the inbox. Or
   - (b) a section on the Inboxes page.

   Plus a domain `<select>` on the inbox list. Its options are the shared domain plus `mailDomains[].domain`, and changing it reloads from the first page, as "Show deleted" does. Extend `AgentInboxTabs` with `'domains'`. Hide the tab or section when `mailDomains` is empty, or show a short "no custom domain" note.
8. Add copy keys to `messages/pt-PT.json` and `messages/en.json`, regenerate Paraglide, and update `copy.ts` and the terminology table.

### Tests (Banquinha)

- Server functions: success mapping; every role reads; organization mismatch → `stale`; disabled feature → `not_found`; an old service (rejected RPC or `invalid_input` on `domain`) → `unavailable`, with the page still rendering the inbox list.
- Views: the domain table states (available, in use, tombstoned, still being created), the disabled badge, the empty state, and the filter control resetting paging.
- Route loader test for the new route, following `routes/-agent-inboxes_.agents.route.test.ts`.
- `port.test.ts`: `listMailDomains` forwards, and `domain: undefined` is dropped.
- Conformance, as above, plus the contract pin test.

## Open questions

1. **Tab or section?** Domains usually number zero or one per organization. A section on the Inboxes page, shown only when a domain exists, may be enough. A tab matches "a mail-domains view" more literally. This is a product choice.
2. **Should the shared domain appear in `listMailDomains`?** I propose not: it has no approvals, and `InboxListV1.mailDomain` already names the default. For agents, though, one call answering "which domains can I use" would also need the shared domain, which only exists while the organization has no custom domain (§1). One option is an extra `mailDomain` field (the server-selected default, as on `InboxListV1`).
3. **A cap on recipients per response.** Operator registrations hold at most 50 (`scripts/custom-mail-domain.ts:62`), but re-applying a registration can extend the list. Should we accept "no pagination, at most a few hundred" in the contract's doc comment, or add a cursor now? I recommend documenting the bound and no cursor.
4. **An `in_use` inbox still being created:** report it as `in_use` without `inboxId` (proposed), or add a `pending` state? `pending` adds a state the dashboard must translate, for a window that is normally seconds and at most a day (`src/contract/provisioning.ts:697-706`).
5. **Upper-case domain input:** lower-case it silently (friendlier, and `isAddressAvailable` does the same for local parts), or refuse it like other canonical inputs? I recommend lower-casing it.
6. **Agents later:** should the Agent API (`GET /v1/inboxes`) or MCP expose any of this? That is out of scope for the provisioning contract and needs its own decision (ADR 0006 scopes are per inbox, not per organization).
7. **Banquinha's own permission for the view:** reads need only membership in the gateway (`gateway.server.ts:234-236`). Confirm that viewers seeing the approved-address inventory is intended. ADR 0004 says yes on the inbox side.
