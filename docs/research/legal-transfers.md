# Research: EU storage, processing anywhere, and the DPF (counsel brief D)

> **Not legal advice.** The co-founders decided to launch before counsel
> reviews the data-protection positions; counsel reviews after launch. This
> note gathers what the primary sources say and lays out the options. It
> makes no decision: that is the grilling ticket
> [#114](https://github.com/Quick-Release/bnq-agent-inbox/issues/114).

- **Question:** [#108](https://github.com/Quick-Release/bnq-agent-inbox/issues/108),
  counsel brief section D
  ([`counsel-brief.md`](../data-protection/counsel-brief.md#d-residency-and-transfers)).
  **D1:** is EU-jurisdiction storage, with processing outside the EEA under
  Cloudflare's DPA (SCCs, plus the EU–US Data Privacy Framework with the SCCs
  as fallback), a valid transfer basis; what is the status of the DPF and of
  appeal C-703/25 P today; what do terms usually say, including a fallback if
  the DPF falls. **D2:** Workers Logs stored globally.
- **Date researched:** 2026-12-09. Reading only; nothing was run on
  Cloudflare and no code was changed.
- **Repo inputs:** [`processing-facts-sheet.md`](../data-protection/processing-facts-sheet.md)
  (Roles, Transfers, Sub-processors), [ADR 0002](../adr/0002-storage-split-d1-do-r2.md),
  [ADR 0010](../adr/0010-data-protection-retention-and-erasure.md),
  [`data-protection.md`](data-protection.md) (§§ summary 8–9), and
  `alchemy.run.ts:156` (`logs: { enabled: true, invocationLogs: true }`) at
  `902956f`.
- **Primary sources read (all fetched 2026-12-09):**
  - **GDPR**, Regulation (EU) 2016/679, EUR-Lex HTML
    ([CELEX 32016R0679](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016R0679)):
    Arts. 13(1)(f), 28(3)(a), 30(1)(e) and (2)(c), 44, 45, 46.
  - **DPF adequacy decision**, Commission Implementing Decision (EU) 2023/1795
    of 10 July 2023 ([CELEX 32023D1795](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX%3A32023D1795)):
    Arts. 1 and 3, recitals 55 and 58–60.
  - **SCC decision**, Commission Implementing Decision (EU) 2021/914
    ([CELEX 32021D0914](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32021D0914)):
    recital 7, Clauses 14 and 16.
  - **Commission:** [first periodic review of the DPF](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=celex:52024DC0451)
    (COM(2024) 451 final, 9 October 2024);
    [adequacy decisions page](https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/adequacy-decisions_en);
    [EU–US data transfers page](https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/eu-us-data-transfers_en).
  - **Courts:** General Court judgment of 3 September 2025, Latombe v
    Commission, [T-553/23](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62023TJ0553)
    (ECLI:EU:T:2025:831); appeal notice in
    [C-703/25 P](https://eur-lex.europa.eu/legal-content/EN/TXT/PDF/?uri=OJ%3AC_202506610)
    (OJ C/2025/6610, 22.12.2025); the CURIA case list for
    [C-703/25](https://juris.curia.europa.eu/juris/liste.jsf?num=C-703/25&language=en).
  - **EDPB:** [Guidelines 05/2021 on Art. 3 and Chapter V](https://www.edpb.europa.eu/system/files/documents/2023-02/edpb_guidelines_05-2021_interplay_between_the_application_of_art3-chapter_v_of_the_gdpr_v2_en_0.pdf)
    (v2.0); [Recommendations 01/2020 on supplementary measures](https://edpb.europa.eu/system/files/2021-06/edpb_recommendations_202001vo.2.0_supplementarymeasurestransferstools_en.pdf)
    (v2.0); [Guidelines 07/2020 on controller and processor](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf);
    [FAQ on C-311/18 (Schrems II)](https://www.edpb.europa.eu/sites/default/files/files/file1/20200724_edpb_faqoncjeuc31118_en.pdf);
    [letter to Commissioner McGrath on Trump v. Slaughter](https://www.edpb.europa.eu/system/files/2026-08/edpb_letter_20260731_us_supremecourt_judgment_trump_v_slaughter_en.pdf)
    (31 July 2026).
  - **Cloudflare terms:** [Customer DPA](https://www.cloudflare.com/cloudflare-customer-dpa/)
    v6.4, effective 3 April 2026 (§§1.1, 4.3–4.4, 6.1–6.5, 7);
    [sub-processors for Cloudflare services](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/)
    (last updated 1 October 2025); DPF List entry
    [participant/5666](https://www.dataprivacyframework.gov/participant/5666).
  - **Cloudflare docs:** [Data Localization Suite](https://developers.cloudflare.com/data-localization/),
    [Customer Metadata Boundary](https://developers.cloudflare.com/data-localization/metadata-boundary/),
    [DLS product compatibility](https://developers.cloudflare.com/data-localization/compatibility/),
    [Durable Objects data location](https://developers.cloudflare.com/durable-objects/reference/data-location/),
    [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
    (modified 2026-12-08), [Workers Logpush](https://developers.cloudflare.com/workers/observability/logs/logpush/),
    [Tail Workers](https://developers.cloudflare.com/workers/observability/logs/tail-workers/).
- **Not read, or read only indirectly:**
  - The InfoCuria case page renders only in a browser. The CURIA list gives
    the status, but the 4 June 2026 order in C-703/25 P was not read; search
    results describe it as admitting an intervener.
  - The DPF List participant page renders only in a browser. Its fields
    below come from the search engine's copy of that official page, not a
    live read. **Check it by hand before relying on it.**
  - The EDPB's DPF FAQ for businesses v2.0 (January 2026) returned HTTP 403.
  - Lei n.º 58/2019 and CNPD guidance were not re-read for this note. Chapter
    V applies directly, and the earlier note found no Portuguese transfer
    rule.
  - The US Supreme Court opinion in *Trump v. Slaughter* (No. 25-332) is
    known here only through the EDPB letter.

## Facts that frame both questions

- **Roles** (facts sheet, Roles): each organization is the controller of its
  mail. Quick-Release is its processor and the controller of its own
  operational data (logs). Cloudflare, Inc., a US company, is Quick-Release's
  sub-processor.
- **What is EU-bound today** (ADR 0002): D1, R2, Durable Objects, Queues and
  the Workflow are created in the EU jurisdiction. An EU-jurisdiction Durable
  Object "only run[s] and store[s] data within a region". "Workers may still
  access Durable Objects constrained to a jurisdiction from anywhere in the
  world", and "A DurableObjectId will be logged outside of the specified
  jurisdiction" ([DO data location](https://developers.cloudflare.com/durable-objects/reference/data-location/)).
- **What is not EU-bound:** the SMTP edge (Email Routing), the Worker's
  execution (ingest, agent API, MCP), Workers Logs, and Cloudflare's own
  analytics stores (brief E2).

## D1. EU storage, processing anywhere

### What the sources say

**1. Using Cloudflare is a transfer, even for data stored in the EU.**

- The EDPB's three cumulative criteria for a transfer are: an exporter
  subject to the GDPR; that "discloses by transmission or otherwise makes
  personal data … available to another controller, joint controller or
  processor"; and an importer that "is in a third country, irrespective of
  whether or not this importer is subject to the GDPR" (Guidelines 05/2021,
  §2).
- "remote access from a third country … and/or storage in a cloud situated
  outside the EEA offered by a service provider, is also considered to be a
  transfer" (§2.2). In Example 11, a third-country processor remotely
  accessing data "stored in the EU" makes a transfer under Chapter V.
- Quick-Release (the exporter) hands mail to Cloudflare, Inc. (a US importer).
  So Chapter V applies whether or not the bytes rest in the EU. EU storage
  reduces where data rests. It does not remove the need for a transfer basis.
- Cloudflare's DPA says so itself: Cloudflare and its sub-processors "may
  process outside of the European Economic Area ('EEA'), Switzerland, and
  the United Kingdom" (DPA §6.1). The DPA makes no data-localisation
  commitment.
- Art. 44 GDPR also covers onward transfers, here from Cloudflare to its
  sub-processors. The list names Google LLC and Oracle America, Inc. for the
  "Developer Platform", in "EEA, US, …" locations. It names Cloudflare Group
  affiliates in the UK, Singapore, Australia, Japan, Canada, the UAE, India,
  Korea, Mexico, Malaysia and the US for "account and engineering support"
  ([sub-processor list](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/)).
  DPA §6.3 requires onward Restricted Transfers to comply with the law and
  the SCCs. §7 relies on Cloudflare's Global CBPR/PRP certification where
  the originating country recognises it.

**2. The bases Cloudflare's DPA provides.**

- **The DPF (Art. 45).** "a transfer of Personal Data to the United States
  pursuant to the Data Privacy Framework shall not be a Restricted Transfer"
  (DPA §1.1(p)). "Customer acknowledges that Cloudflare complies with the
  Data Privacy Framework" (§6.4).
- **The DPF decision.** The decision finds adequacy for "organisations in
  the United States that are included in the 'Data Privacy Framework List'"
  (2023/1795 Art. 1). A transfer on that basis "shall not require any
  specific authorisation" (GDPR Art. 45(1)).
- **Cloudflare's DPF List entry** (participant/5666, from the search engine's
  copy; verify by hand):
  - Status: "Active – Re-certification under Review" for the EU–US DPF, the
    UK Extension and the Swiss–US DPF.
  - Data covered: HR and non-HR.
  - Original EU–US certification 2016-11-09 (carried over from Privacy
    Shield).
  - Enforcement body: the FTC.
- **The SCCs (Art. 46(2)(c)) for any Restricted Transfer** (DPA §6.2).
  - Module Two applies where the customer is a controller, Module Three where
    it is a processor. Quick-Release, as the organizations' processor, falls
    under Module Three. For its own logs, as controller, Module Two.
  - Clause 9 Option 2 (general authorisation of sub-processors), with notice
    and objection as in §4.4.
  - Clause 17 Option 2, with German law as the fallback.
  - The SCCs prevail over the DPA (§6.2(e)).
- **The fallback if the DPF falls** (DPA §6.4, near-verbatim): "Cloudflare
  will notify Customer if its Data Privacy Framework certification lapses or
  is otherwise invalidated", and then "any transfers of Personal Data from
  Customer to Cloudflare shall immediately be deemed a Restricted Transfer"
  and "the provisions of Section 6.2 shall apply".
  - The switch to the SCCs is automatic and already signed. No new contract
    is needed.
  - §6.5: Cloudflare will reasonably assist with transfer assessments, at the
    customer's cost.
- **Limits of the SCC decision.** The SCCs may be used "only to the extent
  that the processing by the importer does not fall within the scope of"
  the GDPR (2021/914 recital 7). Whether Cloudflare, Inc.'s processing falls
  under Art. 3(2) is a question for counsel. Cloudflare's DPA uses the SCCs
  regardless, as is common.

**3. The SCC fallback brings duties that the DPF does not.**

- **Clause 14: the transfer impact assessment.** The parties warrant they
  have "no reason to believe" that the destination's laws prevent compliance,
  "taking due account" of factors including "the storage location of the
  data transferred" (14(b)(i)). They "agree to document the assessment … and
  make it available to the competent supervisory authority on request"
  (14(d)).
- **Clause 16: suspension.** If the importer cannot comply, "the data
  exporter shall suspend the transfer … until compliance is again ensured or
  the contract is terminated" (16(b)).
- **EDPB Recommendations 01/2020, Use Case 6.** For a processor that "needs
  access to the data in the clear", where public-authority access "goes
  beyond what is necessary and proportionate", the EDPB is "incapable of
  envisioning an effective technical measure" (para 94). Mail handling needs
  data in the clear. So under the SCCs alone, a Clause 14 assessment would
  rest on US law and its safeguards, not on encryption.
- **The Commission's view.** The US safeguards of Executive Order 14086,
  including the redress mechanism, "apply to all data transfers under the
  GDPR to companies in the US, regardless of the transfer mechanims used"
  (sic), and "also faciliate the use of other tools, such as standard
  contractual clauses" (sic)
  ([EU–US data transfers page](https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/eu-us-data-transfers_en)).
  - Implication: while EO 14086 stands, a Clause 14 assessment can cite it
    even if the adequacy decision falls.
  - If a court finds those safeguards insufficient, they fail for the SCCs as
    well. That is the Schrems II pattern.

**4. Status of the DPF today (2026-12-09).**

- **In force.** The Commission still lists "the United States (commercial
  organisations participating in the EU-US Data Privacy Framework)" among
  its adequacy decisions. The page shows no suspension or withdrawal.
- **Periodic review.** The first review concluded that the US had "put in
  place the necessary structures and procedures" and that the next review
  should come "after three years" (COM(2024) 451). That puts it around
  October 2027. Art. 3(4) of 2023/1795 leaves the periodicity to be agreed
  with the Art. 93 committee and the EDPB.
- **General Court, T-553/23 (3 September 2025).** The court "Dismisses the
  action" against the DPF. It also noted that if the US legal framework the
  Commission relied on changes, "the Commission is to decide, if necessary,
  to suspend, amend or repeal the contested decision or to limit its scope"
  (para 58), applying Art. 3(5) of the decision.
- **Appeal C-703/25 P.**
  - Lodged 31 October 2025 by the same applicant, with four grounds: Art. 47
    Charter and Art. 45(2) GDPR; whether the Data Protection Review Court is
    a tribunal "previously established by law"; bulk collection without
    prior authorisation; and the President's power to update bulk-collection
    objectives in secret (OJ C/2025/6610).
  - It asks the Court to set the judgment aside and annul 2023/1795, or to
    refer the case back.
  - The CURIA case list marks it "[Case in progress]". The only decision
    indexed is an order of 4 June 2026 (not read).
  - No hearing, Advocate General's opinion or judgment appears.
  - No official source gives a date for a ruling.
- **New pressure, 2026.** On 29 June 2026 the US Supreme Court, in *Trump v.
  Slaughter*, overruled *Humphrey's Executor*. It held that the FTC "must
  therefore be controlled by the Chief Executive", including the power to
  remove its Commissioners.
  - The DPF decision relies on the FTC's independence. Recital 60 says FTC
    Commissioners "may only be removed by the President for inefficiency,
    neglect of duty, or malfeasance in office".
  - On 31 July 2026 the EDPB asked the Commission "to closely assess whether
    this development affects the functioning of Commission Implementing
    Decision EU 2023/1795" (EDPB letter).
  - No Commission response was found on its pages.
  - This bears on the FTC's role in commercial enforcement under Art.
    45(2)(b) GDPR. It is separate from the surveillance questions raised in
    C-703/25 P. Either could lead to the decision being suspended, amended or
    annulled.
- **What happens if the decision falls.**
  - **Suspended or repealed by the Commission.** This happens "without
    retro-active effect" and "is without prejudice to transfers … pursuant
    to Articles 46 to 49" (Art. 45(5), (7)).
  - **Annulled by the Court.** Schrems II offered no grace period: "the
    Court has invalidated the Privacy Shield Decision without maintaining
    its effects" (EDPB FAQ on C-311/18, Q3).
  - **The organization leaves the DPF.** It must keep applying the
    Principles, return or delete the data, or protect it "by using a
    contract that fully reflects the requirements of the relevant standard
    contractual clauses" (2023/1795 recital 55).

**5. What the law requires our own terms to say.**

- **The processor contract (Art. 28(3)(a)).** It must bind the processor to
  documented instructions "including with regard to transfers of personal
  data to a third country". The contract "should specify the requirements
  for transfers to third countries … taking into account the provisions of
  Chapter V" (EDPB 07/2020 para 119).
  - "If the instructions by the controller do not allow for transfers …, the
    processor will not be allowed to assign the processing to a
    sub-processor in a third country" (para 120).
  - So Banquinha's DPA must authorise transfers to Cloudflare and name the
    basis.
- **Records (Art. 30(1)(e), (2)(c)).** Both records list "where applicable,
  transfers of personal data to a third country …, including the
  identification of that third country".
- **Notice to data subjects (Art. 13(1)(f)).** This is the controller's
  duty, so it falls to the organizations. They must state "the existence or
  absence of an adequacy decision" or the Art. 46 safeguard. They need the
  wording from us.
- **What terms usually say.** This is drawn from the primary texts above,
  not from a survey of contracts. A transfer clause in a processor DPA
  usually:
  1. names the destinations or says "outside the EEA";
  2. names the bases in order: adequacy (DPF) first, SCCs (with module)
     second;
  3. says that if the first basis lapses or is invalidated, the next applies
     automatically, as in Cloudflare DPA §6.4 and recital 55;
  4. obliges the processor to notify the controller of that event;
  5. provides cooperation on a transfer assessment (SCC Clause 14(d), DPA
     §6.5);
  6. gives the controller a right to suspend or terminate the affected
     processing if no basis remains (SCC Clause 16).
  - A clause about the pending appeal itself is not required by any source
    read. What follows the case is the fallback ladder plus the notification
    duty.
- **Current repo wording.** The facts sheet's Transfers section already has
  items 1–3. The [organization notice](../handover/organization-notice.md)
  does not mention transfers.

### Options for D1

| Option | What it is | What it would change |
| --- | --- | --- |
| **A. Keep the working position** | EU storage. Processing anywhere under Cloudflare DPA v6.4: DPF first, SCCs Module Three as the automatic fallback (§6.4). Banquinha's DPA authorises the transfer and names that ladder. | Wording only: the DPA transfer clause and the Art. 30 records; give organizations a sentence for their Art. 13 notices; add transfers to the organization notice. No code. |
| **B. A plus an explicit fallback-and-watch clause** | As A. Banquinha's DPA adds: if the DPF decision is suspended, annulled or Cloudflare's certification lapses, transfers continue under the SCCs (Module Three back-to-back with Cloudflare's), we notify organizations within N days, and an organization may suspend or terminate if no valid basis remains. We commit to watching C-703/25 P, the Commission's response to the EDPB's *Slaughter* letter, and the 2027 review. | Same as A, plus one operational duty (a watch, like the sub-processor RSS watch) and a notice period to set. Prepare a short Clause 14 assessment now (US law plus EO 14086, citing the Commission's position) so the fallback is not paperwork done in a hurry. |
| **C. SCCs as the primary basis** | Rely on the SCCs (Module Three) for everything from day one. Treat the DPF as background that eases the Clause 14 assessment, not as the basis. | A Clause 14 assessment is mandatory before launch rather than on a fallback. The terms do not change if the DPF falls. More paperwork now. The assessment still rests on EO 14086, so a court ruling against it hurts C as much as A. |
| **D. Narrow processing to the EU** | Buy the Data Localization Suite: an "Enterprise-only paid add-on" with Regional Services and the Customer Metadata Boundary. | Does not remove the transfer. Cloudflare, Inc. stays the importer, with US support and onward sub-processors. Regional Services is "not applicable" to Email Routing in the compatibility table, so SMTP reception stays global. It would bound the Worker's processing (Workers on a zone ✅) and EU logs (below). An Enterprise contract is a large cost and timing change. |
| **E. Different mail edge or EU-only provider** | Replace Email Routing or Cloudflare with an EU-established provider that is not under US control. | Would avoid the Chapter V transfer for the mail path. It is a re-architecture against ADR 0001/0002 and not launchable on the current timeline. |

## D2. Workers Logs stored globally

### What the sources say

- **Where.** Stored logs, including invocation logs, "follow your account's
  Customer Metadata Boundary setting when one is configured. If no boundary
  is configured, logs may be stored in Cloudflare's core data centers
  globally" ([Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/),
  modified 2026-12-08).
- **How long.** "Maximum log retention period: 7 Days". The page documents
  no manual delete.
- **What.** "Each Workers invocation returns a single invocation log". It
  holds the request, response and metadata, but "do[es] not include request
  bodies, response headers, or response bodies".
  - Redaction is heuristic: auth-like headers and query parameters, ID-like
    URL parts.
  - "Logs can retain client IP addresses in headers such as
    `cf-connecting-ip`".
  - Brief E1 records what ours keep: client IP and envelope addresses. The
    query string will not be logged at go-live (ADR 0011, #86).
- **Controls without Enterprise.**
  - Invocation logs can be turned off (`invocation_logs = false`).
  - `head_sampling_rate` from 0 to 1 reduces how much is logged.
  - Our Monitors query Workers Logs (`alchemy.run.ts:211`). Brief E1 says
    turning invocation logs off "would blind two of our alerts".
- **Customer Metadata Boundary.**
  - It is part of the Enterprise-only DLS.
  - Logs are "stored exclusively in the European Union (`eu`) or the United
    States (`us`)". "Customer Metadata Boundary supports these two regions
    only"
    ([CMB](https://developers.cloudflare.com/data-localization/metadata-boundary/)).
  - **But** the compatibility table marks Workers (on a zone) 🚧 with
    footnote [27]: "Logs / Analytics not available outside US region when
    using Customer Metadata Boundary. Use Logpush instead." The same caveat
    appears on Durable Objects (footnote [4]).
  - So an EU boundary might keep Workers Logs out of view rather than in the
    EU. The two pages read differently. **Ask Cloudflare before buying.**
  - Email Routing is ✅ for CMB, which matters for brief E2 (Email Routing
    analytics).
- **Alternatives on the Workers Paid plan.**
  - **Workers Trace Events Logpush** "is available on the Workers Paid plan".
    It pushes `console.log()` output, exceptions and request metadata, with
    an `r2://` destination shown. An EU-jurisdiction R2 bucket would hold
    the copy.
  - **Tail Workers** "are available to all customers on the Workers Paid and
    Enterprise tiers". They receive the URL, method, headers, logs and
    exceptions after each invocation, and can forward them anywhere,
    including storage we control.
  - The docs do not say where Logpush or a Tail Worker processes the events
    before delivery, so both are still processing outside the EEA.
- **Legal character.**
  - Workers Logs move the same data to the same importer, Cloudflare, Inc.,
    as D1. The basis is the same DPA ladder: DPF, then SCCs. For log data
    Quick-Release is the controller (facts sheet, Roles), so it is Module
    Two.
  - The difference from D1 is that this store rests outside the EU for up
    to 7 days and cannot be deleted on request. Under a SCC-only basis, a
    Clause 14 assessment must weigh "the storage location of the data
    transferred" (14(b)(i)).
  - Art. 13/14 and Art. 30 must list it. The brief's E1 position already
    says to disclose it.

### Options for D2

| Option | What it is | What it would change |
| --- | --- | --- |
| **A. Accept and disclose (working position)** | Workers Logs stay global, 7 days, covered by the same DPF/SCC basis. Query string off (decided). Disclose in the DPA, the Art. 30 records and the organization notice. | Wording only. Client IP and envelope addresses rest outside the EU for up to 7 days. |
| **B. Minimise harder, keep Workers Logs** | Lower `head_sampling_rate` on the agent API, or turn invocation logs off on routes the alerts do not need, possibly by splitting the agent API into its own Worker (brief E1's fallback). | Code and config change. Less personal data at rest globally. Alerts that depend on invocation logs must be checked or rebuilt. |
| **C. Own the log store in the EU** | Turn Workers Logs off. Send events by Logpush (Workers Paid) or a Tail Worker to an EU-jurisdiction R2 bucket with our own retention and delete. | We get a deletable, EU-resting log store. Monitors and alerts that query Workers Logs (ADR 0011) need rebuilding on the new store. Processing before delivery is still global. A design change before go-live. |
| **D. Customer Metadata Boundary (EU)** | Enterprise DLS add-on. | Contract cost. Footnote [27] suggests Workers Logs may become unavailable outside the US region, possibly forcing C anyway. Needs a written answer from Cloudflare first. |

## Discrepancies noticed in the repo

- The facts sheet's periods table cites "Cloudflare DPA §4.3" for the 30-day
  sub-processor notice. In v6.4 the notice, the 10-day objection and the
  remedy are all in §4.4. §4.3 is the general authorisation.
- The facts sheet says the DPF fallback is "DPA §6". The operative text is
  §6.4, and the SCC selections are §6.2.

## Open for the grilling

The co-founders must decide (#114):

1. **The D1 basis to state in Banquinha's DPA.**
   - DPF first with an automatic SCC fallback (A/B), or SCCs as primary (C).
   - Whether to accept that "EU storage" does not mean "no transfer". The
     wording to organizations must not imply the data never leaves the EU.
2. **The fallback clause** (option B).
   - Whether to add it.
   - Its notice period to organizations if the DPF decision is suspended or
     annulled, or Cloudflare's certification lapses.
   - Whether organizations get a suspend-or-terminate right.
3. **The watch.**
   - Who tracks C-703/25 P, the Commission's answer to the EDPB's *Trump v.
     Slaughter* letter, the next DPF review (due about October 2027) and
     Cloudflare's DPF List status.
   - How a change reaches organizations.
4. **A transfer impact assessment.**
   - Whether to write the Clause 14 assessment now, before launch, or only
     if the DPF falls.
   - Under option C it is required now.
5. **Disclosure.** Add transfers (USA and Cloudflare's sub-processor
   countries, and the basis) to the organization notice and give
   organizations a sentence for their Art. 13 notices. The facts sheet has
   this; the notice does not.
6. **D2.**
   - Accept global Workers Logs for 7 days, disclosed (A); minimise further
     (B); or move to an EU log store we control (C).
   - Whether to ask Cloudflare about the Customer Metadata Boundary's effect
     on Workers Logs before ruling out D.
7. **Enterprise/DLS.** Confirm it is out of scope for launch. It does not
   cure the transfer and does not cover Email Routing's Regional Services.
8. **Counsel's post-launch questions.**
   - Whether the SCCs fit if Cloudflare, Inc.'s processing falls under Art.
     3(2) (2021/914 recital 7).
   - Whether the B wording is sufficient.
