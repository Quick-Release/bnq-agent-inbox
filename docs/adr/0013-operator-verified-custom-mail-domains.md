# 0013 — Organization-owned custom mail domains with approved recipients

Organizations may receive mail on a domain they control instead of the shared
stage domain. Domain ownership and recipient inventory are operator decisions,
never claims a browser or provisioning caller can make. Each organization has
at most one registered custom domain. Its domain, zone and organization are
immutable, even after disabling intake; no transfers or implicit address reuse.
This extends ADR 0001's shared-domain design without changing its routing,
reserved-name, sender-policy or no-alias rules.

Address identity is now `(domain, local part)`, with permanent tombstones per
full address. The empty stored domain preserves each stage's existing addresses.
Existing inboxes, IDs and grants keep their original address; changing addresses
requires a new inbox. Requests remain idempotent by organization and request ID,
including a retry after the organization registers a domain. Lists and the Agent
API format each inbox's own address. The list contract adds optional `mailDomain`
for the Dashboard's new-inbox form; old callers remain supported.

Amended 2026-12-15 (#191): the organization may read, never write, its
registration. `listMailDomains` is a plain read, open to every role as ADR 0004
opens reads: the domain, `enabled`, `verifiedAt` and each approved recipient's
state and inbox. It leaves out the shared domain and never shows the zone id.
`listInboxes` takes an optional `domain` filter; the shared domain matches the
stored empty domain.

Custom recipients require explicit approval after a DNS records API host check.
The operator tool checks the live zone/account, deployed Worker capability and
control database before writing, records the decision, and enables the domain
last. Missing approvals and disabled domains fail closed. D1 triggers enforce
ownership at address allocation and prevent tenant transfers. Ingestion uses the
envelope's complete address, checks domain ownership and recipient approval, and
gives unknown, disabled, paused and deleted recipients the same rejection.

We considered expanding the runtime DNS token to every customer zone. Instead,
the existing token remains scoped to the primary zone (ADR 0008); a short-lived
operator token checks each custom recipient before approval. A new recipient
needs a new operator check. Later DNS changes must not assign an approved mail
name to a site, just as on the primary domain after inbox creation.

Custom-zone Email Routing and DNS stay outside Alchemy. Registration does not
change MX, forwarding, sender policies, agent grants or existing mail hosting.
The [cutover runbook](../runbooks/custom-mail-domain.md) preserves existing
archives and outbound SMTP. There is still no outbound Agent Inbox service.
After custom addresses exist, do not roll back to code that looks up only local
parts: use the hold switch and a forward fix. Disabling the custom domain and
restoring its old MX is the mail-routing rollback.
