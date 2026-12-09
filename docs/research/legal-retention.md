# Research: retention periods and what is kept forever (counsel brief B)

> **Not legal advice, and no decision.** This note puts the primary sources
> next to counsel brief section B so the co-founders can decide in the
> grilling ticket ([#113](https://github.com/Quick-Release/bnq-agent-inbox/issues/113))
> before launch; counsel reviews after launch. Each option lists what it would
> change in the repo. Nothing here changes code or config.

- **Question:** [#106](https://github.com/Quick-Release/bnq-agent-inbox/issues/106),
  part of the go-live map [#84](https://github.com/Quick-Release/bnq-agent-inbox/issues/84).
  Counsel brief section B ([`counsel-brief.md`](../data-protection/counsel-brief.md#b-retention-periods)):
  - **B1:** an organization-chosen period of 7 to 730 days, and the clause "a work queue, not an archive".
  - **B2:** each service-wide period, and Lei 58/2019 art. 21.º n.º 3.
  - **B3:** address local parts kept forever as tombstones.
  - **B4:** allowlist history kept after erasure by sender.
- **Date researched:** 2026-12-09
- **Method:** reading only. Repo inputs at `902956f` (`main`):
  [`counsel-brief.md`](../data-protection/counsel-brief.md),
  [`processing-facts-sheet.md`](../data-protection/processing-facts-sheet.md),
  [ADR 0010](../adr/0010-data-protection-retention-and-erasure.md),
  [`data-protection.md`](data-protection.md), `retention-limits.ts`,
  `src/control.ts` (`lookupAddress`, `addressEverUsed`, `deleteInbox`), and
  `src/inbox-do.ts` (`sender_policy_changes`). The primary sources were read on
  2026-12-09:
  - **GDPR** (Regulation (EU) 2016/679), the EUR-Lex HTML text,
    [CELEX 32016R0679](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016R0679):
    Art. 5(1)(e) and 5(2), 6(1)(f), 13(2)(a), 17(3)(b) and (e), 28(3)(a), (g)
    and the second subparagraph, 30(1)(f), and recitals 39 and 65.
  - **Lei n.º 58/2019, de 8 de agosto**, the official PDF of
    [DR 1.ª série n.º 151](https://files.diariodarepublica.pt/1s/2019/08/15100/0000300040.pdf):
    art. 21.º, 33.º and 40.º.
  - **CNPD:**
    - [Parecer n.º 20/2018](https://app.parlamento.pt/webutils/docs/doc.pdf?path=6148523063446f764c324679626d56304c334e706447567a4c31684a53556c4d5a5763765130394e4c7a464451554e45544563765247396a6457316c626e527663306c7561574e7059585270646d46446232317063334e686279396a5a57593359544d794f4330325a44526c4c54526c4e546b74596a41304e4331694e54426d4f5449314d6a64684d7a45756347526d&fich=cef7a328-6d4e-4e59-b044-b50f92527a31.pdf&Inline=true),
      its opinion on the bill (Proposta de Lei 120/XIII), §1.6.
    - [Deliberação/2019/494](https://www.cnpd.pt/bin/decisoes/Delib/DEL_2019_494.pdf),
      which disapplies provisions of Lei 58/2019.
  - **Courts:**
    - CJEU, [C-77/21 *Digi*](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62021CJ0077)
      (20 October 2022), §53–54 and the ruling.
    - CJEU, [C-26/22 and C-64/22 *SCHUFA*](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62022CJ0026)
      (7 December 2023), the ruling.
    - Tribunal da Relação de Lisboa,
      [proc. 13467/21.4T8LSB.L1-2](https://www.dgsi.pt/jtrl.nsf/33182fc732316039802565fa00497eec/f0ac1b1ba0c731f480258aba004ac899?OpenDocument)
      (25 January 2024).
  - **European Commission:** the GDPR reports
    [COM(2020) 264](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:52020DC0264)
    and [COM(2024) 357](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:52024DC0357).
  - **EDPB:**
    - [Guidelines 07/2020](https://www.edpb.europa.eu/system/files/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)
      on controller and processor (v2.0), §30 and §40.
    - [Guidelines 4/2019](https://www.edpb.europa.eu/sites/default/files/files/file1/edpb_guidelines_201904_dataprotection_by_design_and_by_default_v2.0_en.pdf)
      on Article 25 (v2.0), §80–82.
  - **Portuguese tax and civil law:**
    - [CIVA art. 52.º](https://info.portaldasfinancas.gov.pt/pt/informacao_fiscal/codigos_tributarios/civa_rep/Pages/iva52.aspx),
      in the wording of DL 49/2025.
    - [Decreto-Lei n.º 28/2019](https://diariodarepublica.pt/dr/detalhe/decreto-lei/28-2019-119622094),
      art. 19.º and 28.º. These were read from a copy of the DR 1.ª série
      n.º 33 page, because the DRE page needs JavaScript.
    - Código Civil art. 309.º and 498.º n.º 1, in the
      [DRE consolidated text](https://diariodarepublica.pt/dr/legislacao-consolidada/decreto-lei/1966-34509075).
      The wording was taken from that text as quoted in search results.
- **Searched for and not found:**
  - No CJEU judgment and no Commission infringement procedure about
    Lei 58/2019 art. 21.º.
  - No CNPD decision applying art. 21.º n.º 3.

## The short answer per question

| | What the sources say | Pressure on the current position |
| --- | --- | --- |
| **B1** | Storage limitation binds the period to the purpose. The duration is an essential means, so it is the controller's to decide. A 10-year tax duty binds the organization (the *sujeito passivo*), not its processor, and does not extend to other data. | Low. The bounds and the clause fit the law; the risk is commercial and contractual, not a matter of law. |
| **B2** | No law fixes any of the eight numbers. They are necessity calls. Art. 21.º n.º 3 *permits* ("podem") keeping data until a limitation period runs out; it does not *require* it. The CNPD called n.º 3 contrary to EU law in 2018, but it did not disapply it in 2019, and one appeal court has since applied art. 21.º. | Medium for the control audit. Any longer period is a choice, and it needs a reason we can state. |
| **B3** | "Forever" needs a lasting purpose and a basis under Art. 6(1)(f). The cases say retention ends when its purpose is served. Stopping misdelivery is a lasting purpose, but the plain local part is more than that purpose needs. | Medium. A keyed hash keeps the purpose with less data. |
| **B4** | Erasure is the organization's (the controller's) duty; our duty is to make it possible (Art. 28(3)(e)). Today the only way to remove a sender's address from the history is to delete the whole inbox. | Medium. Either disclose it and give the history a limit, or let erasure redact it. |

## B1. Organization-chosen mail retention (7–730 days) and "work queue, not archive"

### What the sources say

- **Storage limitation.** Personal data are to be "kept in a form which
  permits identification of data subjects for no longer than is necessary for
  the purposes for which the personal data are processed"
  ([GDPR Art. 5(1)(e)](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016R0679)).
  Recital 39 adds that the period should be "limited to a strict minimum" and
  that "time limits should be established by the controller for erasure or
  for a periodic review".
- **The controller has to be able to show it.** "The principle of 'storage
  limitation' requires the controller to be able to demonstrate … that
  personal data are kept only for as long as is necessary." Even lawful
  processing "may over time become incompatible" with the GDPR, and the data
  "must be erased when those purposes have been served"
  ([*Digi*, C-77/21, §53–54](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62021CJ0077)).
- **Who chooses the period.** The duration ("for how long shall they be
  processed?") is an *essential means* that is "to be determined by the
  controller" ([EDPB 07/2020 §40](https://www.edpb.europa.eu/system/files/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)).
  A processor may offer a predefined service, but the controller "must make
  the final decision to actively approve the way the processing is carried
  out", and the processor "cannot at a later stage change the essential
  elements … without the approval of the controller" (§30). A per-inbox
  period set by the organization within bounds fits this. The bounds are a
  service offer that the organization accepts or rejects.
- **Design.** The controller "shall be able to justify why the period of
  storage is necessary … and be able to disclose the rationale behind, and
  legal grounds for the retention period". Also, "Deletion of certain personal
  data should be automated"
  ([EDPB 4/2019 §82](https://www.edpb.europa.eu/sites/default/files/files/file1/edpb_guidelines_201904_dataprotection_by_design_and_by_default_v2.0_en.pdf)).
  An enforced maximum (730 days, never unlimited) and automatic deletion
  match these elements.
- **Portugal, generally.** "O prazo de conservação de dados pessoais é o que
  estiver fixado por norma legal ou regulamentar ou, na falta desta, o que se
  revele necessário para a prossecução da finalidade"
  ([Lei 58/2019 art. 21.º n.º 1](https://files.diariodarepublica.pt/1s/2019/08/15100/0000300040.pdf)).
  No rule fixes a period for received e-mail as such (also found in
  [data-protection.md §3.1](data-protection.md#31-legal-frame)).
- **The tax duty binds the organization, and only for tax documents.**
  - "Os sujeitos passivos são obrigados a arquivar e conservar em boa ordem
    durante os 10 anos civis subsequentes todos os registos e respetivos
    documentos de suporte"
    ([CIVA art. 52.º n.º 1](https://info.portaldasfinancas.gov.pt/pt/informacao_fiscal/codigos_tributarios/civa_rep/Pages/iva52.aspx)).
    For how the archive must be kept, n.º 3 points to special legislation.
  - [DL 28/2019](https://diariodarepublica.pt/dr/detalhe/decreto-lei/28-2019-119622094)
    art. 19.º n.º 1 also sets 10 years. Under n.º 2 the duty runs to the end
    of the tax-assessment limitation period where that is longer.
  - Art. 28.º n.º 1 says that invoices and other tax-relevant documents
    "emitidos e recebidos por via eletrónica devem ser conservados, sem
    alterações, por ordem cronológica de emissão e receção, exclusivamente em
    formato eletrónico".
  - So the duty falls on the *sujeito passivo*, which is the organization. An
    agent inbox that deletes after at most 730 days cannot be that archive.
- **The CNPD's own invoice example.** When a company must keep a client's
  billing data for 10 years for tax purposes, "daí não decorrendo o dever de
  conservar outros dados relativos ao cliente". Only the data needed for the
  legal obligation may be kept
  ([CNPD Parecer 20/2018 §1.6](https://app.parlamento.pt/webutils/docs/doc.pdf?path=6148523063446f764c324679626d56304c334e706447567a4c31684a53556c4d5a5763765130394e4c7a464451554e45544563765247396a6457316c626e527663306c7561574e7059585270646d46446232317063334e686279396a5a57593359544d794f4330325a44526c4c54526c4e546b74596a41304e4331694e54426d4f5449314d6a64684d7a45756347526d&fich=cef7a328-6d4e-4e59-b044-b50f92527a31.pdf&Inline=true)).
  A 10-year duty for invoices therefore would not justify keeping a whole
  inbox (other mail, agents' decisions, read records) for 10 years.
- **A court applying it.** The Tribunal da Relação de Lisboa refused an
  erasure request because the 10-year tax periods (CIVA art. 52.º n.º 1,
  DL 28/2019 art. 19.º n.º 1) had not run out. It cited Lei 58/2019
  art. 21.º n.º 1 and n.º 5 and GDPR Art. 17(3)
  ([proc. 13467/21.4T8LSB.L1-2](https://www.dgsi.pt/jtrl.nsf/33182fc732316039802565fa00497eec/f0ac1b1ba0c731f480258aba004ac899?OpenDocument),
  25 January 2024). The data were a retailer's loyalty-card records kept by
  the controller itself. That is the controller's archive, which is not what
  an agent inbox is.
- **The processor's side.**
  - The processor acts "only on documented instructions from the controller"
    (Art. 28(3)(a)). It "shall immediately inform the controller if, in its
    opinion, an instruction infringes" data-protection law (Art. 28(3),
    second subparagraph).
  - At the end it deletes or returns data "at the choice of the controller"
    unless Union or Member State law requires storage (Art. 28(3)(g)).
  - None of these makes a processor keep a controller's tax archive. The
    tax duty sits with the *sujeito passivo*.

### What this means for the two parts of B1

- **The 7–730-day bounds.** Nothing found makes them unlawful. The default
  of 90 days and the floor of 7 days are necessity calls. The ceiling of
  730 days and "never unlimited" carry out the design elements of EDPB 4/2019.
  The organization's choice inside the bounds is its own controller decision
  (EDPB 07/2020 §40).
- **The work-queue clause.** In law it states what already follows: the
  archive duty belongs to the organization. What it protects against is the
  *contractual and factual* risk that an organization assumes mail is kept,
  loses an invoice to retention, and blames the service. Its strength
  therefore depends on how clearly the organization was told before choosing
  a period. Today the [organization notice](../handover/organization-notice.md)
  and the DPA tell it. The clause does not make an organization compliant
  with CIVA art. 52.º, and it is not meant to.

### Options

| Option | What it would change in the repo |
| --- | --- |
| **B1-a. Keep the bounds (7 / 90 / 730) and the clause.** | Nothing. ADR 0010 and the facts sheet stay as they are. |
| **B1-b. Keep the bounds, and make the clause harder to miss.** For example, the DPA and notice name tax documents (CIVA art. 52.º, DL 28/2019 art. 28.º) as something the organization must archive elsewhere, and `createInbox` / `updateInbox` documentation says the same. | Wording only: the DPA annex (#88), [`organization-notice.md`](../handover/organization-notice.md) and its `.pt` version, and the provisioning docs. No config change. |
| **B1-c. Raise the ceiling** (for example to 10 years) so that an inbox could serve as the archive. | `retentionLimits.mailRetentionDays.max`, `storageBackstopDays` (max + 30), the facts sheet and its test, and ADR 0010. It would contradict "work queue, not archive". DL 28/2019 art. 28.º ("sem alterações") would still not be met, because retention, erasure and quarantine stubbing all change stored mail. |
| **B1-d. Lower the ceiling** (for example to 1 year). | `mailRetentionDays.max` and `storageBackstopDays`, the facts sheet, and ADR 0010. This narrows the organization's choice. |

## B2. Service-wide periods, and Lei 58/2019 art. 21.º n.º 3

### What the sources say, row by row

None of the eight periods is fixed by a law found for this note. Each is a
necessity judgment under Art. 5(1)(e). EDPB 4/2019 §82 asks that "Controllers
shall determine what personal data and length of storage is necessary for
back-ups and logs". Because the organization is the controller of most of these
records (facts sheet, Roles), a period that Quick-Release sets service-wide is
an offer the organization approves (EDPB 07/2020 §30). The DPA is where it
approves it, and the controller's own Art. 30(1)(f) record carries "where
possible, the envisaged time limits for erasure". Each period's stated reason:

| What | Now | The purpose it serves (as the repo states it) | A source that would set or bound it |
| --- | --- | --- | --- |
| Quarantined content, before it becomes a stub | 30 days | Lets a human release mail held as suspect (ADR 0007) | None; a necessity call |
| Act audit | 1 year | Trace who did what to which message, beyond mail retention (ADR 0009) | None; a necessity call |
| Read counters | 90 days | Abuse and usage limits | None; a necessity call |
| Control audit | 1 year | Prove who changed inboxes, grants, credentials and erasures | Art. 5(2) accountability; Lei 58/2019 art. 21.º n.º 3 *permits* longer (below) |
| Acting user's id in sender-allowlist changes | 1 year, then `removed` | Attribution of policy changes | None; a necessity call |
| Ended principals' and credentials' names, labels and hashes | 1 year, then anonymised | Audits still resolve after deletion | None; a necessity call |
| Dead letters and orphaned raw mail | 14 days | Operator repair of failed delivery | None; a necessity call |
| Erasure ledger (ids only) | 60 days | Re-apply erasures after a restore, which must outlast the 30-day recovery lag | Tied to Cloudflare's 30-day point-in-time recovery (ADR 0010) |

### Lei 58/2019 art. 21.º n.º 3

- **Text.** "Quando os dados pessoais sejam necessários para o responsável
  pelo tratamento, ou o subcontratante, comprovar o cumprimento de obrigações
  contratuais ou de outra natureza, os mesmos **podem** ser conservados
  enquanto não decorrer o prazo de prescrição dos direitos correspetivos"
  ([Lei 58/2019 art. 21.º n.º 3](https://files.diariodarepublica.pt/1s/2019/08/15100/0000300040.pdf);
  emphasis added). It is a permission, not a duty. N.º 4 then requires
  destruction or anonymisation "quando cesse a finalidade".
- **The CNPD's reading (2018, on the bill).** The CNPD said n.º 3 "introduz
  uma finalidade autónoma e genérica – comprovar o cumprimento de obrigações
  – que seria comum a todos os tratamentos". In its view the provision
  covered "uma conservação de dados por tempo quase ilimitado, o que é
  verdadeiramente intolerável".
  - "comprovar o cumprimento de obrigações não é uma finalidade em si mesma".
  - Including processors is wrong, because they "não têm na sua
    disponibilidade estabelecer prazos de conservação".
  - It concluded that "os n.ºs 1, 3, 4 e 5 do artigo 21.º deveriam ser
    suprimidos da Proposta por serem violadores do direito da União"
    ([Parecer 20/2018 §1.6](https://app.parlamento.pt/webutils/docs/doc.pdf?path=6148523063446f764c324679626d56304c334e706447567a4c31684a53556c4d5a5763765130394e4c7a464451554e45544563765247396a6457316c626e527663306c7561574e7059585270646d46446232317063334e686279396a5a57593359544d794f4330325a44526c4c54526c4e546b74596a41304e4331694e54426d4f5449314d6a64684d7a45756347526d&fich=cef7a328-6d4e-4e59-b044-b50f92527a31.pdf&Inline=true)).
    Parliament kept n.º 3 and added "contratuais ou de outra natureza".
- **The CNPD's reading (2019, on the law as passed).** In
  [Deliberação/2019/494](https://www.cnpd.pt/bin/decisoes/Delib/DEL_2019_494.pdf)
  the CNPD disapplied art. 2.º n.º 1–2, 20.º n.º 1, 23.º, 28.º n.º 3 a),
  37.º, 38.º, 39.º, 61.º n.º 2 and 62.º n.º 2. **Art. 21.º is not on that list.**
  So the CNPD applies art. 21.º, despite its 2018 opinion. No later CNPD
  decision applying n.º 3 was found.
- **Courts.** The Relação de Lisboa applied art. 21.º (n.º 1, n.º 5 in the
  summary, and n.º 3 in the reasoning) together with GDPR Art. 17(3) without
  questioning whether it is valid
  ([proc. 13467/21.4T8LSB.L1-2](https://www.dgsi.pt/jtrl.nsf/33182fc732316039802565fa00497eec/f0ac1b1ba0c731f480258aba004ac899?OpenDocument)).
  No CJEU ruling on art. 21.º was found.
- **The Commission.** Neither GDPR report names Portugal for a conflicting
  national law or an infringement procedure.
  - [COM(2020) 264](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:52020DC0264)
    names Germany, Spain and Austria where national courts struck provisions.
  - [COM(2024) 357](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:52024DC0357)
    cites infringement procedures against Belgium, Finland and Sweden only
    (footnotes 76–77).
- **The GDPR's own equivalent.** Retention for legal claims is already
  covered without the national law. Recital 65 says further retention is
  lawful where necessary "for the establishment, exercise or defence of legal
  claims", and Art. 17(3)(e) makes that an exception to erasure. This needs a
  concrete prospect of a claim, not a general "maybe".
- **The limitation periods that n.º 3 points to.** If read literally, they
  make "longer" open-ended:
  - CNPD proceedings for an administrative offence prescribe after **3 years**
    (very serious) or **2 years** (serious) from the act
    ([Lei 58/2019 art. 40.º](https://files.diariodarepublica.pt/1s/2019/08/15100/0000300040.pdf)).
    Interruption and suspension under the general administrative-offence
    regime (RGCO) can lengthen this; the RGCO was not read for this note.
  - A data subject's damages claim (Lei 58/2019 art. 33.º; GDPR Art. 82)
    under the Código Civil prescribes **3 years** from knowledge, within the
    ordinary **20 years** from the harmful act (CC art. 498.º n.º 1,
    art. 309.º).
  - Contractual claims between the organization and Quick-Release fall
    under the ordinary **20 years** (art. 309.º).
  - So "until the limitation period runs out" can mean 2, 3 or up to
    20 years. The CNPD's 2018 warning ("tempo quase ilimitado") is about
    exactly this.
- **Whose period it is.** The organization is the controller of the control
  audit (facts sheet, Roles: "the access records"). Art. 21.º n.º 3 names the
  processor too, but the CNPD's objection (processors cannot set periods) and
  EDPB 07/2020 §40 both point to the organization approving any longer
  period through the DPA. Quick-Release would not set it alone.

### Options for the control audit (the other rows have no source pushing them either way)

| Option | What it would change in the repo |
| --- | --- |
| **B2-a. Keep 1 year.** It rests on Art. 5(1)(e). Art. 21.º n.º 3 permits longer but does not require it. | Nothing. |
| **B2-b. 3 years**, matching the longest prescription of a CNPD proceeding (art. 40.º a)) and the 3-year damages period from knowledge (CC art. 498.º). Given reason: the organization can still prove who erased or changed what while a complaint or claim is still possible. | `retentionLimits.servicePeriodsDays.controlAudit: 1095`, the facts sheet row (its test keeps them in step), and ADR 0010. The control audit's details also hold local parts and principal names (facts sheet), so B3 and the principal-name anonymisation would then be weighed against 3 years. |
| **B2-c. 1 year by default, longer only for erasure and data-subject-request rows** (`findMessages`, `eraseMessages`, `deleteInbox`). These are the rows that prove compliance with Art. 17. | A second config value (for example `servicePeriodsDays.controlAuditErasure`), a method filter in the control-plane prune job, the facts sheet, and ADR 0010. |
| **B2-d. Up to the ordinary 20 years.** | The same values as B2-b. This is the reading the CNPD called "intolerável". It is listed for completeness, and nothing found supports it. |

For the other seven rows the choice is simply to keep each number or change it
for a stated reason. Each number is one config value plus its facts-sheet row.

## B3. Address local parts kept forever as tombstones

### What the sources say

- **Personal data only if it relates to a person.** A local part such as
  `faturas` or `geral` is not personal data. A local part such as
  `maria.silva` can be (GDPR Art. 4(1)). Local parts are 3 to 40 characters,
  chosen by the organization ([ADR 0001](../adr/0001-catch-all-on-bnq-pt-apex.md)).
- **Forever needs a purpose that lasts forever.** Data "must be erased when
  those purposes have been served" (*Digi* §54). The CJEU struck down keeping
  data in a credit agency's own database "for a period extending beyond" the
  public register's period, on Art. 5(1)(a) with 6(1)(f)
  ([*SCHUFA*, C-26/22, ruling point 2](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62022CJ0026)).
  That case is about a different context, but it shows the Court weighs the
  *length* of retention inside the legitimate-interest test.
- **Lei 58/2019 art. 21.º n.º 2** allows retention without an end date only
  where the end cannot be known in advance, "designadamente para fins de
  arquivo de interesse público, fins de investigação científica ou histórica
  ou fins estatísticos", with safeguards. The CNPD called even that "a maior
  perplexidade" because "o RGPD admite prazos de conservação mais longos,
  mas não que a conservação se faça sem limite" (Parecer 20/2018 §1.6).
  Tombstones are not one of those purposes.
- **The purpose here does last.** Mail addressed to a deleted inbox keeps
  arriving for as long as anyone holds the address: old correspondents,
  invoices, password resets. If the local part were reused, that mail would
  reach a new owner, possibly another organization ([ADR 0005](../adr/0005-ingestion-idempotency-and-limits.md),
  "Address reuse"). Preventing that protects the *senders'* and the old
  owner's data, which is an Art. 5(1)(f) confidentiality interest and a
  plausible Art. 6(1)(f) legitimate interest. Nothing found gives a natural
  end date for this risk.
- **Data minimisation and design.** The purpose needs only to answer "was
  this local part ever used?" (`addressEverUsed` in `src/control.ts`). Routing
  (`lookupAddress`) ignores tombstones. EDPB 4/2019 §82 asks for
  "Deletion and anonymization" procedures and that the controller "be able to
  justify why the period of storage is necessary … and the personal data in
  question". A keyed hash (HMAC with a secret key) answers the same question
  without storing the name. It is *pseudonymised*, not anonymous data
  (Art. 4(5), recital 26), because whoever has the key can test a guessed
  name. It is still less than the plain name.
- **Who the controller is.** The address registry serves the whole service
  (no address passes between organizations). It is therefore arguably
  Quick-Release's own service data, not the organization's. This is counsel
  brief section A (roles), not decided here.
- **Copies elsewhere.** The same local part also sits in the control audit's
  details for that audit's period (facts sheet, "The control audit's details
  are not anonymised"). Changing the tombstone alone leaves those rows.

### Options

| Option | What it would change in the repo |
| --- | --- |
| **B3-a. Keep the plain local part forever**, and give the reason (misdelivery) in the Art. 30 record and the DPA. | Nothing in code. Wording in the facts sheet and the DPA annex (#88). |
| **B3-b. Replace it at purge with a keyed hash.** `addressEverUsed` compares hashes, so reuse stays blocked forever. | The `addresses` table (a hash column, or the local part rewritten to the hash), the purge step in the deletion Workflow, `addressEverUsed`, a new secret in Secrets Store ([ADR 0008](../adr/0008-runtime-secrets-in-secrets-store.md)), a migration for existing tombstones, ADR 0001 and ADR 0005 ("Tombstones are never reclaimed" stays true), and the facts sheet. Losing the key reopens reuse unless it is backed up. |
| **B3-c. Anonymise after a period** (for example N years) and accept that the address may be reused. | A new config value (for example `servicePeriodsDays.addressTombstone`), the control-plane job, ADR 0001 and ADR 0005 (the address-reuse guarantee is weakened), the facts sheet, and the organization notice (old correspondents may reach a new owner). |
| **B3-d. Keep forever, but discourage personal names as local parts.** For example, the notice and Banquinha's UI say "use a role, not a person's name". | Wording in the [organization notice](../handover/organization-notice.md) and Banquinha (another repo). Code could add a check, but it cannot recognise names reliably. |

B3-b and B3-d can be combined, and so can B3-a and B3-d.

## B4. Allowlist history keeps the entries after erasure by sender

### What the sources say

- **What is kept.** `sender_policy_changes` (`src/inbox-do.ts`) keeps each
  change as JSON, including the allowed addresses and domains, for as long
  as the inbox lives. The acting user's id is replaced after 1 year. Messages
  released by a change point to it (`release_policy_change_id`), so a release
  and its cause stay linked (ADR 0007). `eraseMessages` does not touch it.
  Inbox deletion removes it with the Durable Object (`deleteAll`).
  "Forever" here therefore means "the life of the inbox", which has no upper
  bound.
- **Erasure is the controller's duty, made possible by us.** The processor
  assists the controller "by appropriate technical and organisational
  measures … for the fulfilment of the controller's obligation to respond to
  requests for exercising the data subject's rights" (Art. 28(3)(e)). The
  organization decides whether a sender's erasure request also reaches the
  history. Today it cannot act on that decision except by deleting the
  inbox.
- **Exceptions that could justify keeping entries.** Art. 17(3)(e) (legal
  claims) and Art. 17(1)(c) / 21(1) (an objection fails if overriding
  legitimate grounds exist). *SCHUFA* ruling point 3 says erasure follows an
  objection unless there are "overriding legitimate grounds capable of
  justifying, exceptionally, the processing". A history of who was allowed
  serves security and accountability (why was this mail delivered?). Whether
  that overrides one sender's request is a case-by-case call for the
  organization.
- **Storage limitation still applies.** A history kept for the inbox's
  lifetime has no stated period. The act audit (1 year) and control audit
  (1 year) do have one. EDPB 4/2019 §82 asks for a justified period for
  logs.
- **The live allowlist is a different matter.** The current allowlist is
  configuration the organization keeps because the sender is still allowed.
  Removing a sender from it is an ordinary policy change the organization can
  already make.

### Options

| Option | What it would change in the repo |
| --- | --- |
| **B4-a. Keep as built, and disclose it.** The DPA and facts sheet say erasure does not reach the history; the organization can delete the inbox if it must. | Nothing in code. This is already in the facts sheet ("What erasure does not reach"). |
| **B4-b. Give the history a period** (for example 1 year, like the audits). Releases older than that lose their link, or keep a stub row. | A new config value (for example `servicePeriodsDays.policyChanges`), pruning in the maintenance call that handles the `release_policy_change_id` reference (nullable already, or keep id-only rows), the facts sheet, and ADR 0010. |
| **B4-c. Let by-sender erasure redact matching entries.** `eraseMessages` with a sender would also replace that address in `change` JSON with a marker. Domain entries stay. | `eraseMessages` in the inbox Durable Object (a JSON rewrite over `sender_policy_changes`), its result shape (count of redacted entries), the control-audit details, the erasure ledger (if a restore must re-apply it, the ledger would need the address or a hash, which ADR 0010 currently forbids), the facts sheet, and ADR 0010. |
| **B4-d. Store entries hashed in the history from the start.** The live allowlist stays plain. | `recordPolicyChange` and every reader of the history (`src/inbox-do.ts`), the policy-history response shape, a key (as in B3-b), the facts sheet, and ADR 0007 and ADR 0010. The history loses readability for the organization. |

B4-b and B4-c can be combined.

## Open for the grilling

What the co-founders must decide in #113, with the sources above:

1. **B1:** keep the 7 / 90 / 730-day bounds, or change one of them (B1-a,
   B1-c, B1-d)? Should the work-queue clause name tax documents (B1-b)?
2. **B2:** control audit at 1 year, 3 years, or a split by method (B2-a,
   B2-b, B2-c)? Do we rely on Lei 58/2019 art. 21.º n.º 3 at all, given that
   the CNPD said in 2018 that it conflicts with EU law but still applies it
   (not disapplied in 2019)? Do we instead rely on GDPR Art. 17(3)(e) /
   recital 65 alone?
3. **B2:** confirm or change each of the other seven service-wide numbers.
   Each needs a reason we can state (EDPB 4/2019 §82).
4. **B3:** keep plain local parts forever, hash them at purge, or anonymise
   after a period (B3-a, B3-b, B3-c)? Should the notice advise role names
   (B3-d)? Whose data is the tombstone registry (ties to section A, roles)?
5. **B4:** disclose only, give the allowlist history a period, let erasure
   redact it, or hash it (B4-a to B4-d)? If redaction is chosen: may the
   erasure ledger hold a sender hash?
6. **For counsel after launch:** which of the above to put to counsel first.
   The most open legal questions found are the status of art. 21.º n.º 3,
   and whether a 20-year reading could ever be argued against us.
