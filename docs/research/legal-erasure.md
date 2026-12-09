# Research: erasure, backups and access requests (counsel brief section C)

> **Not legal advice.** This note puts the primary sources beside counsel
> brief section C so the co-founders can decide the positions before launch
> (grilling ticket [#113](https://github.com/Quick-Release/bnq-agent-inbox/issues/113));
> counsel reviews after launch. It gathers facts and options. It decides
> nothing.

- **Question:** [#107](https://github.com/Quick-Release/bnq-agent-inbox/issues/107),
  part of the go-live map [#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84).
  What do the sources say about questions C1 to C5 of the
  [counsel brief](../data-protection/counsel-brief.md#c-erasure-and-access)?
- **Date researched:** 2026-12-09
- **Method:** reading only. Nothing was run on Cloudflare and no code was
  changed. The service as built is taken from the
  [processing facts sheet](../data-protection/processing-facts-sheet.md)
  ("Erasure and the recovery lag"), [ADR 0010](../adr/0010-data-protection-retention-and-erasure.md),
  the [access-copy](../runbooks/access-copy.md) and
  [point-in-time restore](../runbooks/point-in-time-restore.md) runbooks,
  and `src/inbox-erasure.ts` on `main` at `902956f`. The earlier
  [data-protection.md](data-protection.md) research is the starting point;
  this note goes further only on section C.
- **Sources** (all read on 2026-12-09):
  - **GDPR**, Regulation (EU) 2016/679, English text on EUR-Lex:
    [CELEX 32016R0679](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016R0679).
    Articles 4(9), 4(10), 12, 15, 17, 19, 20, 28(3)(e) and (g), 32(1)(c);
    recitals 65, 66, 68. Cited below as "GDPR Art. n".
  - **EDPB** [Guidelines 01/2022 on data subject rights: right of access](https://www.edpb.europa.eu/system/files/documents/2023-04/edpb_guidelines_202201_data_subject_rights_access_v2_en.pdf),
    version 2.1 (adopted 28 March 2023, minor corrections 30 May 2024; cited "EDPB 01/2022 §n").
  - **EDPB** [Guidelines 07/2020 on controller and processor](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf),
    version 2.0 (cited "EDPB 07/2020 §n").
  - **EDPB** [2025 Coordinated Enforcement Action: implementation of the right to erasure](https://www.edpb.europa.eu/system/files/2026-02/edpb_cef-report_2025_right-to-erasure_en.pdf),
    adopted 10 February 2026 (cited "CEF 2025"), and its
    [document page](https://www.edpb.europa.eu/documents/coordinated-enforcement-framework/coordinated-enforcement-action-implementation-of-the-0_en).
  - **WP29** [Guidelines on the right to data portability, WP242 rev.01](https://ec.europa.eu/newsroom/article29/redirection/document/44099),
    revised 5 April 2017, endorsed by the EDPB (cited "WP242").
  - **CJEU**, judgments on EUR-Lex:
    [C-154/21 Österreichische Post](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62021CJ0154) (12 January 2023),
    [C-487/21 Österreichische Datenschutzbehörde (F.F.)](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62021CJ0487) (4 May 2023),
    [C-579/21 Pankki S](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62021CJ0579) (22 June 2023),
    [C-307/22 FT v DW](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62022CJ0307) (26 October 2023),
    [C-129/21 Proximus](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62021CJ0129) (27 October 2022).
  - **Supervisory authorities:**
    the CNPD's note on the 2025 action, [CNPD participou na ação coordenada de 2025](https://www.cnpd.pt/comunicacao-publica/noticias/cnpd-participou-na-acao-de-supervisao-coordenada-europeia-em-2025-dedicada-ao-direito-ao-apagamento);
    the CNIL's [Droit à l'effacement : bilan des contrôles](https://www.cnil.fr/fr/droit-effacement-bilan-cnil-action-europeenne) (18 February 2026);
    the ICO's [Right to erasure](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/right-to-erasure/)
    (UK GDPR; persuasive only in the EU, see the caveat under C1).
  - **Cloudflare docs:** [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/),
    [Durable Objects SQLite storage API (PITR)](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).
- **What was not found.** No EDPB guideline, CJEU judgment, or CNPD or CNIL
  guidance states how fast erasure must reach backups. The EDPB itself says
  the question is open (C1 below). No source deals with agent-written label
  names (C3). Lei n.º 58/2019 adds nothing specific to Arts. 15, 17, 19 or 20
  for a processor; it was not reread for this note.

## Summary

| Question | What the sources support | Gap or risk |
| --- | --- | --- |
| C1 backups within 30 days | The EDPB accepts that erasure reaches a backup later than the live system, if the controller is transparent and keeps track of erasures to re-apply on restore. The ICO says the same and adds that the backup must be "beyond use". | No authority defines "without undue delay" for backups. The EDPB says it may issue guidance. 30 days is shorter than the one-month answer period, but that period is for informing the data subject, not a deadline for erasure. |
| C2 disclosing what erasure misses | The ICO requires being "absolutely clear" about what happens to backups. The EDPB requires transparency about backups. Nothing says disclosure cures data the controller could find and erase. | Mentions in other messages are personal data. The question is whether the controller *can* find them, which Art. 25 and EDPB 01/2022 §126 bear on. |
| C3 label names | A label holding a person's name is that person's data wherever it sits (Art. 4(1)). No source on labels. | Today only the erased messages' audit rows are cleared. Other messages' labels and audit rows keep the name. |
| C4 access and portability | A processor may assist by "enabling the controller to directly extract" the data or by manual routines (EDPB 07/2020 §131, EDPB 01/2022 §136). `.eml` keeps the metadata that WP242 asks for. | Art. 15 covers derived data (decisions, labels) and the dates of consultation (C-579/21). The runbook copies only `raw.eml`. A 7-day retention can delete mail before an operator acts. |
| C5 Art. 19 | Art. 19 binds the controller. A processor helps under Art. 28(3)(e). The data subject may ask for the actual recipients (C-154/21). | The readers list is returned once and then deleted. Agents' onward disclosures (for example to LLM providers) are invisible to us. |

## C1. "Removed at once from live storage, from recovery copies within 30 days"

### What the sources say

- **The law.** The controller "shall have the obligation to erase personal
  data without undue delay" when a ground applies (GDPR Art. 17(1)). Separately,
  the controller must tell the data subject what it did about a request
  "without undue delay and in any event within one month of receipt"
  (Art. 12(3)). The one month is a deadline to inform, not a fixed deadline
  for the erasure itself. Art. 17 has no backup exception. The security
  duty includes "the ability to restore the availability and access to
  personal data in a timely manner" (Art. 32(1)(c)), which is the reason
  backups exist. The processor must assist "insofar as this is possible"
  (Art. 28(3)(e)).
- **EDPB on backups (access guidelines).** EDPB 01/2022 §110 distinguishes
  archives from "back-up data that is personal data stored solely for the
  purpose of restoring the data in the case of a data loss event". It accepts
  that an erasure in the live system "will in some cases only be overwritten
  in the back-up data at the time of the subsequent back-up". During that gap
  the controller "needs to be transparent about this situation" and, where
  technically feasible, give access to what is in the backup. It names "a log
  of deletions in the live production system" as the way to know what a
  backup still holds. The paragraph is about access, but it is the EDPB's only
  published text accepting a lag between live deletion and backup deletion.
- **EDPB 2025 coordinated enforcement (CEF 2025 §4.2.6, "Issue 6").**
  Published February 2026, the most recent EDPB text on the subject:
  - Backups protect integrity, for example against ransomware, and "it might
    not always be advisable to modify or delete information from back-ups.
    But, in that case, organisations should have appropriate procedures to
    keep track of erasure requests and comply with them on restored systems".
  - Half the authorities raised concerns. Many controllers "were found not to
    have specific procedures and measures in place to handle erasure requests
    in the context of back-ups, relying either on automatic deletion measures
    (not specific to the erasure requests received) or on the implementation
    of retention periods". Some deleted only when a backup was overwritten
    "at set intervals, for instance, one month".
  - One authority could not conclude whether deletion "in increments spanning
    long periods of time" was "without undue delay" (Art. 17(1)).
  - The EDPB "may consider ... more guidance ... how controllers should
    practically deal with erasure in back-ups and what is meant by 'without
    undue delay' in this context". So there is no settled number.
  - Recommendations to controllers: follow established erasure standards, and
    "verify that erasure has been carried out and be able to demonstrate such
    erasure". The report also lists practices such as overwriting the data
    with random strings, and moving data to a store employees cannot reach
    before deleting it.
  - The report also finds that "many controllers also excluded back-up data
    by default, without providing a justification for doing so" (CEF 2025
    §4.2.1, Issue 1). Excluding backups is not the criticism; doing it
    silently and without justification is.
- **CNPD and CNIL.** Both published notes on the same action. They repeat the
  backup difficulty ("supressão de dados pessoais no contexto de cópias de
  segurança"; "supprimer les données personnelles des sauvegardes réalisées")
  and add no rule of their own. The CNIL reports two formal notices from the
  action, not about backups specifically. No CNPD decision on backups was
  found.
- **ICO (UK).** The ICO's page could not be fetched directly (it answers
  automated clients with 403). Its wording below is taken from search
  results and should be reread in a browser before anyone relies on it. You
  must "take steps to ensure erasure from backup systems as well as live
  systems". The ICO accepts that the data "will remain within the backup
  environment for a certain period of time until it is overwritten". The
  "key issue is to put the backup data 'beyond use'": not used for any other
  purpose and kept only "until it is replaced in line with an established
  schedule". Individuals must be told what happens to backups. This is UK
  GDPR guidance, persuasive only in the EU.
- **The platform.** D1 Time Travel "is always on", keeps "30 days on the
  Workers Paid plan", and a restore "is a *destructive* operation, and
  overwrites the database in place". Durable Object PITR restores "to any
  point in time in the past 30 days". Neither page offers a way to turn it
  off or to delete a single row from history.

### How the built design maps onto the sources

| Source expectation | Built today |
| --- | --- |
| Track erasures so they can be re-applied after a restore (CEF 2025; EDPB 01/2022 §110 "log of deletions") | Erasure ledger: ids only, kept 60 days (longer than the 30-day lag), re-applied by the [restore runbook](../runbooks/point-in-time-restore.md) |
| Backup "beyond use", not used for other purposes (ICO) | Recovery copies are reachable only through a restore, which ADR 0010 calls a last resort for our own bugs. Nothing in the repo reads recovery copies otherwise. |
| A fixed schedule after which the copy is gone (ICO; CEF 2025 on retention-based deletion) | 30 days, fixed by Cloudflare, not configurable |
| Being able to demonstrate erasure (CEF 2025) | `eraseMessages` returns counts and the ledger records ids. Nothing proves the recovery copies expired beyond Cloudflare's documentation. |
| Transparency to the data subject (EDPB 01/2022 §110; ICO) | The DPA is planned to say it. Telling the data subject falls on the organization (the controller), which needs wording to pass on. |
| Restore runbook rehearsed | **Not rehearsed** (runbook says so); it is a go-live check |

### Options

1. **Keep the position as stated** (live at once, recovery copies within 30
   days, ledger re-applied after any restore) and put it in the DPA and in
   wording the organization can hand to data subjects.
   _Repo change:_ none in code. The facts sheet and DPA text stay as they
   are. Add the data-subject-facing sentence to the
   [organization notice](../handover/organization-notice.md).
2. **Option 1, plus strengthen the evidence** the CEF asks for: rehearse the
   restore runbook on `skeleton` before go-live (already a go-live check),
   and describe the recovery copies as "beyond use" in the DPA: never read,
   restored only for our own faults, and the ledger always re-applied.
   _Repo change:_ a rehearsal record; one DPA sentence; possibly a test that
   the ledger outlives the lag (60 > 30 days) if one does not exist.
3. **Shorten or avoid the lag.** The sources found no way to shorten the 30
   days on Workers Paid (the brief says the same). Overwriting in place
   before deletion (the CEF's "strings of random characters") would not
   reach earlier recovery points either. Any real shortening means another
   storage product.
   _Repo change:_ large; not a pre-launch option.

## C2. Disclosing what erasure cannot reach

The limits as built are: mentions of the person in other messages or agent
decisions; the sender's address in the allowlist and its history; dead
letters and orphaned raw mail (14 days); Workers Logs (7 days) and Email
Routing analytics (31 days).

### What the sources say

- Art. 17(1) applies to "personal data concerning him or her". It has no
  exception for data that is hard to find. Its exceptions are in Art. 17(3);
  none is "technically difficult". A name inside another sender's mail is
  personal data of the person named (Art. 4(1)).
- Data protection by design applies to the controller "and any processors it
  uses", who "should also already have implemented functions enabling the
  compliance with data subject rights". That means "appropriate ways to find
  and retrieve information regarding a data subject" (EDPB 01/2022 §126). The
  same paragraph warns that "an excessive interpretation ... could lead to
  functions for finding and retrieving information that in itself pose a
  risk for the privacy of data subjects". The search must use identifiers the
  controller holds, such as names, user names or IP addresses, and extends to
  "records regarding third persons" likely to contain the subject's data
  (§125).
- The 2025 enforcement action criticised controllers that could not "locate
  all of the relevant data", and gives as an example that "one controller
  was of the opinion that the personal data included in emails was by
  default out-of-scope" (CEF 2025 §4.2.1, Issue 1).
- On data that is retained in fact, transparency is the EDPB's and the ICO's
  answer for backups (C1 above). No source treats disclosure as enough for
  live data the controller could find with its own search.
- For **retention-limited copies**, the EDPB accepts that data already
  deleted under a retention policy is no longer held (EDPB 01/2022 §37). That
  supports letting dead letters, orphaned mail and platform logs age out,
  provided their periods are fixed and justified (Art. 5(1)(e)).
- The processor's duty is "insofar as this is possible", "taking into account
  the nature of the processing" (Art. 28(3)(e)). The details belong in the
  contract or an annex (EDPB 07/2020 §130).

### Analysis

The limits fall into two kinds:

- **Things that age out on a fixed, short schedule**: dead letters, orphaned
  raw mail, Workers Logs and Email Routing analytics. These fit the
  backup reasoning: fixed periods, not used for other purposes, disclosed.
- **Live data that lasts as long as the inbox**: mentions in other messages
  and decisions, and the allowlist entries and their history. The second
  kind is where the sources give least cover. EDPB 01/2022 §125 to §126
  expects a search over records about third persons. Retention (90 days by
  default, 2 years at most) bounds them, but not on the person's request.

### Options

1. **Disclose, as built.** The DPA and the organization notice list the
   limits. The organization, as controller, decides for each request whether
   to search further itself (its agents can full-text search with `q`) and
   erase those messages by id.
   _Repo change:_ none in code. The facts sheet already lists the limits.
   Add a line in the organization notice telling the organization that
   full-text search over mentions is its own step.
2. **Give the organization a tool for mentions.** A provisioning method
   (owner and admin only, like `findMessages`) that runs the existing
   full-text search for a name or address and returns metadata only. The
   organization chooses what to erase by id. It answers §126 without the
   service judging what is a "mention".
   _Repo change:_ one provisioning method over the existing search index
   (`src/search-query.ts`), its access class, audit row and tests; the facts
   sheet; the contract schema in `src/contract`.
3. **Erase allowlist entries on request.** Remove an address from the
   allowlist and rewrite its change history (this overlaps B4).
   _Repo change:_ a history rewrite in `src/sender-policy.ts`; it touches
   counsel brief B4.
4. **Shorten the platform periods.** Not possible for Workers Logs and Email
   Routing analytics on this plan (counsel brief E1, E2). Dead-letter and
   orphan periods are ours (14 days) and could shrink.
   _Repo change:_ config values `retentionLimits.*` and the facts sheet.

## C3. Label names as content

### What the sources say

- No source deals with labels or tags. The general rules: information
  relating to an identifiable person is personal data (Art. 4(1)), and
  erasure covers personal data "concerning him or her" wherever it sits
  (Art. 17(1)). Right of access covers "inferred and derived data, including
  personal data created by a service provider" (EDPB 01/2022 §99), which
  includes labels an agent attaches.
- Not supported by any source, but a fact of the design: a label name is
  chosen by an agent (`[a-z0-9._:-]{1,64}`), so it can hold a person's name
  (for example `client:joao-silva`), and the same name can sit on many
  messages from many senders.

### As built

`clearAuditLabels` (`src/inbox-erasure.ts`) sets `labels_added` and
`labels_removed` to empty lists in the act-audit rows of the erased messages
only. The `message_labels` rows go with the message. A label of the same
name on **other** messages, and in their act-audit rows, stays. So does any
decision text that repeats it (C2's mentions problem).

### Options

1. **Keep as built** and disclose label names alongside C2's mentions: the
   organization controls what its agents write.
   _Repo change:_ none; one line in the facts sheet's "does not reach" list.
2. **Erase by label name.** An owner or admin names a label; the inbox drops
   it from every message and clears it from every act-audit row.
   _Repo change:_ a provisioning method or an `eraseMessages` option, a query
   over `message_labels` and `details` JSON in `src/inbox-erasure.ts`, tests;
   facts sheet.
3. **Discourage personal data in labels.** State in the agent-facing
   documentation and the DPA that labels are categories, not names, and that
   the organization's agents must not put personal data in them.
   _Repo change:_ docs only (agent API / MCP tool descriptions, organization
   notice). It does not erase anything already written.
4. **Keep only label ids in audits.** The audit would record an id, not the
   text, so clearing the label once clears it everywhere.
   _Repo change:_ a schema change to labels and act audit (ADR 0009); large.

## C4. Metadata search plus operator raw copies as processor assistance for Arts. 15 and 20

### What the sources say

**What the processor must do.**
- The contract must oblige the processor to assist "by appropriate technical
  and organisational measures, insofar as this is possible" (Art. 28(3)(e)).
  "The nature of this assistance may vary greatly"; the details "should be
  included in the contract or in an annex" (EDPB 07/2020 §130).
- "the assistance may simply consist in promptly forwarding any request
  received and/or enabling the controller to directly extract and manage the
  relevant personal data", with more specific duties when the processor is
  the one able to extract the data (EDPB 07/2020 §131).
- "the deadlines set out by Chapter III cannot be extended by the controller
  based on the fact that the necessary information must be provided by the
  processor" (EDPB 07/2020 §132). The controller has one month (Art. 12(3)),
  so any operator step eats into the organization's month.
- The controller's search "naturally has to be extended to also include
  personal data processed by the processor" (EDPB 01/2022 §125 and footnote
  75, citing Art. 28(3)(e)).
- Manual routines are acceptable, even for large controllers (EDPB 01/2022
  §136).

**What Art. 15 covers.**
- A copy is "a faithful and intelligible reproduction of all those data",
  including whole documents where needed to exercise one's rights
  (C-487/21, operative part 1). The first copy is free whatever the motive
  (C-307/22).
- Access covers "inferred and derived data, including personal data created
  by a service provider" (EDPB 01/2022 §99). In this service that means the
  agents' decisions about a message, its labels and its message state, not
  only the raw mail.
- "information relating to consultation operations ... concerning the dates
  and purposes of those operations" is part of access; the identity of
  employees acting under the controller's authority is not, unless essential
  (C-579/21, operative part 2). `message_access` (which principal read the
  message, first and last time) is this kind of record.
- Short retention: the controller must prepare in advance so that access can
  be given "before the data will have to be deleted" and "in the case of
  short retention periods, the measures ... should be adapted"
  (EDPB 01/2022 §38). Inbox retention can be as short as 7 days.
- Data already deleted under a retention policy need not be provided
  (EDPB 01/2022 §37).
- The copy goes through the controller, which applies Art. 15(4) (others'
  rights). The access-copy runbook already does this.

**What Art. 20 covers.**
- It applies only to data the subject "provided" and only where the basis is
  consent or contract, processed by automated means (Art. 20(1)). For mail
  received from third parties, an organization's basis is often legitimate
  interest, where Art. 20 does not apply (WP242 p. 8 lists it only as good
  practice). Where a sender is under contract with the organization, it can
  apply.
- "provided by" includes data observed through the use of the service, not
  inferred data (WP242 pp. 10-11). Decisions and labels are out of Art. 20 scope.
- Processors: the Art. 28 contract must include the assistance duty, and
  "the data controller should therefore implement specific procedures in
  cooperation with its data processors to answer data portability requests"
  (WP242 p. 6).
- Format: e-mail should be provided "in a format which preserves all the
  metadata"; a PDF of an inbox would not do (WP242 p. 18). A raw `.eml` file
  keeps all headers, so it fits. Portability adds no duty to keep data
  longer than the retention period (WP242 p. 6).

### How the built design maps onto the sources

| Source expectation | Built today |
| --- | --- |
| Controller can find what the processor holds (EDPB 01/2022 §125) | `findMessages` by sender: ids, times, kind, size, attachment count, state |
| Faithful copy of the data (C-487/21) | Raw `.eml` by an operator, per named message id ([runbook](../runbooks/access-copy.md)) |
| Derived data: decisions, labels (EDPB 01/2022 §99) | **Not covered**: neither `findMessages` nor the runbook returns decisions or labels |
| Consultation dates (C-579/21) | **Not covered**: `message_access` is returned only on erasure, not on lookup |
| Fit within the controller's one month (EDPB 07/2020 §132) | No promised operator turnaround; runbook **not rehearsed** |
| Access before short retention deletes the data (EDPB 01/2022 §38) | **No hold**: retention deletes mail whatever its state; 7-day inboxes can lose mail before an operator acts |
| Portable format preserving metadata (WP242) | `.eml` meets it for raw mail |

### Options

1. **As built, plus contract terms.** The DPA annex describes the assistance
   (EDPB 07/2020 §130): `findMessages` self-service, operator copies on
   request within a stated number of working days, and what is not provided.
   _Repo change:_ docs only (DPA, facts sheet); rehearse the runbook.
2. **Close the Art. 15 content gaps in the lookup.** Have `findMessages` (or
   a sibling method) also return, per message, its labels, decisions and
   readers (`message_access`). These are metadata the organization already
   sees through its agents, but not through provisioning.
   _Repo change:_ provisioning schema and `src/inbox-erasure.ts` lookup,
   tests, facts sheet. `restricted_read` already gates it.
3. **Hold mail under a pending request.** A provisioning flag that excludes
   named messages from retention until released (Art. 18-like), answering
   EDPB 01/2022 §38.
   _Repo change:_ a column, the retention query in `src/inbox-do.ts`,
   provisioning method, tests; touches B1 (retention "whatever its state").
4. **Self-service export before go-live.** The organization downloads `.eml`
   (and optionally a JSON of decisions and labels) itself, removing the
   operator from the path. The brief's "if changed" line.
   _Repo change:_ largest: a new provisioning method streaming R2 objects
   through Banquinha; was deferred to #4.

## C5. What Art. 19 needs from a processor

### What the sources say

- Art. 19: "The controller shall communicate any rectification or erasure
  ... to each recipient to whom the personal data have been disclosed,
  unless this proves impossible or involves disproportionate effort. The
  controller shall inform the data subject about those recipients if the
  data subject requests it." The duty is the controller's. The processor's
  part is assistance under Art. 28(3)(e), insofar as possible.
- "Recipient" is anyone "to which the personal data are disclosed, whether
  a third party or not" (Art. 4(9)). Processors count as recipients. Persons
  "under the direct authority of the controller" are not third parties
  (Art. 4(10)), and the controller's employees acting under its instructions
  are not "recipients" for Art. 15(1)(c) (C-579/21 §73). The EDPB calls
  recipient and third party "relative concepts" (EDPB 07/2020 §85).
- The data subject is entitled to the **actual identity** of recipients, not
  only categories, unless they cannot be identified or the request is
  manifestly unfounded or excessive (C-154/21, operative part). The Court
  reads Art. 19's second sentence as conferring that right (C-154/21
  §40-41).
- A controller must, by technical and organisational measures, tell other
  controllers that received the data from it about an erasure; this follows
  from Arts. 5(2) and 24 read with Art. 19 (C-129/21 Proximus §81-83).
- Art. 19 also covers rectification and restriction (Arts. 16, 18). The
  service has no restriction feature (see C4 option 3).

### Analysis

- In this service the disclosures that matter are to **agent principals**
  the organization created and to whatever an agent passes mail on to.
  Whether an agent principal is a "recipient" depends on who runs it: an
  agent run by the organization is closer to its own staff (C-579/21); an
  agent run by an outside vendor, or one that sends mail to an LLM provider,
  makes that party a recipient. The service sees only the first hop: which
  principal read the body or an attachment, and when.
- Quick-Release and Cloudflare are recipients too, but the erasure is carried
  out in their systems, so no separate notice is needed for them. Recovery
  copies are covered by C1.
- The readers list is returned once, in the `eraseMessages` response, then
  deleted with `message_access`. The erasure ledger keeps ids only. If the
  organization does not keep the response, it cannot later answer "who were
  the recipients" (Art. 19, second sentence) from our side.
- Readers are principal ids, first and last read. A deleted principal's name
  is anonymised after its period (B2), so an old id may no longer resolve to
  a name the organization recognises.

### Options

1. **As built, plus the DPA saying so.** The readers list is the processor's
   whole Art. 19 assistance. The organization must keep it, and it is
   responsible for onward recipients of its own agents (ties to A4).
   _Repo change:_ docs only (DPA, facts sheet, organization notice).
2. **Readers available before erasure.** Return `message_access` from the
   lookup (C4 option 2) so the organization can notify recipients and answer
   Art. 15(1)(c) before it erases.
   _Repo change:_ as C4 option 2.
3. **Keep readers with the ledger entry.** Store the principal ids with the
   erasure ledger entry for its 60 days, so a lost response can be fetched
   again.
   _Repo change:_ ledger schema (`src/erasure-ledger.ts`), a read method,
   tests; the ledger stops being "ids of messages only". Principal ids are not
   personal data of the sender.
4. **Return principal names with readers.** Add each reader's current name
   (or "deleted") to the response so the organization can identify the
   recipient without a second lookup.
   _Repo change:_ a D1 join in the erase path; small.

## Open for the grilling

The co-founders decide in [#113](https://github.com/Quick-Release/bnq-agent-inbox/issues/113):

1. **C1:** Keep "live at once, recovery copies within 30 days" as the
   launch position, knowing no authority has defined "without undue delay"
   for backups and the EDPB has said it may? Is rehearsing the restore runbook
   before go-live required, or only before the first restore? Is "beyond use"
   language going into the DPA?
2. **C1/C2:** What sentence does the organization notice give data
   subjects about recovery copies and the other platform copies?
3. **C2:** Is disclosure enough for live mentions in other messages and
   decisions, or does a metadata-only mention search (option 2) go in before
   launch? Allowlist entries: disclose, or rewrite history (with B4)?
4. **C3:** Labels: keep and disclose, erase by label name, or a documentation
   rule that labels carry no personal data (or a combination)?
5. **C4:** Which Art. 15 data does the lookup return at launch: only
   message metadata, or also labels, decisions and readers? What operator
   turnaround does the DPA promise for raw copies, given the organization's
   one-month limit?
6. **C4:** Is a retention hold needed for inboxes with short periods, or is
   it accepted that a 7-day inbox may delete mail before a copy is made?
   (Interacts with B1.)
7. **C4:** Does self-service export stay deferred to #4, given that the
   operator path is unrehearsed?
8. **C5:** Is the one-time readers list the whole Art. 19 assistance, or are
   readers kept with the ledger or returned before erasure? Does the DPA state
   that onward recipients of the organization's own agents are the
   organization's matter (with A4)?
