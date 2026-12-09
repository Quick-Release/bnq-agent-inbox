# Research: roles, parties and lawful bases (counsel brief section A)

> **Not legal advice, and no decision.** This note sets the GDPR, EDPB
> guidance, CJEU case law and Cloudflare's terms beside the working
> positions in [ADR 0010](../adr/0010-data-protection-retention-and-erasure.md)
> and the [counsel brief](../data-protection/counsel-brief.md) §A (A1–A4).
> The co-founders decide in the grilling ticket
> [#112](https://github.com/Quick-Release/bnq-agent-inbox/issues/112); counsel
> reviews after launch (#87).

- **Question:** ticket [#105](https://github.com/Quick-Release/bnq-agent-inbox/issues/105)
  on the go-live map [#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84).
  A1 roles (organization controller, Quick-Release processor, Cloudflare
  sub-processor); A2 what follows if Banquinha is or is not a separate legal
  entity; A3 the lawful basis for the provider's own service data; A4 whether
  an agent sending mail to an LLM provider is the organization's processing,
  and how a DPA says so.
- **Date researched:** 2026-12-09.
- **Method:** reading only. Inputs in this repo: the counsel brief, the
  [processing facts sheet](../data-protection/processing-facts-sheet.md),
  ADR 0010, [data-protection.md](data-protection.md) §2, the
  [organization notice](../handover/organization-notice.md), `LICENSE`. For
  A2, the local GETQUICK repositories (`gq-platform` at `2d647d1`,
  `banquinha` at `8bc6480`, `banquinha-pt`), searched for legal-entity
  statements. Legal texts fetched as below; quotes are verbatim, paragraph
  numbers as found.
- **Sources:**
  - **GDPR**, Regulation (EU) 2016/679, official text from the Publications
    Office, `http://publications.europa.eu/resource/celex/32016R0679` (the
    same document as [EUR-Lex](https://eur-lex.europa.eu/eli/reg/2016/679/oj);
    EUR-Lex itself answers automated requests with an empty page).
  - **EDPB** [Guidelines 07/2020 on controller and processor, v2.0](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)
    (adopted 7 July 2021); [Guidelines 1/2024 on Art. 6(1)(f), v2.0](https://www.edpb.europa.eu/system/files/2026-11/edpb_guidelines_202401_legitimateinterest_v2_en.pdf)
    (final version after consultation, adopted 10 November 2026; paragraph
    numbers differ from the October 2024 consultation draft).
  - **CJEU**, from the Publications Office by CELEX number:
    [C-210/16 Wirtschaftsakademie](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62016CJ0210),
    [C-40/17 Fashion ID](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62017CJ0040),
    [C-25/17 Jehovan todistajat](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62017CJ0025),
    [C-683/21 Nacionalinis visuomenės sveikatos centras](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62021CJ0683),
    [C-582/14 Breyer](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62014CJ0582),
    [C-252/21 Meta v Bundeskartellamt](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62021CJ0252),
    [C-621/22 KNLTB](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62022CJ0621).
  - **NIS2**, [Directive (EU) 2022/2555](https://eur-lex.europa.eu/eli/dir/2022/2555/oj), Art. 2, 21, Recital 121.
  - **CNPD**, [Registo de atividades de tratamento](https://www.cnpd.pt/organizacoes/outras-obrigacoes/registo-de-atividades-de-tratamento/).
  - **Cloudflare**, [Customer DPA v6.4](https://www.cloudflare.com/cloudflare-customer-dpa/)
    (effective 3 April 2026); [Self-Serve Subscription Agreement](https://www.cloudflare.com/terms/)
    (last updated 12 September 2025).
- **Not fetched or not verified:** EDPB Opinion 28/2024 (AI models); the
  paragraph numbers of the three-step bullets in Guidelines 1/2024 v2.0 (the
  executive summary was checked); NIS2 Annexes I–II and Portugal's NIS2
  transposition; GDPR Art. 14 wording; C-252/21 ¶126 (paragraph number from
  our own parsing, check before citing).

## Summary

| Question | What the sources say, in one line | Options |
| --- | --- | --- |
| A1 Roles | The test is factual: who decides purposes and essential means (EDPB §40, §80–81). An organization choosing purpose, readers and retention, with a provider that has no purpose of its own, fits controller/processor; joint control needs the provider's own purpose (§62, §68; C-683/21 ¶31, ¶43). | Keep the allocation; joint control; provider as controller. Only the first matches the facts as built. |
| A2 Entity | A processor must be a separate legal entity; a department or brand cannot be a processor to its own company (EDPB §76–77). The repos name one company: the `LICENSE` holder "doing business as GETQUICK", also Banquinha's seller of record. No file says "Quick-Release" is a legal entity. | One entity (rename "Quick-Release" in the docs to the company); two entities (Banquinha's company processor, the other sub-processor). **For the user to answer.** |
| A3 Own data | Recital 49 names network and information security as a legitimate interest; Breyer ¶60, ¶64 accepted it for IP addresses; EDPB 1/2024 v2.0 ¶125–126 allows Art. 6(1)(f) subject to necessity and balancing. Art. 6(1)(c) via NIS2 only if the company is in NIS2 scope. | Art. 6(1)(f) with a written balancing test; Art. 6(1)(f) without one; Art. 6(1)(c) (probably unavailable). |
| A4 Agents and LLMs | A party the controller engages directly is its processor or a third-party controller, not the processor's sub-processor (EDPB §75, §89, §92). Deciding recipients is an essential means of the controller (§40). The model wording is Cloudflare's own Subscription Agreement §3, not its DPA. | DPA clause plus notice (as drafted); notice only; also restrict agent access. |

## A1. Roles: organization controller, Quick-Release processor, Cloudflare sub-processor

### What the sources say

**Definitions and the processor contract.**
- Controller "determines the purposes and means"; processor processes "on
  behalf of the controller" ([GDPR Art. 4(7), 4(8)](https://eur-lex.europa.eu/eli/reg/2016/679/oj)).
- Art. 28(3): processing by a processor "shall be governed by a contract or
  other legal act … that sets out the subject-matter and duration of the
  processing, the nature and purpose of the processing, the type of personal
  data and categories of data subjects and the obligations and rights of the
  controller."
- Art. 28(10): "if a processor infringes this Regulation by determining the
  purposes and means of processing, the processor shall be considered to be a
  controller in respect of that processing."
- Art. 29: the processor "shall not process those data except on
  instructions from the controller".

**Essential means stay with the controller; a standard service is fine.**
- [EDPB 07/2020](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)
  §40: "While non-essential means can also be determined by the processor,
  essential means are to be determined by the controller." Non-essential
  means are "the choice for a particular type of hard- or software or the
  detailed security measures". Essential means include "who shall have access"
  and "for how long" (also cited in data-protection.md §2).
- §84: "nothing prevents the processor from offering a preliminarily defined
  service but the controller must make the final decision to actively approve
  the way the processing is carried out, at least insofar as concerns the
  essential means". Example "Cloud service provider": the customer "must make
  sure that the agreement in place complies with Article 28(3) … that the
  personal data of which it is controller are processed for [its] purposes
  only."
- §116: "It is however possible for the processor to suggest elements that,
  if accepted by the controller, become part of the instructions given."

**"On behalf of" and the provider's own purposes.**
- §76: two conditions for a processor: "a) being a separate entity in
  relation to the controller and b) processing personal data on the
  controller's behalf."
- §81: "Acting 'on behalf of' also means that the processor may not carry out
  processing for its own purpose(s)." §82: "the same entity may act at the
  same time as a controller for certain processing operations and as a
  processor for others".
- §83: a provider may be a processor "even if the processing of personal data
  is not the main or primary object of the service".
- [C-683/21](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62021CJ0683)
  ¶36: a controller "is responsible and liable not only for any processing …
  which it itself carries out, but also for any such processing carried out
  on its behalf." ¶85: not so "where the processor has processed personal
  data for its own purposes or … in a manner incompatible with the framework
  … as determined by the controller", in which case Art. 28(10) makes the
  processor a controller.

**Joint control needs a purpose of one's own.**
- GDPR Art. 26(1): joint controllers "jointly determine the purposes and
  means"; Art. 26(3): data subjects may exercise rights "against each of the
  controllers".
- EDPB §54–55: a common decision or "converging decisions" that are
  "inextricably linked"; this must be "distinguished from the case of a
  processor, since the latter … does not process the data for its own
  purposes".
- §62: an entity that "does not pursue any purpose(s) of its own … but is
  merely being paid for services rendered, … is acting as a processor rather
  than as a joint controller." §68: "the existence of a mere commercial
  benefit … is not sufficient to qualify as a purpose of processing."
- §65 and footnote 29: providers of "platforms, standardised tools, or other
  infrastructure" can be joint controllers if the criteria are met;
  "Otherwise, the provider should be considered as a processor."
- CJEU: influence "for his own purposes" is the test
  ([C-40/17 Fashion ID](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62017CJ0040)
  ¶68; [C-25/17](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62017CJ0025)
  ¶68; C-683/21 ¶31). Joint control can exist without access to the data
  (C-25/17 ¶69) and through defining parameters of a platform
  ([C-210/16](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62016CJ0210)
  ¶39), but joint responsibility covers only the operations jointly
  determined, not those "that precede or are subsequent in the overall chain"
  (C-40/17 ¶74; EDPB §57). Converging decisions "must complement each other
  in such a manner that they each have a tangible impact" (C-683/21 ¶43).

**Sub-processor chain.**
- Art. 28(2): no other processor "without prior specific or general written
  authorisation"; under a general one, inform of changes and allow objection.
- Art. 28(4): "the same data protection obligations … shall be imposed on
  that other processor"; "the initial processor shall remain fully liable to
  the controller".
- EDPB §151–152: "the controller retains its pivotal role"; a list of
  intended sub-processors "(including per each: their locations, what they
  will be doing and proof of what safeguards have been implemented) will have
  to be provided". §157: under a general authorisation, "failure to object
  within the set timeframe can be interpreted as authorisation". §160:
  "The whole chain … needs to be regulated by written agreements", "same"
  obligations read "in a functional rather than in a formal way".
- [Cloudflare DPA](https://www.cloudflare.com/cloudflare-customer-dpa/) §2.3:
  the customer "is the Controller (or a Processor processing Personal Data on
  behalf of a third-party Controller), and Cloudflare is a Processor (or
  sub-Processor, as applicable)". §4.2: sub-processor terms "no less
  protective"; Cloudflare "liable to the Customer for any breach by such
  sub-Processor". Annex 1 states the same roles.

### Against the facts as built

The facts sheet's Roles table and the organization notice say the
organization sets the inbox `purpose`, grants agents (who reads) and chooses
the retention period (how long): the essential means of EDPB §40. The
provider's own decisions (Cloudflare, D1/DO/R2, the field allowlist,
quarantine mechanics) are non-essential means (§40) or suggestions the
organization accepts by signing (§84, §116). The provider uses no mail
content for its own purpose today; ADR 0011 keeps addresses, subjects and
bodies out of its own log events. Two points sit closest to the line:

- **Sender policy defaults and quarantine** (ADR 0007) are the provider's
  design, applied to every organization. Under §84 a pre-defined service is
  compatible with processor status if the organization approves it; the
  organization can edit its allowlist.
- **Platform logs** (Cloudflare invocation logs with client IP and envelope
  addresses, ADR 0011) are kept for the provider's security purpose: that is
  provider-as-controller processing (§82), handled under A3, not a reason to
  re-qualify the mail processing.

Anything that used mail content to improve the product (analytics, training,
cross-organization spam signals) would be the provider's own purpose and make
it a controller for that processing (Art. 28(10), EDPB §81, C-683/21 ¶85);
gq-platform's telemetry ADR reasons the same way
(`gq-platform/docs/adr/0016-plugin-telemetry-aggregated-personal-data-free-snapshots.md`,
lines 24–28).

### Options and what each changes

| Option | Fits the sources when | Changes in the repo |
| --- | --- | --- |
| **1. Keep: organization controller, provider processor, Cloudflare sub-processor** (ADR 0010) | The provider has no purpose of its own for mail content (EDPB §62, §81) | None. Facts sheet Roles table, notice and ADR 0010 stand; the DPA (#88) is an Art. 28(3) contract with a sub-processor annex. A standing rule "no use of mail content for our own purposes" could be written into ADR 0010 to keep it true. |
| **2. Joint controllership (Art. 26)** | The provider pursues its own purpose with the mail, or jointly sets parameters for its own benefit (C-210/16 ¶39) | An Art. 26 arrangement instead of an Art. 28 DPA; data subjects may exercise rights against the provider too (Art. 26(3)); the provider needs its own lawful basis and Art. 13/14 information; facts sheet, notice, ADR 0010, counsel brief A1 rewritten. |
| **3. Provider as sole controller** | The provider decides purpose, readers and duration | Contradicts the built `purpose`, grants and `retentionDays`; would need the provider's own lawful basis for third parties' mail. Not supported by the facts. |

## A2. Is Banquinha a separate legal entity from Quick-Release?

### What the sources say

- EDPB 07/2020 §17: "it is usually the organisation as such, and not an
  individual within the organisation … that acts as a controller". §18: a
  department with operational responsibility does not become controller
  instead of "the organisation as a whole".
- §77: "Within a group of companies, one company can be a processor to
  another company acting as controller, as both companies are separate
  entities. On the other hand, a department within a company cannot be a
  processor to another department within the same entity." §78: staff are
  "part of the controller's entity", not processors. §89: a group company
  that is neither controller nor processor "is a third party, even though it
  belongs to the same group".
- §75: a processor may, "with the authorisation of the controller", engage
  sub-processors. §129: the same obligations flow down, including audits
  (Art. 28(3)(h)); "The processor is liable to the controller for the other
  processors' compliance".
- Cloudflare DPA §2.4: "If Customer is a Processor, Customer warrants to
  Cloudflare that Customer's instructions and actions … including its
  appointment of Cloudflare as another Processor … have been … authorized by
  the relevant third-party Controller."
- GDPR Art. 30(2): each processor keeps a record with "the name and contact
  details of the processor or processors and of each controller on behalf of
  which the processor is acting". [CNPD](https://www.cnpd.pt/organizacoes/outras-obrigacoes/registo-de-atividades-de-tratamento/):
  "Quando uma organização efetua tratamentos de dados enquanto responsável
  pelo tratamento e enquanto subcontratante, deve manter dois registos
  diferenciados" (an organisation that is both controller and processor keeps
  two separate records).

So the legal consequence is mechanical: brands and products are not parties.
Whatever **company** contracts with the organizations is the processor; a
second company that runs the service is a sub-processor only if it is a
separate legal entity, and then needs its own Art. 28(4) contract and its own
Art. 30(2) record.

### What the GETQUICK repositories say (facts, with paths)

| Fact | Where |
| --- | --- |
| This repository's copyright holder is "never gonna Tipme up, doing business as GETQUICK" (a company, already public in this repo). | `LICENSE`, line 3 |
| Banquinha's **seller of record** is a Portuguese *Lda* of the same name: "use the exact matching Toconline legal entity as seller of record" (Resolved, 2026-08-22). | `banquinha/docs/adr/0016-establish-a-provider-neutral-payment-capability.md`, line 79; also `banquinha/docs/plans/toconline/TOC-001-accountant-questionnaire.md`, line 20 |
| A test fixture spells the company's registered form as "…, Unipessoal Lda." (single-member company). Fixture only, not a statement of record. | `banquinha/scripts/wise-login.test.mjs`, line 49 |
| The agent inbox is announced as "um projeto da GETQUICK", author GETQUICK. | `banquinha-pt/content/blog/2026-12-02-bnq-agent-inbox-v0-0-1.md`, lines 7, 239 |
| GQ platform names **GETQUICK** (not Quick-Release) as the processor for clients, and Cloudflare as GETQUICK's sub-processor. | `gq-platform/GLOSSARY.md` ("Data controller", lines 147–150); `gq-platform/docs/adr/0008-consent-and-legal-pages.md`, line 66; `gq-platform/docs/adoption/consent/legal-review.md`, rows 6–7 |
| Banquinha's own controller/processor roles are an **open gate**, pending Portuguese legal review. | `banquinha/docs/policies/gdpr-data-inventory.md`, lines 74–80 |
| "Quick-Release" appears only as the GitHub organization and npm scope (`@quick-release/*`). No file found states that Quick-Release is a company, or that Banquinha is one. | searched all of `/data/valerio/code/getquick` |

**Reading (inferred, not confirmed):** the repos point to **one company**,
trading as GETQUICK, that sells Banquinha and publishes this service;
"Quick-Release" in this repo's data-protection documents looks like the
GitHub organization's name used as a party name. No file confirms that, and
none rules out a separate company. **For the user to answer:** which company
signs with organizations, and whether any other company operates the service
or holds the Cloudflare account.

### Options and what each changes

| Option | Consequence (sources above) | Changes in the repo |
| --- | --- | --- |
| **1. One company** (Banquinha and the service are its products) | That company is the processor (and controller of its own service data). One Art. 28 DPA per organization; Cloudflare is its direct sub-processor (DPA §2.3–2.4). Two Art. 30 records, one as processor and one as controller (Art. 30(1)–(2), CNPD). | Replace "Quick-Release" as a party with the company's legal name (or "GETQUICK" with the legal name defined once) in the facts sheet Roles table, ADR 0010, counsel brief A1–A3, data-protection.md §2 and the organization notice; drop the "if Banquinha turns out to be a separate legal entity" sentence. #89 drafts two records, not three. The Cloudflare account must be in that company's name. |
| **2. Two companies** (Banquinha's company contracts; another runs the service) | Banquinha's company is the processor; the operator is its sub-processor under an Art. 28(4) contract with the same obligations; Cloudflare a sub-sub-processor, contracted by whichever company holds the Cloudflare account (DPA §2.4 warranty). Each company keeps its own Art. 30(2) record; the operator is controller of its own service data (A3). Organizations' general authorisation must list the operator. | Facts sheet Roles and Sub-processors sections list both companies; ADR 0010 roles paragraph becomes the decision, not a contingency; #88 adds an intra-group Art. 28(4) DPA; #89 drafts records for each company; the notice names the operator as a sub-processor. |

## A3. Lawful basis for the provider's own service data

What it covers, from the facts sheet: Cloudflare invocation logs with the
client IP and envelope sender and recipient (7 days, global, no delete); the
failed-authentication IP block list (60 seconds, isolate memory,
`src/agent-gate.ts`); abuse handling; the platform stores listed in counsel
brief E2.

### What the sources say

- **These are the provider's own data.** EDPB 07/2020 §27 ("Telecom
  operators" example): an e-mail service provider "will normally be considered
  a controller in respect of the processing of personal data that is
  necessary for the operation of the service as such (e.g., traffic and
  billing data)", but not of message content it only transmits. §82: one
  entity can be controller for some operations and processor for others.
- **IP addresses are personal data** in the provider's hands where it has
  legal means to identify the person
  ([C-582/14 Breyer](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62014CJ0582)
  ¶49).
- **Art. 6(1)(f):** "necessary for the purposes of the legitimate interests
  pursued by the controller … except where such interests are overridden by
  the interests or fundamental rights and freedoms of the data subject".
- **Recital 49:** processing "to the extent strictly necessary and
  proportionate for the purposes of ensuring network and information security
  … by providers of electronic communications networks and services and by
  providers of security technologies and services, constitutes a legitimate
  interest", "for example … preventing unauthorised access … and stopping
  'denial of service' attacks". **Recital 47:** a legitimate interest needs
  "careful assessment including whether a data subject can reasonably expect
  … that processing for that purpose may take place."
- **CJEU on security:** website operators "may also have a legitimate
  interest in ensuring … the continued functioning of those websites"
  (Breyer ¶60, ¶64). Three cumulative conditions
  ([C-252/21](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62021CJ0252)
  ¶106); not met if the interest can "reasonably … be achieved just as
  effectively by other means less restrictive" (¶108), read with data
  minimisation (¶109). A commercial interest can be legitimate if "not
  contrary to the law"
  ([C-621/22](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62022CJ0621)
  ¶48–49).
- **[EDPB Guidelines 1/2024 v2.0](https://www.edpb.europa.eu/system/files/2026-11/edpb_guidelines_202401_legitimateinterest_v2_en.pdf):**
  three cumulative conditions (legitimate interest, necessity, balancing;
  ¶6, checked in the executive summary). §4.6 ¶125: network and information
  security "can, in principle, be based on Article 6(1)(f) GDPR, provided
  that its conditions (including the necessity and balancing tests) are
  complied with". ¶126: "the objective of security cannot justify an
  excessive processing of personal data". ¶127: Art. 6(1)(c) or (e) may also
  apply "where their conditions are met".
- **NIS2 as Art. 6(1)(c):** NIS2 Recital 121 says security processing by
  "essential and important entities" can rest on a legal obligation
  (Art. 6(1)(c)) or on legitimate interests; Art. 21(1) imposes the security
  measures. Art. 2(1) limits NIS2 to Annex I/II entity types that are at
  least medium-sized, with exceptions in Art. 2(2) regardless of size. Whether
  this company is in scope was not checked (Annexes and the Portuguese
  transposition not read); a small company is likely outside it.
- **Duties that follow from Art. 6(1)(f):** inform data subjects of "the
  legitimate interests pursued" (Art. 13(1)(d); Art. 14 for data not obtained
  from them, wording not extracted here); right to object, after which
  processing stops unless the controller shows "compelling legitimate
  grounds" (Art. 21(1)), brought to their attention "explicitly"
  (Art. 21(4)). The provider, as controller of this data, also needs its own
  Art. 30(1) record (the controller record #89 already plans).

### Options and what each changes

| Option | Sources | Changes in the repo |
| --- | --- | --- |
| **1. Art. 6(1)(f), with a short written balancing test** (interest: service security and abuse prevention; necessity: 60-second in-memory block list, 7-day platform logs, query string not logged; balancing: short periods, reasonable expectation of senders and API clients) | Recital 49, Breyer ¶60–64, EDPB 1/2024 ¶125–126, C-252/21 ¶106–109 | A new doc (for example `docs/data-protection/legitimate-interest-assessment.md`) linked from the facts sheet and the controller record (#89); a sentence in the provider's privacy notice stating the interest and the right to object (Art. 13(1)(d), 21(4)); counsel brief A3 becomes "confirm the assessment". |
| **2. Art. 6(1)(f), stated without a written test** | Same basis; the Regulation does not itself require the test to be written, but the controller must be able to demonstrate compliance (Art. 5(2)) | Facts sheet and #89 record name the basis; no new doc. Weaker evidence if challenged. |
| **3. Art. 6(1)(c) via NIS2** | NIS2 Recital 121, Art. 21; only if the company is an in-scope entity (Art. 2) | Requires confirming NIS2 scope first; if out of scope, not available. |

## A4. Agents and their LLM providers

### What the sources say

- **Who the agent's operator is.** "Recipient": anyone "to which the personal
  data are disclosed, whether a third party or not" (GDPR Art. 4(9)).
  "Third party": anyone other than the data subject, controller, processor and
  persons under their direct authority (Art. 4(10)).
- **The controller chooses recipients.** EDPB 07/2020 §40: "the categories of
  recipients ('who shall have access to them?')" is an essential means,
  reserved to the controller.
- **A controller can engage processors directly, beside the first processor.**
  §75: "a controller may itself choose to directly engage multiple processors,
  by involving different processors at separate stages of the processing
  (multiple processors)", as opposed to a processor that "in turn - with the
  authorisation of the controller - engages … sub processor(s)".
- **A processor can disclose to a third party on instruction.** §89: "the
  controller may hire a processor and instruct it to transfer personal data to
  a third party. This third party will then be considered a controller in its
  own right for the processing that it carries out for its own purposes."
  §92: a third-party recipient "shall be considered a controller for any
  processing that it carries out for its own purpose(s) after it receives the
  data."
- **Instructions must be documented.** Art. 28(3)(a): "only on documented
  instructions from the controller, including with regard to transfers of
  personal data to a third country". §118: instructions "in any written form
  (e.g. e-mail), as well as in any other documented form as long as it is
  possible to keep records". §119–120: the same applies to transfers.
- **Transfers:** Art. 44 applies to "the controller and processor, including
  for onward transfers"; once the agent (the organization's tool) sends mail
  to an LLM provider outside the EEA, that transfer is the organization's
  choice of recipient, not a transfer by the processor.
- **A gap:** EDPB 07/2020 has no passage that expressly classifies a party
  the controller chooses and engages directly when the processor hands data
  to it on instruction. §75, §89 and §92 are the closest.
- **How Cloudflare says it.** Its DPA has no clause on customer-enabled
  third parties (§4.1 only limits disclosure to sub-processors "for the
  specific purpose of providing the Services"). The model wording is the
  [Self-Serve Subscription Agreement](https://www.cloudflare.com/terms/) §3
  "Third-Party Products and Services": third-party products "that you
  authorize to access your Cloudflare account using OAuth or other
  Credentials" are "governed by the terms of service … of the third party
  provider. Your access or use of a Third-Party Product is solely between you
  and the applicable Third-Party Product provider." §6.1 then makes Cloudflare
  "a data processor or sub-processor, as applicable" under the DPA.

### Against the facts as built

An agent principal is created and granted by the organization (ADR 0006);
the credential is the organization's (shown once, revocable by it); the
provider never chooses, contracts with or pays the LLM provider. Granting
`read` is a documented instruction to disclose to that principal (recorded in
the control audit), which fits Art. 28(3)(a) and §118. Under §75 the LLM
provider is a processor the organization engages directly (or a controller
in its own right, §89, §92, if it uses the mail for its own purposes); in
neither case is it the provider's sub-processor, so Art. 28(2) authorisation
and flow-down do not run through the provider. The organization notice
already says so (`docs/handover/organization-notice.md`, lines 77–79).

What the sources do not settle: whether a provider that **offers** an LLM
integration (for example, a hosted agent the provider runs, or an LLM it
selects) would make that LLM its sub-processor. Today the repo has none; the
agent API and MCP are only endpoints the organization's own agent calls.

### Options and what each changes

| Option | Sources | Changes in the repo |
| --- | --- | --- |
| **1. DPA clause plus notice** (as drafted): agents are recipients the organization designates; what they do with mail, including sending it to an LLM provider, is the organization's processing; such services are not our sub-processors; the organization's own agreements and Chapter V transfers apply | EDPB §40, §75, §89, §92; Art. 28(3)(a); model: Cloudflare Subscription Agreement §3 | Clause added to the DPA (#88) mirroring Cloudflare §3; notice lines 77–79 unchanged; facts sheet Roles row for agents unchanged. |
| **2. Notice only** | Same; relies on the notice and the grant as the documented instruction | No DPA clause; weaker if an organization later argues the LLM provider was ours. |
| **3. Clause plus limits on agent access** (for example a field allowlist per grant, or no attachment access by default) | Art. 25 (data protection by design) would be the hook; not researched here | Feature work in the agent API (features 06, 10), ADR 0006 amended; not needed for the role question itself. |

A rule that keeps option 1 true, whichever is chosen: the provider does not
run, select or pay for an LLM that reads mail. If it ever does (a hosted
agent, AI triage), that LLM becomes its sub-processor under Art. 28(2) and
(4), with the general-authorisation flow in facts sheet "Sub-processors".

## Open for the grilling

The co-founders decide (ticket #112):

1. **A1:** keep organization controller, provider processor, Cloudflare
   sub-processor? If yes, whether to write down a standing rule "no use of
   mail content for our own purposes" (the condition the qualification rests
   on, EDPB §81, Art. 28(10)).
2. **A2 (facts only the user has):** which company signs with organizations;
   is "Quick-Release" a legal entity or the GitHub organization's name; does
   any company other than the one trading as GETQUICK operate the service or
   hold the Cloudflare account? Then: one-company wording (rename the party in
   the facts sheet, ADR 0010, counsel brief, data-protection.md, notice) or a
   two-company chain (intra-group Art. 28(4) DPA, a record per company).
3. **A3:** Art. 6(1)(f) with a written balancing test, or without one; and
   where the provider's own privacy notice (stating the interest and the
   right to object) lives. Whether to check NIS2 scope at all.
4. **A4:** add a DPA clause on agents and LLM providers modelled on Cloudflare
   Subscription Agreement §3, or rely on the notice alone; whether to commit
   to "the provider never runs or selects an LLM that reads mail" as a rule.
5. **What counsel still reviews after launch:** the chosen wording of the
   roles, the clause, the balancing test, and the unverified items listed
   under Method.
