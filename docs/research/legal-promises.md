# Research: contract promises and what else go-live needs (counsel brief F and G)

> **Not legal advice.** This note sets the law, the EDPB's and the CNPD's
> guidance and Cloudflare's terms beside the working positions in
> [ADR 0010](../adr/0010-data-protection-retention-and-erasure.md) and the
> [processing facts sheet](../data-protection/processing-facts-sheet.md). It
> gives facts and options; it decides nothing. The co-founders decide in
> [#112](https://github.com/Quick-Release/bnq-agent-inbox/issues/112); counsel
> reviews after launch ([#87](https://github.com/Quick-Release/bnq-agent-inbox/issues/87)).

- **Question:** [#110](https://github.com/Quick-Release/bnq-agent-inbox/issues/110),
  part of the go-live map [#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84).
  What do the primary sources say about
  [counsel brief](../data-protection/counsel-brief.md) questions **F1** (48-hour
  breach notice), **F2** (sub-processor change flow and objection outcome),
  **F3** (promising an organization-level purge not yet built), **F4**
  (encryption at rest with no key of our own) and **G1** (DPIA, Art. 14, CNPD
  registration)?
- **Date researched:** 2026-12-09
- **Method:** reading only. Nothing was run on Cloudflare and no code was
  changed. Repo inputs at `902956f` (`main`): the counsel brief, the facts
  sheet, ADR 0010, [data-protection.md](data-protection.md), the
  [organization notice](../handover/organization-notice.md).
- **Sources** (all primary; read 2026-12-09):
  - **GDPR**, Regulation (EU) 2016/679, [EUR-Lex](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016R0679):
    Arts. 13, 14, 28, 32, 33, 34, 35, 36, 37.
  - **EDPB** [Guidelines 9/2022 on personal data breach notification, v2.0](https://www.edpb.europa.eu/system/files/2023-04/edpb_guidelines_202209_personal_data_breach_notification_v2.0_en.pdf)
    (adopted 28 March 2023) — "9/2022" below.
  - **EDPB** [Guidelines 07/2020 on controller and processor, v2.0](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)
    — "07/2020" below.
  - **WP29** [Guidelines on DPIA, WP248 rev.01](https://ec.europa.eu/newsroom/just/document.cfm?doc_id=47711)
    ([item page](https://ec.europa.eu/newsroom/article29/items/611236)),
    endorsed by the EDPB — "WP248" below.
  - **EDPB** [Recommendations 01/2020 on supplementary measures, v2.0](https://www.edpb.europa.eu/system/files/2021-06/edpb_recommendations_202001vo.2.0_supplementarymeasurestransferstools_en.pdf).
  - **Commission** [Implementing Decision (EU) 2021/915](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32021D0915),
    the Art. 28(7) controller–processor SCCs — "SCCs 2021/915" below.
  - **CNPD** [Regulamento n.º 1/2018](https://www.cnpd.pt/umbraco/surface/cnpdDecision/download/121818)
    (published as Regulamento n.º 798/2018, DR 2.ª série n.º 231, 30 November
    2018), linked from the CNPD's [avaliação de impacto](https://www.cnpd.pt/organizacoes/obrigacoes/avaliacao-de-impacto/)
    page; the CNPD's [encarregado de proteção de dados](https://www.cnpd.pt/organizacoes/outras-obrigacoes/encarregado-de-protecao-de-dados/)
    page.
  - **Lei n.º 58/2019**, [DR 1.ª série n.º 151, 8 August 2019](https://files.dre.pt/1s/2019/08/15100/0000300040.pdf):
    arts. 9.º–12.º, 21.º, 60.º, 62.º, 66.º.
  - **Cloudflare** [Customer DPA v6.4](https://www.cloudflare.com/cloudflare-customer-dpa/)
    (effective 3 April 2026): cl. 3.1(c), (e), (i), (j), 4.2–4.4, Annex 2;
    [sub-processor list](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/)
    ("Last Updated: October 1, 2025"; [RSS](https://www.cloudflare.com/gdpr/subprocessors/rss.xml/));
    data-security pages for [D1](https://developers.cloudflare.com/d1/reference/data-security/),
    [Durable Objects](https://developers.cloudflare.com/durable-objects/reference/data-security/)
    and [R2](https://developers.cloudflare.com/r2/reference/data-security/).

## Summary

| Question | What the sources settle | What is left to decide |
| --- | --- | --- |
| F1 48-hour breach notice | The law says only "without undue delay" (Art. 33(2)); the EDPB says a contract *may* set hours and that the controller's 72 hours start when the processor tells it. 48 hours is lawful; so is no hour count. | Whether to promise a number, which number, and from what event it runs. |
| F2 Sub-processor changes | We must *actively* tell each organization of each change and let it object (Art. 28(2); 07/2020 fn. 54). The contract should say what happens after an objection (07/2020 §158). Cloudflare's only remedy for us is ending the affected service. | What an objecting organization gets: in practice, leaving without penalty before the new sub-processor starts. |
| F3 Organization purge promised, not built | Art. 28(3)(g) requires deletion or return of *all* data at the end and confirmation within an agreed timescale (07/2020 §141); it does not require a single call. Today, principals' names and control-audit rows outlive the end by up to a year. | Build before go-live, promise with a timescale done by hand, or describe what happens today. |
| F4 No key of our own | Art. 32 names encryption only "as appropriate"; D1, DO and R2 encrypt at rest with Cloudflare-managed keys; the DPA must describe measures concretely. Provider-held keys do not help against breaches through our account or Worker. | How to word the measure, and whether any app-level encryption is in scope. |
| G1 DPIA | The DPIA is the **controller's** duty (Art. 35; WP248 p. 14; 07/2020 §138); we must assist (Art. 28(3)(f)). Mail is "highly personal" (WP248 criterion 4); with AI agents it plausibly hits CNPD list item 9. | Whether we hand organizations a prepared DPIA input, and when. |
| G1 Art. 14 | Senders' own data are collected from them: that is Art. 13, not 14; third parties named in mail fall under Art. 14. Both are the organization's duties. The notice already tells organizations to inform senders. | Whether the DPA makes it a contractual duty, and whether we supply notice text. |
| G1 CNPD registration | None. Prior notifications and authorisations ended with the GDPR (Lei 58/2019 art. 62.º n.º 2). The only filing is a DPO's contact details, if one is designated (Art. 37(7); CNPD form). | Whether Quick-Release designates a DPO (likely not mandatory). |

## F1. Breach notice: 48 hours to the organization

### What the sources say

- **GDPR Art. 33(2):** "The processor shall notify the controller without
  undue delay after becoming aware of a personal data breach." No hour count.
  The controller's own notice to the CNPD is "without undue delay and, where
  feasible, not later than 72 hours after having become aware of it" (Art.
  33(1)); information "may be provided in phases without undue further delay"
  (Art. 33(4)).
- **When the organization's 72 hours start.** "The controller uses the
  processor to achieve its purposes; therefore, in principle, the controller
  should be considered as 'aware' once the processor has informed it of the
  breach" (9/2022 §44). So a 48-hour promise is not needed to *fit inside* the
  organization's 72 hours: they run from our notice. A slow notice can still
  be "undue delay" on our side.
- **No risk assessment first.** The processor "does not need to first assess
  the likelihood of risk … The processor just needs to establish whether a
  breach has occurred and then notify the controller" (9/2022 §44).
- **Promptly, in phases; hours by contract.** "The GDPR does not provide an
  explicit time limit … the EDPB recommends the processor promptly notifies
  the controller, with further information … provided in phases" (9/2022
  §45). The contract "can include requirements for early notification" (§46).
  "It may be appropriate for the parties to include in the contract a
  specific timeframe (e.g. number of hours) … as well as the point of contact
  … the modality and the minimum content expected by the controller" (07/2020
  §136).
- **Every affected controller.** "Where the processor provides services to
  multiple controllers that are all affected by the same incident, the
  processor will have to report details of the incident to each controller"
  (9/2022 §47). A platform-level incident means notices to every organization.
- **SCCs 2021/915 Clause 9.2:** the processor "shall notify the controller
  without undue delay after the processor having become aware of the breach",
  with at least the nature (with approximate numbers of data subjects and
  records where possible), a contact point, and likely consequences and
  measures; information may come in phases. The SCCs put no hour count in
  either.
- **Cloudflare DPA cl. 3.1(e):** Cloudflare notifies us "without undue delay
  … upon becoming aware", covering breaches by Cloudflare, "its
  sub-Processors, or any other identified or unidentified third party", with
  "reasonable cooperation and assistance". No hour count.
- **The repo today.** ADR 0010 and the facts sheet promise "without undue
  delay and within 48 hours of becoming aware". The
  [organization notice](../handover/organization-notice.md) says "If there is
  a security incident affecting your data we tell you within 48 hours" —
  "security incident" is wider than "personal data breach" and the sentence
  has no "without undue delay". There is no breach or incident runbook in
  `docs/runbooks/`.

### Options

| Option | What it changes |
| --- | --- |
| **A. Keep 48 hours from our awareness**, plus "without undue delay" and phased information (the Clause 9.2 minimum first). | Nothing in the design. The DPA states the clock starts at *our* awareness, not Cloudflare's incident; a late Cloudflare notice is outside our clock. Align the notice's wording ("personal data breach", "without undue delay and at the latest"). An operator runbook for the first notice (who, channel, minimum content, one notice per affected organization) becomes a go-live item. |
| **B. A shorter number (e.g. 24 hours)** for an initial notice, details in phases. | Stronger promise for organizations; harder for two co-founders to keep on a weekend. Same runbook need; on-call expectations follow. |
| **C. No hour count**: "without undue delay", as Art. 33(2), Clause 9.2 and Cloudflare. | Removes a contractual promise that is stricter than our own sub-processor's. Organizations may ask for a number (07/2020 §136 calls one "appropriate" depending on the processing). The notice and facts sheet drop "48 hours". |
| **D. 72 hours** to mirror the controller's own deadline. | Easy to keep, but the EDPB's "promptly" (9/2022 §45) and its reading that early notice supports the controller argue against making the full 72 hours the norm. |

## F2. Sub-processor changes and what happens on objection

### What the sources say

- **GDPR Art. 28(2):** "The processor shall not engage another processor
  without prior specific or general written authorisation of the controller."
  With a general authorisation the processor "shall inform the controller of
  any intended changes concerning the addition or replacement of other
  processors, thereby giving the controller the opportunity to object". Art.
  28(4): the initial processor "shall remain fully liable to the controller"
  for a sub-processor's performance.
- **Actively, not a list to check.** It is "not sufficient for the processor
  to merely provide the controller with a generalized access to a list of the
  sub-processors … the processor must actively inform the controller of any
  change to the list" (07/2020 fn. 54, to §128).
- **Silence is consent under a general authorisation.** "The controller's
  failure to object within the set timeframe can be interpreted as
  authorisation" (07/2020 §157).
- **The contract must say what follows an objection.** It "should include
  details as to the timeframe for the controller's approval or objection and
  as to how the parties intend to communicate … Such timeframe needs to be
  reasonable in light of the type of processing, the complexity of the
  activities … and the relationship between the parties. In addition, the
  contract should include details as to the practical steps following the
  controller's objection (e.g. by specifying time frame within which the
  controller and processor should decide whether the processing shall be
  terminated)" (07/2020 §158). The controller should be given each new
  sub-processor's location, task and safeguards (§152).
- **SCCs 2021/915 Clause 7.7(a), Option 2:** the processor gives written
  notice of intended additions or replacements "at least [SPECIFY TIME
  PERIOD] in advance". The Decision fixes no period and says nothing about the
  outcome of an objection.
- **Cloudflare DPA cl. 4.3–4.4:** we gave Cloudflare "a general written
  authorization". Cloudflare adds names to its web list "at least thirty (30)
  days prior to the date on which those sub-Processors commence processing";
  we may object in writing on reasonable data-protection grounds "within ten
  (10) days of the notification" (the DPA does not define "the notification";
  the list update is the only mechanism it describes). After good-faith
  discussion, Cloudflare may keep providing the service without that
  sub-processor (our rights then end), or else we may terminate the
  applicable Order Form "solely with respect to the Service(s) that will use
  the proposed new sub-Processor". No refund is mentioned. Silence is deemed
  consent. The list page offers an RSS feed "to receive alerts whenever we
  make changes"; no e-mail.

### What this means for the flow as built

- Our chain has one sub-processor for every organization. If Cloudflare keeps
  a sub-processor we object to, our only remedy is ending the affected
  Cloudflare service (Workers, D1, R2, Email Routing…) for the **whole**
  service, which in practice means ending the service. We cannot route one
  organization's data away from a Cloudflare sub-processor.
- The working flow (pass on within 2 days, organizations object within 7, we
  object to Cloudflare by day 10) leaves us one day, and depends on someone
  reading the RSS feed. Nothing automates the watch (facts sheet). A missed
  feed item means our window to Cloudflare lapses; the organizations'
  Art. 28(2) right still runs from our notice to them.
- What an objecting organization can realistically get is to **leave before
  the new sub-processor starts** (Cloudflare's 30 days), with its data
  deleted. That leans on F3: an organization-level purge.

### Options for the objection outcome

| Option | What it changes |
| --- | --- |
| **A. Objection → we raise it with Cloudflare; if unresolved, the organization may terminate without penalty and its data is deleted** before the sub-processor starts processing (or within a stated period). | DPA text; refunds or fee terms in Banquinha's terms; an offboarding path that works within ~30 days (F3). Matches 07/2020 §158. |
| **B. Same, but the organization's window is not tied to Cloudflare's 10 days** (e.g. 14 days from our notice). | Organizations get a longer, more "reasonable" window (§158); an objection after day 10 can no longer be raised with Cloudflare, only acted on by termination. |
| **C. Keep 2 + 7 days and add a watch** (e.g. a scheduled check of the RSS feed that alerts the operator). | Small build item; makes the 2-day promise reliable. Independent of A or B. |
| **D. Specific authorisation** instead of general. | Every Cloudflare change would need each organization's prior yes; silence counts as refusal (07/2020 §155). Unworkable with a sub-processor whose own list changes on its schedule. |

## F3. Promising an organization-level purge that is not built

### What the sources say

- **GDPR Art. 28(3)(g):** the contract stipulates that the processor, "at the
  choice of the controller, deletes or returns all the personal data to the
  controller after the end of the provision of services relating to
  processing, and deletes existing copies unless Union or Member State law
  requires storage". It requires an outcome and a contract term, not a
  particular feature or a single call.
- **07/2020 §140–142:** the controller may choose deletion or return at the
  start and change that choice; "the contract should specify the process for
  providing such instructions" (§140). "The processor should confirm to the
  controller that the deletion has been completed within an agreed timescale
  and in an agreed manner" (§141). "The processor must delete all existing
  copies of the data, unless EU or Member State law requires further storage"
  (§142).
- **SCCs 2021/915 Clause 10(d):** after termination the processor, at the
  controller's choice, deletes all personal data "and certif[ies] to the
  controller that it has done so", or returns it and deletes copies; the
  Clauses keep applying until then.
- **Lei 58/2019 art. 21.º n.º 3:** data needed by the controller "ou o
  subcontratante" to prove compliance with contractual or other obligations
  "podem ser conservados enquanto não decorrer o prazo de prescrição dos
  direitos correspetivos". This is a national-law basis that may justify
  keeping some audit rows past the end; it is counsel's question (brief B2).
- **Cloudflare DPA cl. 3.1(i):** at the end, at our choice, Cloudflare deletes
  or returns all personal data including copies. Point-in-time recovery
  copies (30 days) remain the stated lag (facts sheet).

### What happens today when an organization leaves

From the facts sheet ("Deletion at the end"): each inbox is deleted one by one
with `deleteInbox`; `getInbox` returns `purgedAt` within the 2-day promise.
What stays: the inbox row (ids, status, times, retention period, empty
purpose), the address tombstone with its local part, control-audit rows (1
year; they hold principals' names and local parts), principals' and
credentials' names, labels and hashes (anonymised 1 year after deletion or
expiry), the erasure ledger (60 days), and platform copies (30 days recovery,
logs 7 days, Email Routing analytics 31 days). **Return** has no self-service
path: raw copies come only per named message through the
[access-copy runbook](../runbooks/access-copy.md) (brief C4).

So a DPA promise of "all data deleted at the end" is **not met today** for
principals, credentials and the control audit, even with every inbox deleted,
unless those are carved out (with a legal basis such as art. 21.º n.º 3) or
deleted by hand.

### Options

| Option | What it changes |
| --- | --- |
| **A. Build the organization purge before go-live.** | Scope of the go-live spec: a provisioning method that deletes all inboxes, principals, credentials, grants, and the organization's control-audit rows (or keeps them under a stated carve-out), with a confirmation like `purgedAt`. Removes the gap. |
| **B. Promise deletion within a stated timescale, done by an operator runbook until built.** | DPA text with a timescale (e.g. 30 days from termination, plus the 30-day recovery lag) and a written confirmation (§141, Clause 10(d)). A runbook: `deleteInbox` for each inbox, then hand-deletion of principals, credentials and control-audit rows in D1. No code before go-live; operator risk on the first exit; the pilot organization is the only one that could leave soon. |
| **C. Describe what happens today** (inboxes purged with confirmation; principals and credentials anonymised after 1 year; control audit kept 1 year as compliance evidence under art. 21.º n.º 3; platform copies as disclosed). | DPA text and facts sheet only. Relies on the carve-out being accepted; the "all personal data" wording of Art. 28(3)(g) is met only through the national-law exception. Counsel may change it after launch. |
| **D. Keep "promised in the DPA, built before the first organization leaves"** (today's position). | No change, but the promise is unconditioned on timing: an early exit (or an F2 objection) puts us in breach until it is built. Pairs well with B as the fallback. |

Whichever is chosen, the DPA needs the controller's **choice between deletion
and return** and how to give it (§140); return today is per-message and
operator-only.

## F4. Encryption at rest with no key of our own

### What the sources say

- **GDPR Art. 32(1):** "the controller and the processor shall implement
  appropriate technical and organisational measures to ensure a level of
  security appropriate to the risk, including inter alia as appropriate: (a)
  the pseudonymisation and encryption of personal data; …". Encryption is an
  example to weigh against "the state of the art, the costs of implementation
  and the nature, scope, context and purposes of processing as well as the
  risk"; it is not mandatory as such, and it does not say whose key.
- **What Cloudflare does.** D1: "All objects stored in D1, including
  metadata, live databases, and inactive databases are encrypted at rest",
  AES-256 (GCM), keys managed by Cloudflare. Durable Objects: "All Durable
  Object data, including metadata, is encrypted at rest", LUKS with AES-256,
  Cloudflare-managed keys. R2: "All objects stored in R2, including their
  metadata, are encrypted at rest", AES-256 (GCM), Cloudflare-managed keys.
  All three: TLS in transit. DPA Annex 2: disks storing personal data
  encrypted "with AES-XTS using a key length of 128-bits or longer"; no
  customer-managed keys are offered in the DPA. DPA cl. 3.1(c): ISO/IEC 27000
  based programme; changes may not "degrade or diminish the overall
  security".
- **The contract must describe measures concretely.** "The processing
  contract should not merely restate the provisions of the GDPR. The contract
  needs to include or reference information as to the security measures to be
  adopted, an obligation on the processor to obtain the controller's approval
  before making changes, and a regular review" (07/2020 §126). The detail
  "must be such as to enable the controller to assess the appropriateness of
  the measures" (§126); the controller approves them (§127). SCCs 2021/915
  Annex III: measures "need to be described concretely and not in a generic
  manner".
- **What provider-held at-rest encryption protects against.** A breach of
  encrypted data is unlikely to need notification only "if the confidentiality
  of the key is intact" (9/2022 §76–78). At-rest disk encryption under
  Cloudflare's keys protects against lost or stolen disks; it does not make
  data unintelligible to anyone who reads it through our Cloudflare account,
  an API token, or our Worker, which see plaintext. For transfers, where a
  processor "needs access to the data in the clear", "transport encryption and
  data-at-rest encryption even taken together" do not constitute a
  supplementary measure (Recommendations 01/2020, Use Case 6, §94–95); keys
  held only by the exporter work for storage that does not need cleartext
  (Use Case 1, §84).
- **ADR 0010's reasons** (no key of our own in v1): a key of ours would not
  shorten recovery copies or keep data out of logs. Two further facts from the
  repo bear on it: the full-text index needs the body text in clear inside the
  Durable Object, and ADR 0008 (Secrets Store) is ready to hold a key.

### Options

| Option | What it changes |
| --- | --- |
| **A. State it as built**: Cloudflare encrypts D1, DO and R2 at rest (AES-256, Cloudflare-managed keys; DPA Annex 2) and in transit; no application-level key. List it among our concrete measures (hashed credentials, per-principal grants, access and act audits, EU-jurisdiction storage, bounded retention, log minimisation, quarantine). | DPA security annex only. Honest about the threat it covers (physical media at Cloudflare), not overstated. Matches 07/2020 §126 if the annex is concrete. |
| **B. Encrypt raw mail and attachments in R2 with a key in Secrets Store.** | A build item. Protects R2 objects against reads through a token with only R2 rights; does not protect the DO body text (search needs it in clear) or anything the Worker reads. Key rotation and loss become operational risks. |
| **C. Per-inbox keys for crypto-shredding**, so recovery copies become unintelligible when the key is destroyed. | Only works if the key is not itself in a store with recovery copies; the DO body text and search index stay in clear. Large change; would also bear on brief C1 (the 30-day recovery lag). |

## G1. DPIA, Art. 14 and CNPD registration

### DPIA: who must do it

- **GDPR Art. 35(1):** "the controller shall, prior to the processing, carry
  out an assessment" where processing, "in particular using new
  technologies", is "likely to result in a high risk". "A single assessment
  may address a set of similar processing operations that present similar
  high risks." Art. 35(3) lists three cases (automated evaluation with
  significant effects; large-scale special categories or criminal data;
  large-scale monitoring of publicly accessible areas); none fits a mail
  queue by itself. Art. 35(4): each supervisory authority publishes a list.
- **The controller, with the processor's help.** "The controller is
  responsible for ensuring that the DPIA is carried out … Carrying out the
  DPIA may be done by someone else … but the controller remains ultimately
  accountable" (WP248 p. 14). "If the processing is wholly or partly
  performed by a data processor, the processor should assist the controller
  … and provide any necessary information (in line with Article 28(3)(f))"
  (WP248 p. 14). "Although the data protection impact assessment can in
  practice be carried out by a processor, the controller remains accountable
  … the processor is only required to assist the controller 'where necessary
  and upon request.' As a result, the controller is the one that must take
  the initiative" (07/2020 §138). Art. 28(3)(f): the processor "assists the
  controller in ensuring compliance with the obligations pursuant to Articles
  32 to 36 taking into account the nature of processing and the information
  available to the processor".
- **A provider's DPIA can inform the controller's.** "A DPIA can also be
  useful for assessing the data protection impact of a technology product …
  likely to be used by different data controllers … the data controller
  deploying the product remains obliged to carry out its own DPIA … but this
  can be informed by a DPIA prepared by the product provider, if appropriate"
  (WP248 p. 8). A reference DPIA can be shared among controllers running
  similar processing (WP248 p. 7).
- **Prior consultation (Art. 36(1))** is also the controller's: "The
  controller shall consult the supervisory authority prior to processing
  where a [DPIA] … indicates that the processing would result in a high risk
  in the absence of measures taken by the controller to mitigate the risk."
- **Cloudflare DPA cl. 3.1(j):** Cloudflare gives reasonable assistance with
  DPIAs and prior consultations, at the customer's cost.

### DPIA: does the organizations' processing need one

- **WP248 criteria (pp. 9–11).** Criterion 4, "sensitive data or data of a
  highly personal nature", "may also include data such as personal documents,
  emails, diaries"; criterion 8, "innovative use or applying new
  technological or organisational solutions"; criterion 5, large scale
  (number of data subjects, volume, duration, geography); criterion 7,
  vulnerable data subjects, which include employees. "In most cases, a data
  controller can consider that a processing meeting two criteria would
  require a DPIA" (p. 11).
- **CNPD Regulamento n.º 1/2018** (Art. 35(4) list, in addition to Art.
  35(3); "não ser exaustiva"). Items that can touch an agent inbox:
  - **item 9:** "Tratamento de dados pessoais previstos no n.º 1 do artigo
    9.º ou no artigo 10.º do RGPD ou dados de natureza altamente pessoal com
    utilização de novas tecnologias ou nova utilização de tecnologias já
    existentes" (footnotes: WP248 criteria 4 and 8);
  - **item 3:** such data "com base em recolha indireta dos mesmos, quando
    não seja possível ou exequível assegurar o direito de informação nos
    termos da alínea b) do n.º 5 do artigo 14.º do RGPD";
  - **item 2:** "Interconexão de dados pessoais ou tratamento que relacione
    dados … de natureza altamente pessoal" (WP248 criteria 4 and 6).
- **Reading (not a decision).** Mail is "highly personal" under criterion 4,
  which the CNPD list adopts by footnote. Software agents, typically backed by
  LLMs, reading third parties' mail is a plausible "nova utilização de
  tecnologias", so an organization's use will often fall in item 9 and need a
  DPIA. Whether it does is the organization's assessment, varying with what
  the inbox is for and what its agents do. Quick-Release's own controller
  processing (logs, IP block list) meets none of the listed items on the
  facts sheet's description.

### Art. 14 (and Art. 13): information to senders

- **Two articles, not one.** Art. 13 applies "where personal data relating to
  a data subject are collected from the data subject"; Art. 14 "where
  personal data have not been obtained from the data subject". A sender
  writing to the address supplies their own data, so for the sender it reads
  as **Art. 13**; people **named inside** mail fall under **Art. 14**. Both
  are the controller's (the organization's) duties; Art. 28(3) lists no
  transparency duty for the processor beyond assisting with data-subject
  rights (Art. 28(3)(e)).
- **Art. 14(3)(a):** within a reasonable period, "at the latest within one
  month". **Art. 14(5)(b)** exempts where informing "proves impossible or
  would involve a disproportionate effort", the controller then taking
  "appropriate measures …, including making the information publicly
  available". Relying on 14(5)(b) for highly personal data collected
  indirectly is itself CNPD list item 3 (DPIA required).
- **The repo today.** The [organization notice](../handover/organization-notice.md)
  already says: "Tell the people who write to the address, in your own
  privacy notice, that their mail is read by software agents and kept for the
  period below." The address only receives, so no auto-reply can inform
  senders (and the notice says agents cannot send).

### CNPD registration

- **No registration or prior notification of processing exists.** Lei
  58/2019 art. 62.º n.º 2: "Todas as normas que prevejam autorizações ou
  notificações de tratamento de dados pessoais à CNPD, fora dos casos
  previstos no RGPD e na presente lei, deixam de vigorar à data de entrada em
  vigor do RGPD." Art. 60.º n.º 3: registration and authorisation requests
  pending under Lei 67/98 lapsed; art. 66.º revoked Lei 67/98. Art. 30
  records are kept, not filed (CNPD, cited in [data-protection.md](data-protection.md)).
- **The one filing: a DPO's contact details, if one is designated.** Art.
  37(7): controllers and processors "publish the contact details of the data
  protection officer and communicate them to the supervisory authority". The
  CNPD takes them through its "Formulário notificação de EPDs"
  ([cnpd.pt/dpo](https://www.cnpd.pt/dpo/)). Lei 58/2019 arts. 9.º–11.º add
  that a DPO needs no professional certification and acts with technical
  autonomy; art. 12.º makes a DPO mandatory for public entities only.
- **Is a DPO mandatory for Quick-Release?** Art. 37(1)(b)–(c): only where the
  core activities of the controller *or processor* need "regular and
  systematic monitoring of data subjects on a large scale" or large-scale
  Art. 9/10 data. The CNPD's page repeats this for companies and says it does
  not rule on individual cases ("A CNPD não se pronuncia sobre o caso
  concreto"). A mail queue for a pilot organization is neither on its face;
  the assessment is Quick-Release's.
- **Other CNPD contacts are event-driven and the controller's:** breach
  notices (Art. 33) and prior consultation after a DPIA (Art. 36).

### Options

| Topic | Option | What it changes |
| --- | --- | --- |
| DPIA | **A. Nothing beyond Art. 28(3)(f):** the DPA says we assist on request. | DPA clause only. Each organization starts its DPIA from scratch; the facts sheet is available on request. |
| DPIA | **B. A processor's DPIA input pack** handed with the DPA: description of the processing, data flows, risks we see (third-party mail, agents and LLM providers, platform copies, transfers) and our measures, built from the facts sheet. | One new handover document (generic, no client names). Helps organizations meet item 9 quickly (WP248 p. 8); stays the organization's DPIA. |
| DPIA | **C. A reference DPIA for the typical deployment**, which organizations adopt and complete. | Larger writing task; risks being read as our assessment of their purpose. WP248 p. 7 allows shared reference DPIAs for similar processing. |
| DPIA | **D. Tell organizations a DPIA is likely needed** (CNPD item 9) in the organization notice. | One paragraph in the notice (EN and PT). Can combine with A, B or C. |
| Art. 13/14 | **A. Notice only** (today). | Nothing. The duty stays with the organization by law. |
| Art. 13/14 | **B. DPA clause:** the organization undertakes to inform senders and people named in mail as Arts. 13–14 require. | DPA text. Makes it contractual; does not move the legal duty. |
| Art. 13/14 | **C. Supply template wording** for the organization's privacy notice (agents read mail; retention; processor; transfers). | Short handover text in EN and PT. |
| CNPD | **A. No filing**; designate no DPO, record the Art. 37(1) assessment. | One line in the controller Art. 30 record or a note. |
| CNPD | **B. Designate a DPO voluntarily** and file through the CNPD form. | A person, published contacts, the CNPD filing; Lei 58/2019 arts. 9.º–11.º apply. |

## Open for the grilling

What the co-founders decide in [#112](https://github.com/Quick-Release/bnq-agent-inbox/issues/112):

1. **F1.** Promise a number of hours or not; if so, 24, 48 or 72, running from
   our awareness. Align the organization notice's wording ("security
   incident" vs "personal data breach", "without undue delay"). Whether an
   incident runbook (first notice to each affected organization, minimum
   content per Clause 9.2) is a go-live item.
2. **F2.** What an objecting organization gets (terminate without penalty
   and data deleted before the sub-processor starts?); whether its objection
   window stays tied to Cloudflare's 10 days; whether the RSS watch is
   automated.
3. **F3.** Build the organization purge before go-live, or promise a
   timescale done by an operator runbook, or describe today's behaviour with
   an art. 21.º n.º 3 carve-out for the control audit. How the organization
   chooses deletion or return.
4. **F4.** The security-annex wording for encryption (provider-managed keys,
   what it protects against), and whether any app-level encryption is in
   scope (likely not for go-live).
5. **G1 DPIA.** Which of A–D we offer organizations, and whether the
   organization notice says a DPIA is likely needed (CNPD item 9).
6. **G1 Art. 13/14.** Notice only, a DPA clause, or template wording.
7. **G1 CNPD.** Confirm no filing is needed; decide whether to designate a
   DPO (and record why not if not).
