# Research: the Commission's controller–processor clauses as our Art. 28 DPA

> **Not legal advice.** This note sets out what the Commission's clauses,
> the GDPR, the EDPB, the CNPD and Cloudflare's DPA say, next to what the
> [processing facts sheet](../data-protection/processing-facts-sheet.md)
> already gives. It makes no decision and drafts no DPA. The co-founders
> choose in the grilling ticket
> [#115](https://github.com/Quick-Release/bnq-agent-inbox/issues/115); the
> Art. 30 records are drafted in
> [#116](https://github.com/Quick-Release/bnq-agent-inbox/issues/116).
> Counsel reviews after launch.

- **Question:** issue [#111](https://github.com/Quick-Release/bnq-agent-inbox/issues/111).
  Can the Commission's standard contractual clauses between controllers and
  processors (Implementing Decision (EU) 2021/915, "the Clauses") serve as
  the whole Art. 28 DPA each organization signs, with no lawyer drafting it?
  Which clauses and options apply, what each annex must hold and what the
  facts sheet already gives, how Cloudflare's DPA fits under Clause 7.7,
  whether the Portuguese text is official, how it is signed and kept. Then
  what the Art. 30(1) and 30(2) records must hold, and the CNPD's template.
- **Date researched:** 2026-12-09
- **Method:** reading only. Repository inputs at `902956f` (`main`):
  [processing facts sheet](../data-protection/processing-facts-sheet.md),
  [counsel brief](../data-protection/counsel-brief.md),
  [ADR 0010](../adr/0010-data-protection-retention-and-erasure.md),
  [organization notice](../handover/organization-notice.md). EU texts were
  fetched from the EU Publications Office's CELEX endpoint, which serves the
  same Official Journal documents as EUR-Lex (links below go to EUR-Lex).
- **Sources (primary only):**
  - **Decision (EU) 2021/915** and its Annex (the Clauses), OJ L 199,
    7.6.2021, p. 18: [English](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32021D0915),
    [Portuguese](https://eur-lex.europa.eu/legal-content/PT/TXT/?uri=CELEX:32021D0915).
    Cited as "Decision" (recitals, articles) and "Clause n" / "Annex n".
  - **Commission Q&A** on the two sets of SCCs:
    [New Standard Contractual Clauses – Questions and Answers overview](https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/new-standard-contractual-clauses-questions-and-answers-overview_en).
    Cited as "Q&A n" (question number).
  - **EDPB-EDPS Joint Opinion 1/2021** on the draft Clauses, adopted
    14 January 2021: [PDF](https://www.edpb.europa.eu/system/files/documents/files/file1/edpb-edpsjointopinion01_2021_sccs_c_p_en.pdf).
    Cited as "JO ¶n". It comments on the *draft*; the numbering differs from
    the adopted text.
  - **GDPR**, Regulation (EU) 2016/679:
    [EUR-Lex](https://eur-lex.europa.eu/eli/reg/2016/679/oj), Arts. 28 and 30.
  - **EDPB Guidelines 07/2020** on controller and processor, v2.0:
    [PDF](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf),
    Part II §1 (contracts) and §1.6 (sub-processors). Cited as "07/2020 ¶n".
  - **CNPD**, [Registo de atividades de tratamento](https://www.cnpd.pt/organizacoes/outras-obrigacoes/registo-de-atividades-de-tratamento/)
    and its two templates (v1.0, 2019-01-15):
    [controllers](https://www.cnpd.pt/media/v0jbmwqn/templatedocrgpd_resp_v1.xlsx),
    [processors](https://www.cnpd.pt/media/cltpq4bn/templatedocrgpd_sub_v1.xlsx);
    the [WP29 position paper on Art. 30(5)](https://www.cnpd.pt/media/d3dduxti/20180419_art29wp_positionpaperart30_publishpdf.pdf)
    the CNPD links.
  - **Cloudflare** [Customer DPA](https://www.cloudflare.com/cloudflare-customer-dpa/),
    version 6.4, effective 3 April 2026. Cited as "CF DPA §n".
  - **Decision (EU) 2021/914** (transfer SCCs), only to check Clause 9(e) and
    the third-party-beneficiary clause:
    [EUR-Lex](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32021D0914).
  - **Languages:** [Regulation No 1/1958](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:01958R0001-20130701)
    Arts. 1, 4, 5; CJEU, [Case 283/81 CILFIT](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:61981CJ0283), ¶18.
  - **Signatures:** [eIDAS, Regulation (EU) No 910/2014](https://eur-lex.europa.eu/eli/reg/2014/910/oj)
    Art. 25; [Decreto-Lei n.º 12/2021](https://diariodarepublica.pt/dr/detalhe/decreto-lei/12-2021-156851473)
    art. 3.º. **The DRE page could not be fetched** (it needs JavaScript);
    the art. 3.º wording below comes from search excerpts of the text and is
    marked as unverified.

## Summary

1. **Yes, the Clauses can be the whole Art. 28 contract.** Decision Art. 1:
   they "fulfil the requirements for contracts between controllers and
   processors in Article 28(3) and (4)". GDPR Art. 28(6) allows a contract
   based "in whole or in part" on them. The Commission's Q&A 14 says they
   are binding on all EEA supervisory authorities and give "the legal
   certainty of an EU act". Using them is optional, not preferred
   (07/2020 ¶106).
2. **The text is fixed; the parties only choose and fill in.** Clause 2(a):
   no modification "except for adding information to the Annexes or updating
   information in them". Q&A 7 lists what is allowed: choosing options,
   completing square brackets (for example time periods), filling the
   annexes, adding safeguards. Change the text and you "cannot rely on the
   legal certainty offered by an EU act". Unused options are deleted (Q&A 9).
3. **Our choices inside the text:** Option 1 (GDPR) throughout Clauses 1(a),
   8(c)(4), 9.1(b)–(c) and 9.2 (Q&A 9 example); Clause 7.7 Option 1
   (specific) or Option 2 (general) with a notice period we fill in; the
   docking clause (Clause 5) in or out. Nothing else is optional.
4. **Supplementing is allowed if it does not contradict, directly or
   indirectly** (Clause 2(b), Decision recital 6, Q&A 8, 07/2020 ¶107). A
   48-hour breach ceiling ("without undue delay and in any event within
   48 hours") fits: the Q&A and 07/2020 ¶136 give that pattern, and the
   draft Clauses even had 48 hours before JO ¶42 asked to leave it to the
   parties. A work-queue clause fits if it states facts and allocates the
   controller's own duties; it must not weaken Clause 7.1, 7.3 or 10(d).
   The Clauses have **no governing-law, jurisdiction or liability clause**;
   those go in the wrapper (07/2020 ¶107).
5. **The Portuguese version is equally authentic.** Implementing decisions
   are published in all official languages (Reg. 1/1958 Arts. 1, 4, 5;
   both versions appear in OJ L 199 at p. 18), and "the different language
   versions are all equally authentic" (CILFIT ¶18). Note the false friend:
   in the Portuguese GDPR and Clauses, **"subcontratante" is the processor**
   and "subcontratante ulterior" the sub-processor.
6. **Signing:** Annex I is the signature block; the Clauses leave the form of
   signature to national contract law (Q&A 6). GDPR Art. 28(9) accepts
   electronic form. Under eIDAS Art. 25 an electronic signature cannot be
   denied effect for being electronic; only a qualified one equals a
   handwritten signature.
7. **Two gaps against Cloudflare's DPA** under Clause 7.7: Cloudflare only
   *publishes* new sub-processors (CF DPA §4.4), while Option 2 requires us
   to inform each organization "specifically ... in writing"; and Clause
   7.7(e) requires a third-party-beneficiary clause with Cloudflare for the
   case where we disappear, which Cloudflare's standard DPA does not contain
   (CF DPA §9.3). Cloudflare's breach notice has no hour count (§3.1(e)),
   so a 48-hour promise to organizations is not backed by our sub-processor.
8. **Art. 30:** Quick-Release keeps two separate records (CNPD: "deve manter
   dois registos diferenciados"), in writing including electronic form, shown
   to the CNPD on request (Art. 30(3)–(4)). The Art. 30(5) small-company
   exemption does not apply: our processing is not occasional (WP29 paper;
   CNPD says the exemption is "absolutamente excecional"). The CNPD offers
   two Excel templates; they are optional.

## 1. Can the Clauses be used as-is as the full Art. 28 contract?

**What the sources say.**

- Decision Art. 1: the Clauses "fulfil the requirements for contracts between
  controllers and processors in Article 28(3) and (4) of Regulation (EU)
  2016/679". Art. 2: they "may be used in contracts between a controller and
  a processor".
- GDPR Art. 28(6): the contract "may be based, in whole or in part, on
  standard contractual clauses referred to in paragraphs 7 and 8".
- Recital 5: the parties may negotiate an individual contract "or ... use,
  in whole or in part," the Clauses.
- Q&A 14: Commission SCCs "can be relied upon throughout the whole EEA and are
  binding on all EEA data protection authorities"; their validity "can be
  contested only before the Court of Justice".
- 07/2020 ¶106: no obligation to use SCCs, nor are they "necessarily
  preferred". ¶107: if used, "the data protection clauses of their agreement
  must be the same as those of the SCCs".
- 07/2020 ¶112: a contract should "not merely restate the provisions of the
  GDPR" but give "specific, concrete information". In the Clauses, that
  concreteness lives in the annexes: Annex III's note says measures "need to
  be described concretely and not in a generic manner".
- Clause 1(f) and recital 10: the Clauses do **not** cover international
  transfers (Chapter V). That is not a problem for our contract with the
  organizations (both EU parties); it matters only for Cloudflare, whose DPA
  carries its own transfer tools (CF DPA §6; see §4 below).

**Applied here.** The Clauses with completed annexes satisfy Art. 28(3)–(4)
on their own. What they do not supply is the commercial frame: governing law
and courts, liability, the service itself. Those are either absent (then
general contract law applies) or set in a short wrapper or in Banquinha's
terms of service (07/2020 ¶107: "applicable law and jurisdiction" may be
added). Which entity signs as processor is not settled
([counsel brief A2](../data-protection/counsel-brief.md#a-roles-and-parties)).

## 2. Which clauses and options apply

| Clause | Choice in the text | What it means for us | Source |
| --- | --- | --- | --- |
| 1(a), 8(c)(4), 9.1(b)–(c), 9.2 last paragraph | OPTION 1 (GDPR) / OPTION 2 (EUDPR) | Keep Option 1 (GDPR) everywhere; delete Option 2 | Q&A 9, third example |
| 5 Docking clause | Optional | See below | Clause 5; Q&A 11–13 |
| 7.7(a) Sub-processors | OPTION 1 prior specific authorisation, with "[SPECIFY TIME PERIOD]" before engagement; or OPTION 2 general written authorisation, with "[SPECIFY TIME PERIOD]" notice of changes | See below | Clause 7.7(a); Q&A 16–17; 07/2020 ¶152–158 |
| Everything else | Fixed | Applies as written | Clause 2(a) |

**Docking clause (Clause 5).** Lets a new controller or processor accede "with
the agreement of all the Parties" by completing the annexes and signing
Annex I (Clause 5(a)). The Q&A's own example is a processor serving several
controllers who later join one contract (Q&A 11). Formalities: consent of
all existing parties, formalised under national law; one party may be
appointed to consent for the others; amending the main agreement alone is
not enough (Q&A 12); annexes must be updated when parties join (Q&A 13). JO
¶32–35, ¶56–59 warn that multi-party contracts blur roles unless annexes say
"with absolute clarity" which processing is done for whom. Two possible uses
here: (a) one contract all organizations join, which would show each
organization the others in Annex I and needs all parties' consent per
accession; (b) one contract per organization, with the docking clause kept
so that a second entity (Banquinha or Quick-Release, per counsel brief A2)
or a future sub-processor can join without re-signing.

**Clause 7.7, Option 1 vs Option 2.**

- **Option 1 (specific):** no sub-processor without "prior specific written
  authorisation"; we request it "at least [period] prior"; the list sits in
  Annex IV. Silence within the period counts as **refusal** (07/2020 ¶155).
- **Option 2 (general):** general authorisation "from an agreed list"; we must
  "specifically inform in writing" of any addition or replacement "at least
  [period] in advance", giving "sufficient time to be able to object". Silence
  counts as **consent** (07/2020 ¶157). If the organization objects, "the
  processor may not engage the new sub-processor(s)" (Q&A 17).
- **Both:** the organization must get the **names** of sub-processors, not
  categories (Q&A 16); 07/2020 ¶152 adds their locations, what they do and
  proof of safeguards. A link to a list "which might be updated from time to
  time" is not enough; we must "actively inform the controller of any change"
  (07/2020 footnote 54). Publishing changes on our website is not compliant
  (07/2020 ¶110). The contract should give the period, how we communicate
  (for example a template) and "the practical steps following the
  controller's objection" (07/2020 ¶158).
- **Annex IV** is formally required only for Option 1 (its explanatory note),
  but Option 2 needs "an agreed list" and 07/2020 ¶154 says a list of
  approved sub-processors "should be included in the contract or an annex".
  Filling Annex IV in either case satisfies both.
- **The period:** ADR 0010 and the facts sheet set 2 days to pass on
  Cloudflare's notice and 7 days for organizations to object, inside
  Cloudflare's 10 days (CF DPA §4.4). Under Option 2 the bracket is the
  advance notice "prior to the engagement": Cloudflare adds names at least
  30 days before use, so a notice we send within 2 days of Cloudflare's
  listing still arrives about 28 days before engagement. The 7-day objection
  window is our own addition (it fits "sufficient time to ... object" only if
  the co-founders judge 7 days sufficient; 07/2020 ¶158 asks for a period
  "reasonable in light of the type of processing").
- **Fixed parts of 7.7 whatever the option:** (b) the sub-processor contract
  imposes "in substance, the same data protection obligations"; (c) a copy on
  request (may be redacted); (d) we stay "fully responsible"; (e) the
  third-party-beneficiary clause (see §4).

**Clause 8 (assistance) and Clause 9 (breach).** Both are fixed text; the
parties' only input is **Annex III**:

- Clause 8(a): we notify the organization of any data-subject request and do
  not answer it ourselves unless authorised. 8(b): we assist with rights
  requests. 8(c): we assist with DPIAs, prior consultation, accuracy, and
  Art. 32 (Option 1). 8(d): "The Parties shall set out in Annex III" the
  measures and "the scope and the extent of the assistance required".
- Clause 9.1: we assist the organization's Art. 33 notice and Art. 34
  communication. Clause 9.2: for a breach on our side we notify "without
  undue delay", with at least the nature (categories and approximate
  numbers), a contact point, likely consequences and measures; information
  may come in phases. The last paragraph: "The Parties shall set out in
  Annex III all other elements" we provide.
- Q&A 18: the Clauses set no hour count; "it is therefore for the parties to
  determine this period".

**Other fixed clauses the facts sheet touches.**

- Clause 7.1: documented instructions. Q&A 15: instructions may be given "in
  writing or orally, through online tools and technical signals", if
  documented. Banquinha's provisioning calls (purpose, retention period,
  grants, erasure) are such instructions, and the control audit documents
  them (for its 365-day period).
- Clause 7.3: processing "only ... for the duration specified in Annex II".
- Clause 7.5: if sensitive data is processed, "specific restrictions and/or
  additional safeguards" apply. Mail can contain anything, so Annex II's
  sensitive-data line cannot be left empty.
- Clause 7.6(c)–(d): audits by the organization or an auditor it mandates,
  including inspections. Cloudflare's DPA gives us reports first and an
  onsite audit only where the EU SCCs apply, for a fee (CF DPA §5.2–5.3).
- Clause 10(d): at termination, at the organization's choice, "delete all
  personal data ... and certify" or "return all the personal data ... and
  delete existing copies", unless EU or Member State law requires storage.

## 3. What each annex must hold, mapped to the facts sheet

Annexes I to IV "are an integral part of the Clauses" (Clause 1(d)). The
Q&A requires the annexes to be filled in and Annex I signed (Q&A 6, 10).
JO ¶57 asks for "absolute clarity" on roles; Annex III must be "concrete".
"FS" below is the [processing facts sheet](../data-protection/processing-facts-sheet.md).

| Annex | Field the Clauses require | Where the facts sheet gives it | Status |
| --- | --- | --- | --- |
| I | Controller: name, address, contact person (name, position, contacts), DPO if any, signature and accession date | Not in FS (per organization) | **Missing**: filled per organization at signing; kept outside the public repo |
| I | Processor: name, address, contact person, DPO if any, signature and date | FS [Roles](../data-protection/processing-facts-sheet.md#roles) names Quick-Release, with the Banquinha alternative | **Missing**: which entity signs (counsel brief A2), its address and contact; whether a DPO exists |
| II | Categories of data subjects | FS [Data subjects](../data-protection/processing-facts-sheet.md#data-subjects) | Given |
| II | Categories of personal data | FS [Data](../data-protection/processing-facts-sheet.md#data) (table by store) | Given; needs rewording from stores into categories |
| II | Sensitive data and the restrictions or safeguards applied | Not in FS | **Missing**: mail may hold Art. 9 or Art. 10 data at the sender's choice; safeguards to name (access by grants only, `message_access` record, Banquinha never sees content, EU storage, retention) |
| II | Nature of the processing | FS [Data](../data-protection/processing-facts-sheet.md#data) and ADR 0007 / 0009 (receive, store, quarantine, index, expose to granted agents) | Given in substance; no one-paragraph statement yet |
| II | Purpose(s) on behalf of the controller | FS [Roles](../data-protection/processing-facts-sheet.md#roles) (inbox `purpose` field) | Partly: the per-inbox purpose is the organization's; a service-level purpose sentence is missing |
| II | Duration of the processing | FS [Periods set by our config](../data-protection/processing-facts-sheet.md#periods-set-by-our-config), [Deletion at the end](../data-protection/processing-facts-sheet.md#deletion-at-the-end) | Given for data; contract term (how long the service runs) **missing** |
| II | For (sub-)processors: subject matter, nature, duration | FS [Sub-processors](../data-protection/processing-facts-sheet.md#sub-processors), [Transfers](../data-protection/processing-facts-sheet.md#transfers) | Partly: Cloudflare's role is stated; its per-service nature and duration are not |
| III | Security measures, concrete, incl. certifications (17 example headings) | FS [Data](../data-protection/processing-facts-sheet.md#data) (EU jurisdiction, encryption at rest by Cloudflare, no app key), ADR 0006 (hashed credentials, grants), ADR 0011 (log minimisation, alerts), FS [Erasure](../data-protection/processing-facts-sheet.md#erasure-and-the-recovery-lag) | Partly: facts exist across ADRs but are not arranged under the headings; testing, IT governance, personnel confidentiality and physical security (Cloudflare's Annex 2) are **missing** |
| III | Measures for limited retention, erasure, portability | FS [Periods](../data-protection/processing-facts-sheet.md#periods-set-by-our-config), [Erasure](../data-protection/processing-facts-sheet.md#erasure-and-the-recovery-lag) | Given (portability: operator runbook only; no self-service export) |
| III | Measures for events logging | FS [The platform's own copies](../data-protection/processing-facts-sheet.md#the-platforms-own-copies); ADR 0011 | Given |
| III | Assistance measures, scope and extent (Clause 8(d)) | FS [Erasure](../data-protection/processing-facts-sheet.md#erasure-and-the-recovery-lag) (`findMessages`, `eraseMessages`, access-copy runbook, Art. 19 readers) | Given for rights requests; DPIA / prior-consultation assistance **missing** |
| III | Other breach elements (Clause 9.2 last paragraph) | FS [Breach notice](../data-protection/processing-facts-sheet.md#breach-notice) (48 hours) | Partly: period given; contact point, channel and content template **missing** |
| III | Sub-processor's assistance measures | Not in FS (CF DPA §3.1(g)–(j)) | **Missing** |
| IV | Per sub-processor: name, address, contact person, description with delimitation of responsibilities | FS [Roles](../data-protection/processing-facts-sheet.md#roles), [Sub-processors](../data-protection/processing-facts-sheet.md#sub-processors) | Partly: Cloudflare, Inc. named; its address, contact and the delimitation are **missing**; Cloudflare's own sub-processors are a link, not names (Q&A 16 asks for names) |

## 4. Cloudflare's DPA as the Clause 7.7 flow-down

| Clause 7.7 requirement | Cloudflare DPA v6.4 | Fit |
| --- | --- | --- |
| (b) same obligations in substance (07/2020 ¶160: "functional rather than ... formal") | §3.1 (instructions, security, confidentiality, breach, rights, deletion or return, DPIA help, unlawful-instruction notice); §2.3 accepts the customer acting as processor | Matches in substance (counsel to confirm) |
| (a) Option 2: inform the controller "specifically ... in writing" | §4.4: names added to a web list at least 30 days before use; 10 days to object; remedy is terminating the affected service | We must turn Cloudflare's listing into a written notice to each organization (the FS watch duty); the list alone fails 07/2020 fn. 54 |
| Objection blocks engagement (Q&A 17) | §4.4: if Cloudflare keeps the sub-processor, our remedy is termination of that service | An organization's objection cannot stop Cloudflare; our only lever is to stop the affected service. Annex/wrapper must say what follows an objection (07/2020 ¶158) |
| (c) copy of the sub-processor contract on request | Public web page | Fits |
| (d) we stay fully liable | §9.2: Cloudflare's liability capped by the Main Agreement | Our liability to organizations is not capped by the Clauses; Cloudflare's to us is |
| (e) third-party-beneficiary clause: if we disappear or become insolvent, the organization may terminate the Cloudflare contract and instruct erasure or return | §9.3: no third-party rights "except where ... expressly provided in the EU SCCs". The transfer SCCs give third-party rights to data subjects (2021/914 Clause 3), not to an upstream controller | **Gap.** Not in Cloudflare's standard DPA as read; would need Cloudflare's agreement |
| 9.2 breach notice "without undue delay" (we promise 48 h) | §3.1(e): "without undue delay", no hour count | Our 48 h is not mirrored downstream |
| 7.6 audits incl. inspections | §5.2–5.3: reports; onsite once a year only if EU SCCs apply; fees; Cloudflare may object to an auditor | Narrower than Clause 7.6(d); 7.6(c) lets the controller "take into account relevant certifications" |
| 7.8 transfers under Chapter V | §6: EU SCCs (Module 3 when the customer is a processor), with DPF first (§6.4) | Covered by Cloudflare's tools; Clause 7.8(b) expressly allows transfer SCCs between us and Cloudflare |

## 5. Supplementing the Clauses without contradicting them

**Rule.** Clause 2(b): other clauses may be added "provided that they do not
directly or indirectly contradict the Clauses or detract from the
fundamental rights or freedoms of data subjects". Clause 4: the Clauses
prevail over any related agreement. JO ¶33 suggests a test: a contradicting
clause is one that would "undermine or negatively impact the obligations in
the SCCs or prevent compliance"; its example is letting a processor use the
data for its own purposes. Q&A 8's counter-example: a broader contract may
not let the processor sub-contract without the Clause 7.7 authorisation.

**48-hour breach notice.** Clause 9.2 says "without undue delay". Q&A 8
(for the transfer SCCs) gives the pattern "without undue delay, and in any
event no later than 72 hours"; Q&A 18 leaves the period to the parties;
07/2020 ¶136 suggests "a specific timeframe (e.g. number of hours)" plus
contact point, channel and minimum content. The draft Clauses had 48 hours
fixed; JO ¶42 asked to leave it to the parties because it "may be short in
some situations". A supplement worded as a ceiling ("without undue delay and
in any event within 48 hours") adds protection and does not contradict. Its
natural home is Annex III ("all other elements", Clause 9.2) or the wrapper.

**Work-queue retention clause.** The facts are already the controller's
instructions: the organization sets the retention period (7 days to 2 years)
and mail is deleted when it ends, whatever its state (FS, ADR 0010). Saying
so in Annex II ("Duration") and adding that the inbox is not the
organization's archive restates the controller's choice and its own
legal-retention duties (Clause 1(e): the Clauses are "without prejudice to
obligations to which the controller is subject"). It would contradict if it
were read to let us keep data beyond Annex II (Clause 7.3) or to excuse a
failure to delete on time. Counsel brief B1 asks the same question.

**Points where a supplement could contradict** (for the grilling, not
settled):

- **What stays after termination.** Clause 10(d) requires deletion of "all
  personal data processed on behalf of the controller", unless EU or Member
  State law requires storage. The facts sheet says these stay after an
  inbox is deleted: the address local part forever (tombstone), control-audit
  rows (365 days), the inbox row, the ledger (60 days), and platform copies
  (recovery copies 30 days, Workers Logs 7 days, Email Routing analytics
  31 days). Either Annex II/III frames each as a disclosed limit (and the
  tombstone as our own controller data under FS Roles), or 10(d) is not met
  as written. No organization-level purge exists yet (FS, ADR 0010).
- **Liability caps, cost recovery for assistance, audit limits.** The
  Clauses have no liability clause, so a cap in the wrapper does not hit a
  specific clause; but Q&A 8 warns (for the transfer SCCs) that a general
  exculpation would contradict and "prejudice the rights ... of
  individuals". Cloudflare charges for assistance and audits (CF DPA
  §3.1(h), (j), §5.3(c)); passing those terms on must not stop the
  organization from getting the Clause 7.6 / 8 assistance.
- **The objection flow.** Q&A 8's 7.7 example rules out any clause letting us
  sub-contract without the consult-and-object step.

## 6. Language versions

- Regulation No 1/1958 Art. 1 lists Portuguese among the official languages;
  Art. 4: "Regulations and other documents of general application shall be
  drafted in the official languages"; Art. 5: the Official Journal is
  published in them. Decision 2021/915 appears in Portuguese in OJ L 199 of
  7.6.2021, p. 18, as "Decisão de Execução (UE) 2021/915 da Comissão".
- CILFIT ¶18: "the different language versions are all equally authentic.
  An interpretation ... involves a comparison of the different language
  versions."
- Terms in the Portuguese text: responsável pelo tratamento (controller),
  **subcontratante** (processor), **subcontratante ulterior** (sub-processor),
  cláusulas contratuais-tipo (SCCs), "OPÇÃO 2: AUTORIZAÇÃO ESCRITA GERAL",
  "[ESPECIFICAR PERÍODO]". Annex IV's note in Portuguese also limits it to
  "autorização específica ... [cláusula 7.7, alínea a), opção 1]".
- Neither the Clauses nor the Q&A say which language a signed copy must use.
  Signing both versions raises the question of which prevails if the filled
  annexes differ; that is a drafting choice for the wrapper.

## 7. Signing and keeping

- **Form.** GDPR Art. 28(9): "in writing, including in electronic form"
  (also Decision recital 4). 07/2020 ¶101 recommends "that the necessary
  signatures are included ... in line with applicable law" so the contract
  can be shown to be in force.
- **Signature.** Q&A 6: the parties "fill in the annexes ... and sign
  Annex I"; the Clauses "do not contain any requirements on how the signature
  should be formalised (e.g., whether it can be done electronically). This is
  left to national (civil/contract) law." Q&A 10: "signed by and binding on
  all parties", with the chosen options made clear.
- **eIDAS Art. 25:** (1) an electronic signature "shall not be denied legal
  effect and admissibility as evidence ... solely on the grounds that it is
  in an electronic form or that it does not meet the requirements for
  qualified electronic signatures"; (2) a qualified electronic signature
  "shall have the equivalent legal effect of a handwritten signature".
- **Portugal, Decreto-Lei n.º 12/2021, art. 3.º (unverified wording, see
  Method):** an electronic document meets the written-form requirement when
  its content can be shown as a written statement (n.º 1); a qualified
  electronic signature equals a handwritten one (n.º 2) and gives the
  document the evidential force of a signed private document under art. 376.º
  of the Civil Code (n.º 5). Documents with other electronic signatures are
  weighed under general rules. So a non-qualified e-signature does not make
  the contract invalid; the difference is how easily it is proven.
- **Keeping.** No rule in the Clauses or the GDPR sets how long the signed
  DPA is kept. Clause 7.6(a) and (e): the parties "shall be able to
  demonstrate compliance" and give the information to the supervisory
  authority on request; Clause 10(d): the Clauses keep applying until data is
  deleted or returned. Counsel brief B2 already asks about Lei 58/2019
  art. 21.º n.º 3 (proof of compliance kept until limitation periods run
  out). The signed copies hold the organization's names and contacts, so
  they cannot live in this public repository.

## 8. Art. 30 records

**What GDPR Art. 30 requires.**

| Art. 30(1): Quick-Release as controller (own service data) | Art. 30(2): Quick-Release as processor (for each organization) |
| --- | --- |
| (a) name and contact of the controller (and joint controller, representative, DPO) | (a) name and contact of the processor(s) **and of each controller** on whose behalf it acts, representatives, DPO |
| (b) purposes | (b) categories of processing carried out on behalf of each controller |
| (c) categories of data subjects and of personal data | — |
| (d) categories of recipients, including in third countries | — |
| (e) transfers to third countries, with the country, and Art. 49(1) second-subparagraph safeguards | (c) the same |
| (f) where possible, time limits for erasure of each category | — |
| (g) where possible, a general description of Art. 32(1) measures | (d) the same |

Common rules: in writing, including electronic form (Art. 30(3)); made
available to the supervisory authority on request (Art. 30(4)). The
Art. 30(5) exemption for fewer than 250 staff does not apply when processing
"is not occasional" (or risky, or includes Art. 9/10 data); the conditions
are alternatives, and only the qualifying processing must be recorded (WP29
position paper). The CNPD calls the exemption "absolutamente excecional" and
says an organization that is both controller and processor "deve manter dois
registos diferenciados".

**The CNPD templates** (Excel, v1.0, 2019-01-15; optional, offered "de modo a
facilitar", especially for SMEs; blue headings mandatory, green optional,
grey examples):

- **Controller** (`templatedocrgpd_resp_v1.xlsx`): sheets *histórico de
  alterações* (date, version, who, sheets changed); *1-responsável* (name,
  NIPC, address, e-mail, phone; DPO if any); *2-se representante*;
  *3-se corresponsável* (joint controllers, link to the agreement); *4-
  tratamentos* (id, purpose, data categories each with a retention period:
  identification, contact, billing, family, professional, financial,
  traffic and location, browsing, other, profiles, Art. 9, Art. 10;
  data-subject categories; lawful basis); *5-destinatários e transf intern*
  (recipient name, NIF, country, data categories, recipient category,
  Art. 49 safeguards link, processing ids); *6-medidas de segurança*
  (measure id, type, concrete measures, retention if any, processing ids).
- **Processor** (`templatedocrgpd_sub_v1.xlsx`): same frame, with
  *1-subcontratante*; *3-em nome de quem atua* (each controller: type, name,
  address, e-mail, phone, **link to the contract**, the controller's DPO,
  activity types); *4-tratamentos* (controller id, purpose, data and subject
  categories, Art. 9 / Art. 10, no retention column); *5-destinatários e
  transf intern*; *6-medidas de segurança*.

**Mapping to what exists.** The FS Roles table splits the two records:
organizations' mail, decisions and access records go in the processor record;
operational logs, the failed-authentication IP block list and abuse handling
go in the controller record (whose lawful basis is open, counsel brief A3).
The FS periods, Cloudflare as recipient (US, DPF then SCCs: FS
[Transfers](../data-protection/processing-facts-sheet.md#transfers)), and
the security measures fill most columns. The processor record's sheet 3
names each organization and links its signed DPA, so the filled record, like
the signed DPAs, cannot be kept in this public repository.

## Open for the grilling

The co-founders decide in #115 (and #116 for the records):

1. **Use the Clauses unchanged as the DPA**, or a custom contract? If the
   Clauses: GDPR Option 1 throughout, with every other option deleted.
2. **Which entity signs as processor** in Annex I (Quick-Release or
   Banquinha; counsel brief A2), and its contact person and DPO line.
3. **Docking clause in or out**, and if in, for what: one contract per
   organization with docking kept for a second entity or sub-processor, or
   one contract organizations accede to (with all-party consent per
   accession, Q&A 12).
4. **Clause 7.7: Option 1 or Option 2**, the period in the bracket, the
   objection window (7 days today), how notices are sent (channel,
   template), and what happens when an organization objects, given that
   Cloudflare cannot be stopped and our only lever is to stop the service.
5. **Clause 7.7(e) gap:** ask Cloudflare for a third-party-beneficiary term,
   accept and record the gap, or something else.
6. **Annex IV:** list Cloudflare, Inc. only, or also name Cloudflare's own
   sub-processors for the services we use (Q&A 16 asks for names, not a
   link).
7. **Breach:** keep "within 48 hours" as a ceiling on top of "without undue
   delay" even though Cloudflare promises no hours; and the Annex III
   contact point, channel and minimum content.
8. **Work-queue clause:** wording, and whether it sits in Annex II
   ("Duration"), Annex III, or the wrapper.
9. **Termination under Clause 10(d):** how Annexes II and III disclose what
   survives inbox and organization deletion (tombstones, control audit,
   ledger, recovery copies, logs), whether the tombstone is framed as our own
   controller data, and the promise of an organization purge not yet built.
10. **Sensitive data (Clause 7.5, Annex II):** which restrictions and
    safeguards to state for Art. 9/10 data that senders may put in mail.
11. **The wrapper:** governing law and courts, liability, cost of assistance
    and audits, contract term; none are in the Clauses.
12. **Language:** sign Portuguese, English, or both; and if both, which
    prevails for the filled annexes.
13. **Signature:** qualified electronic signature, a simple e-signature
    service, or handwritten.
14. **Where signed DPAs and the two Art. 30 records are kept** (not in this
    public repo), who keeps them up to date, and for how long (counsel brief
    B2 on Lei 58/2019 art. 21.º n.º 3).
15. **Art. 30 format:** the CNPD Excel templates or a document of our own
    with the same fields; the controller record's lawful basis (counsel brief
    A3).
