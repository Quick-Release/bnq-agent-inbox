# Research: the platform's own logs and the log position (legal side)

> **Not legal advice.** This note sets the law, the case law and Cloudflare's
> terms beside what the service does, so the co-founders can decide before
> launch and counsel can review after. It decides nothing.

- **Question:** [issue #109](https://github.com/Quick-Release/bnq-agent-inbox/issues/109)
  (part of #84, the go-live map), for the grilling in #114. This note covers
  [counsel brief](../data-protection/counsel-brief.md) section E:
  - **E1:** Is it acceptable to keep the client IP and the envelope sender
    and recipient in Cloudflare's invocation logs for 7 days, stored
    worldwide and impossible to delete, as Quick-Release's operational data
    under legitimate interest? Can Quick-Release, as processor, be the
    controller of those logs at all, or do they stay the organization's
    data?
  - **E2:** Is it enough to disclose the platform stores we cannot turn off?
- **Out of scope:** the Cloudflare facts. They are in
  [cloudflare-own-logs.md](https://github.com/Quick-Release/bnq-agent-inbox/blob/research/cloudflare-log-retention/docs/research/cloudflare-own-logs.md)
  (#85), and what was decided from them is in
  [#86](https://github.com/Quick-Release/bnq-agent-inbox/issues/86) and
  [ADR 0011](../adr/0011-observability-logs-and-alerts.md): the query string
  is never logged, invocation logs stay on, Traces are pinned off, head
  sampling stays at 1, and the stores we cannot turn off are disclosed. This
  note uses those facts without checking them again. The transfer basis
  (brief D1) is also out of scope.
- **Date researched:** 2026-12-09
- **Method:** I read primary sources only. Nothing was run on Cloudflare and
  no code was changed.
  - **This repository** at `902956f` (`main`):
    [counsel-brief.md](../data-protection/counsel-brief.md) §A, §C and §E;
    [processing-facts-sheet.md](../data-protection/processing-facts-sheet.md);
    [ADR 0011](../adr/0011-observability-logs-and-alerts.md);
    [data-protection.md](data-protection.md) §2;
    [organization-notice.md](../handover/organization-notice.md);
    `alerts.ts`; `src/log.ts`.
  - **EU law**, from EUR-Lex:
    - [GDPR](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R0679):
      Art. 4(7)–(8), 5(1), 6(1)(f), 12(3), 13, 14, 17(1), 21(1), 25, 28,
      32(1); Recitals 39, 47, 49;
    - [ePrivacy Directive 2002/58/EC, consolidated](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02002L0058-20091219):
      Art. 3, Art. 6(1);
    - [European Electronic Communications Code, Directive (EU) 2018/1972](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32018L1972):
      Art. 2(4)–(5).
  - **CJEU and General Court**, from EUR-Lex:
    - [C-582/14 Breyer](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62014CJ0582)
      (19 October 2016);
    - [C-319/22 Gesamtverband Autoteile-Handel ("Scania")](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62022CJ0319)
      (9 November 2023);
    - [C-604/22 IAB Europe](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62022CJ0604)
      (7 March 2024);
    - [T-557/20 SRB v EDPS](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62020TJ0557)
      (26 April 2023), set aside on appeal by
      [C-413/23 P EDPS v SRB](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62023CJ0413)
      (4 September 2025).
  - **EDPB:**
    - [Guidelines 1/2024 on Article 6(1)(f), version 2.0](https://www.edpb.europa.eu/system/files/2026-11/edpb_guidelines_202401_legitimateinterest_v2_en.pdf).
      Version 2.0 was adopted after public consultation on 10 November 2026
      ([guideline page](https://www.edpb.europa.eu/documents/guideline/guidelines-12024-on-processing-of-personal-data-based-on-article-61f-gdpr_en)).
      Paragraph numbers below are version 2.0's.
    - [Guidelines 07/2020 on controller and processor, version 2.0](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf).
  - **CNPD:** its
    [list of CJEU case law on core concepts](https://www.cnpd.pt/legislacao/jurisprudencia-tjue/rgpd-e-dpd/conceitos/).
  - **Cloudflare:**
    - [Data Processing Addendum v6.4](https://www.cloudflare.com/cloudflare-customer-dpa/)
      (effective 3 April 2026): §2.3–2.4, §3.1, §6.2 and Annex 1;
    - [Privacy Policy](https://www.cloudflare.com/privacypolicy/)
      (effective 4 November 2025): §2 "Network Data", §6 and §8.
- **Not found or not read:**
  - **Lei 58/2019:** the DRE page renders only with JavaScript and I did not
    read the text. Nothing in this note rests on it.
  - **CNPD:** no decision or guidance on server or application logs, IP
    addresses or legitimate interest under the GDPR. Its rulings on log
    retention I could find predate the GDPR (Lei 67/98) or concern public
    bodies. The CNPD lists Breyer under "concept of personal data – IP
    address | lawfulness of processing – legitimate interest of the
    controller".
  - **CJEU:** no judgment on whether a hosting or SaaS processor may keep
    its own security logs of its customers' traffic as a separate
    controller.
- **Builds on:** [data-protection.md](data-protection.md) §2 (roles),
  [cloudflare-own-logs.md](https://github.com/Quick-Release/bnq-agent-inbox/blob/research/cloudflare-log-retention/docs/research/cloudflare-own-logs.md).

Labels: **source** means the cited text says it (quoted briefly); **inferred**
is my reasoning, and says from what. Paragraph numbers are the judgment's or
the guideline's own.

## Summary

1. **Both items are personal data, for Quick-Release too.** The envelope
   addresses are addresses, often names. For the client IP, Breyer and its
   successors turn on whether Quick-Release has means reasonably likely to
   be used to identify the person. It has its own means: our log events
   (`agent_refused`) carry the principal id under the same request id as the
   platform's invocation log, and every organization knows who runs its
   agents. The relative approach of C-413/23 P does not help, because it
   protects a recipient who cannot re-identify, and Quick-Release can (§1).
2. **Legitimate interest is available in principle.** Recital 49, Breyer
   ¶60–64 and EDPB 1/2024 §125 all accept that security and keeping a
   service running can justify processing traffic data, IP addresses
   included. It needs a documented three-step assessment, done before the
   processing. The weak step is **necessity**:
   - no Monitor reads the client IP or the envelope addresses;
   - the Monitors read the outcome and the level, and the addresses come
     along only because the platform attaches them.

   So the necessity argument rests on investigating incidents, plus "no
   less intrusive way to keep the alerts on this platform" (§2).
3. **Quick-Release can be a controller of these logs. It is not automatic,
   and it is a choice with costs.** The GDPR lets one entity be processor for
   some processing and controller for other processing (EDPB 07/2020 §27:
   an e-mail provider is controller of "traffic and billing data"). A
   processor that keeps data for its own purposes is controller of that
   processing (Art. 28(10); EDPB 07/2020 §81). The alternative is just as
   coherent: the logs are part of the service the organization instructed,
   and the processor's own Art. 32 security duty is done on the
   organization's behalf. Cloudflare takes this second view of its own
   customers' logs. It is processor of "Customer Logs", IP addresses
   included, and controller only of the "Network Data" it derives (§3).
4. **The ADR 0011 fallback removes less than the brief suggests.** A
   separate agent-API Worker with invocation logs off drops the client IP
   from Workers Logs only. Zone HTTP analytics and Security Events still
   keep the IP for 31 days, and the envelope addresses stay in the `email()`
   invocation logs (inferred from cloudflare-own-logs.md §1.6 and §5).
5. **Disclosure meets the transparency duties. Alone it meets nothing
   else.** Articles 13, 14 and 28(3)(h) are about informing. Minimisation,
   storage limitation and Art. 25 are separate duties, and EDPB 1/2024 §50
   says informing people is not enough to make processing expected. What
   makes disclosure the right tool here is Art. 25(1) ("state of the art,
   the cost of implementation"), together with the organization's own
   choice of processor (Art. 28(1)) and its essential means (EDPB 07/2020
   §40). Disclosure only works if the organization is told **before** it
   signs (§5).
6. **Three disclosure gaps today:**
   - the organization notice does not mention the agents' client IP, global
     storage, or that these copies cannot be deleted;
   - nothing discloses Cloudflare's own controller use of traffic data
     ("Network Data");
   - Email Routing analytics keeps the **subject**, which can hold special
     category data (§5).

## E1. The client IP and envelope addresses in invocation logs

### 1. Are they personal data, and for whom?

- **Indirect identification is enough, and the identifying information need
  not be in one hand.** "It is not required that all the information
  enabling the identification of the data subject must be in the hands of
  one person" (Breyer ¶43). A dynamic IP address is personal data for a
  website operator "where the latter has the legal means which enable it to
  identify the data subject with additional data which the internet service
  provider has" (¶49 and ruling 1). Identification is not reasonably likely
  only if "prohibited by law or practically impossible … so that the risk of
  identification appears in reality to be insignificant" (¶46). **source**
  ([Breyer](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62014CJ0582)).
- **Under the GDPR the test is the same.** Account is taken of "all the
  means likely reasonably to be used either by the controller … or by any
  other person" (Scania ¶45). Data that are impersonal in themselves become
  personal "as regards someone who reasonably has means enabling that datum
  to be associated with a specific person" (¶46, ¶49). **source**
  ([C-319/22](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62022CJ0319)).
- **It does not matter that the holder cannot combine the data alone.**
  A string that "may, by reasonable means, be associated with an identifier,
  such as … the IP address" is personal data, even if the holder "without
  an external contribution … can neither access the data … nor combine
  that string with other factors" (IAB Europe, ruling 1). **source**
  ([C-604/22](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62022CJ0604)).
- **The relative approach, and its limit.** The General Court held that one
  must "put oneself in [the recipient's] position" (T-557/20 ¶97). On
  appeal the Court of Justice set that judgment aside (C-413/23 P,
  operative part). It agreed that pseudonymised data are not personal "in
  all cases and for every person" (¶86): the perspective "depends … on the
  circumstances of the processing of the data in each individual case"
  (¶100). But it also held:
  - the controller, who holds the additional information, still handles
    personal data (¶76);
  - for the duty to inform, identifiability "must be assessed at the time
    of collection of the data and from the point of view of the controller"
    (¶111). **source**
    ([C-413/23 P](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62023CJ0413),
    [T-557/20](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62020TJ0557)).
- **Applied here:**
  - **Envelope addresses:** personal data on their face whenever they name a
    natural person. Senders are usually people. Inbox local parts can be
    names (facts sheet, "Data subjects"). **inferred**
  - **Client IP of agent API requests:** personal data for Quick-Release.
    1. The invocation log and our own lines share
       `$metadata.requestId`. Our `agent_refused` event logs the
       `principalId` (`src/log.ts`), and the act audit records the principal
       and key id with a time.
    2. So Quick-Release can tie an IP to a principal, and the organization
       knows who operates that principal.
    3. That is a means "likely reasonably to be used", and it involves
       neither an ISP nor an authority.

    **inferred** from Breyer ¶43–49, Scania ¶45–49 and this repo.
  - **C-413/23 P does not lift the data out of the GDPR for Quick-Release.**
    It protects a recipient that cannot re-identify; Quick-Release can.
    **inferred**
  - **For Cloudflare** the same data may or may not be personal. That does
    not matter here: Cloudflare treats Customer Logs as personal data and
    acts as processor (§3). **source** (DPA Annex 1).

### 2. Legitimate interest (Art. 6(1)(f)) applied to these logs

**What the sources say**

- **The basis:** processing "necessary for the purposes of the legitimate
  interests pursued by the controller or by a third party, except where such
  interests are overridden by the interests or fundamental rights and
  freedoms of the data subject" (Art. 6(1)(f)). **source**
  ([GDPR](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R0679)).
- **Network and information security is a named legitimate interest.**
  Processing "to the extent strictly necessary and proportionate for the
  purposes of ensuring network and information security … constitutes a
  legitimate interest of the data controller concerned". The recital names
  "preventing unauthorised access" and "stopping 'denial of service'
  attacks" (Recital 49). It lists public authorities, CERTs, CSIRTs,
  "providers of electronic communications networks and services and …
  providers of security technologies and services". That list does not
  limit Art. 6(1)(f) itself. **source** (Recital 49); "does not limit" is
  **inferred** from EDPB 1/2024 §125, which applies it to controllers
  generally.
- **Keeping a service running is a legitimate interest too.** An online
  service provider "may also have a legitimate interest in ensuring … the
  continued functioning of those websites" (Breyer ¶60). A national law
  that rules this out without a balancing test is precluded (¶62–64,
  ruling 2). **source**.
- **The EDPB's three conditions:**
  1. a legitimate interest that is "lawful, clearly articulated and present
     and effective";
  2. necessity;
  3. a balancing test.

  They are cumulative. Controllers should "assess and document" them, and
  "this assessment should be done before carrying out the relevant
  processing operations" (executive summary). Security processing "can, in
  principle, be based on Article 6(1)(f)", citing Breyer, Recital 49 and
  NIS2 Recital 121. But "the objective of security cannot justify an
  excessive processing of personal data" (§125–126). **source**
  ([EDPB 1/2024 v2](https://www.edpb.europa.eu/system/files/2026-11/edpb_guidelines_202401_legitimateinterest_v2_en.pdf)).
- **Necessity is strict.**
  - "Necessary" "does not cover simply what is useful" (§25).
  - "If there are reasonable, just as effective, but less intrusive
    alternatives, the processing may not be considered to be 'necessary'"
    (§26).
  - It is read together with minimisation, "only in so far as is strictly
    necessary" (§26, citing Meta v Bundeskartellamt).

  **source**.
- **Reasonable expectations:**
  - "The fact that certain types of personal data are commonly processed in
    a given sector does not necessarily mean that the data subject can
    reasonably expect such processing" (§49).
  - "The mere fulfilment of the information obligations … is not sufficient
    in itself" (§50). Recital 47 makes expectations part of the test.

  **source**.
- **Transparency is part of using this basis.**
  - The notice must name Art. 6(1)(f) and "the specific legitimate
    interest(s) pursued" (§65; Art. 13(1)(d), 14(2)(b)).
  - It is best practice to say the balancing test is available on request
    (§66).

  **source**.
- **Right to object:**
  - Under Art. 21(1) the data subject may object at any time. The controller
    must then stop "unless the controller demonstrates compelling legitimate
    grounds" (Art. 21(1); EDPB §69).
  - Erasure follows an objection when there are "no overriding legitimate
    grounds" (Art. 17(1)(c)).
  - The controller answers within one month, extendable by two (Art. 12(3)).

  **source**.
- **Storage limitation and default:**
  - Data are kept "for no longer than is necessary" (Art. 5(1)(e)).
  - "By default" only necessary data are processed, as to "the period of
    their storage" (Art. 25(2)).
  - Art. 25(1) weighs "the state of the art, the cost of implementation".

  **source**.

**Applied to these logs**

| Step | For the position | Against it, or weak |
| --- | --- | --- |
| Interest | Security (unauthorised access to agent credentials, abuse of the agent API) and operations (detecting failed `email()` and provisioning invocations, #57). Recital 49, Breyer ¶60, EDPB §125. **inferred** | Must be "present and effective": name the incidents the logs are for. The brief says only "security and operations". **inferred** from EDPB executive summary |
| Necessity of the invocation log | On this platform it is the only record of a failure outside our code (#57), and the only denominator for `email-failures` and `provisioning-failures`. Turning it off silences both (cloudflare-own-logs.md §1.6). So no less intrusive means keeps the alerts "just as effectively". **inferred** | — |
| Necessity of the IP and addresses in it | Investigating an incident: which client used a leaked token, which mail a failure concerned. **inferred** | No Monitor reads them (`alerts.ts` reads `$workers.outcome`, `level` and the entrypoint). They are there because the platform attaches them, not because we chose them. EDPB §25: "simply useful" is not necessary. For the agent API a less intrusive alternative exists: the separate Worker of ADR 0011. **inferred** |
| Retention (7 days) | Short. It is the platform's minimum, so nothing shorter can be chosen. Art. 25(1) weighs state of the art and cost. **inferred** | We set no period of our own. 7 days is longer than any alert window (15 m to 45 m), so it must be justified by investigation time. **inferred** |
| Balancing: impact | Metadata only. No subject, body or search text in Workers Logs (#86). Only operators can read them. No further use. **inferred** | Stored worldwide, and cannot be deleted. The data subjects (mail senders) have no relationship with Quick-Release. **inferred** |
| Balancing: expectations | Mail servers logging envelope data and web services logging client IPs is widely expected. **inferred** | EDPB §49: common practice does not settle expectations. A sender's expectations come from mailing an organization, not from Quick-Release. **inferred** |
| Objection and erasure | An objection's one-month answer period is longer than the 7 days, so a person's existing entries have expired before an answer is due. **inferred** from Art. 12(3) | New mail from an objector is logged again, because there is no per-sender filter. Quick-Release would have to show "compelling legitimate grounds" (Art. 21(1)) or turn invocation logs off. **inferred** |

**Other legal bases.** EDPB 1/2024 §127 notes that Art. 6(1)(c) may apply in a
security context where a law imposes the duty, for example on NIS2
entities. Whether Quick-Release is a NIS2 entity was not researched.
**source** for §127; the rest **not researched**.

**One framework not researched.** If the service were a "publicly available
electronic communications service", Art. 6(1) of the ePrivacy Directive
would govern its traffic data. That data "must be erased or made anonymous
when it is no longer needed for the purpose of the transmission"
([2002/58/EC Art. 6(1)](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02002L0058-20091219)).
An "interpersonal communications service" is one "normally provided for
remuneration that enables direct interpersonal and interactive exchange of
information … between a finite number of persons"
([EECC Art. 2(5)](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32018L1972)).
An inbox that only receives mail for agents, sold to business
organizations, is probably not "publicly available" or "interactive". I did
not check this, and it is a question for counsel. **source** for the
definitions; the classification is **not researched**.

### 3. Can Quick-Release, as processor, be controller of these logs?

**What the sources say**

- **Controller and processor are defined by role.** A controller "determines
  the purposes and means of the processing"; a processor "processes
  personal data on behalf of the controller" (Art. 4(7)–(8)). **source**.
- **A processor that sets its own purposes is controller of that processing.**
  "If a processor infringes this Regulation by determining the purposes and
  means of processing, the processor shall be considered to be a controller
  in respect of that processing" (Art. 28(10)). EDPB 07/2020 §81: "the
  processor may not carry out processing for its own purpose(s)"; if it does,
  it "will be considered a controller in respect of that processing and may
  be subject to sanctions". The same in §117. **source**
  ([EDPB 07/2020](https://edpb.europa.eu/system/files/documents/2023-10/EDPB_guidelines_202007_controllerprocessor_final_en.pdf)).
- **One entity can hold both roles over related data.** For an e-mail
  service: "The provider of such services will normally be considered a
  controller in respect of the processing of personal data that is necessary
  for the operation of the service as such (e.g., traffic and billing
  data)." It is not controller of "the personal data contained in the
  message itself" (EDPB 07/2020, example "Telecom operators", §27). The CNPD
  requires an entity that is both to keep "dois registos diferenciados"
  (cited in [data-protection.md](data-protection.md) §2). **source**.
- **Essential means belong to the controller:** "the type of personal data
  … the duration of the processing … the categories of recipients … the
  categories of data subjects". By contrast, "the choice for a particular
  type of hard- or software or the detailed security measures … may be left
  to the processor" (EDPB 07/2020 §40). **source**.
- **A processor has its own security duty.** "The controller and the
  processor shall implement appropriate technical and organisational
  measures to ensure a level of security appropriate to the risk"
  (Art. 32(1)). **source**.
- **Cloudflare's own allocation:**
  - The DPA "applies where Cloudflare processes Personal Data as a Processor
    (or sub-Processor …)". The customer is "the Controller (or a Processor
    processing Personal Data on behalf of a third-party Controller)" (§2.3).
  - Annex 1 lists, among the personal data processed as processor, "Any
    Personal Data processed in Customer Logs, such as IP addresses".
    "Customer Logs" are "logs of End Users' interactions with Customer's
    Internet Properties and the Service that are made available to Customer
    via the Service dashboard".
  - The Privacy Policy (§6): "Cloudflare is a data controller for the
    personal information collected … with the following exceptions:
    Cloudflare is a data processor of Customer Logs". Separately, Cloudflare
    "collects and stores Network Data … derived by Cloudflare from server,
    network or traffic data … including information required to help
    Cloudflare identify, analyze, mitigate, prevent, and block malicious
    activities" (§2). Network Data is not among the processor exceptions.
  - The SCCs follow the customer's role. Module Two applies where the
    customer is a controller, Module Three where it is a processor (DPA
    §6.2(i)).

  **source** ([DPA](https://www.cloudflare.com/cloudflare-customer-dpa/),
  [Privacy Policy](https://www.cloudflare.com/privacypolicy/)).

**What follows**

- **The Cloudflare DPA does not decide Quick-Release's role.** It accepts
  Quick-Release as controller or as processor for the same Customer Logs.
  Workers Logs, Email Routing analytics, zone analytics and Security Events
  are all shown in our dashboard, so all fall under "Customer Logs".
  Cloudflare is our processor for them either way. **inferred** from DPA
  §2.3 and Annex 1.
- **Quick-Release can be controller of these logs.** It would be controller
  of the processing it decides for its own purpose: securing and operating
  its platform across every organization. That is the EDPB's §27 pattern.
  It is then not an Art. 28(10) breach, provided:
  - the purpose is Quick-Release's own;
  - it has its own lawful basis (§2 above);
  - the DPA tells the organization, so that the copy is not processing
    "beyond instructions".

  **inferred** from Art. 28(10), EDPB 07/2020 §27, §81 and §117.
- **Or the logs stay the organization's data.** The logs then serve the
  service the organization instructed, including its security, which the
  processor owes under Art. 32(1). The essential means (which data, how
  long) are then fixed in the DPA annex as the organization's instruction.
  This is how Cloudflare treats the same kind of logs for its own customers.
  **inferred** from Art. 32(1), EDPB 07/2020 §40, and Cloudflare's DPA.
- **The two can be split along purpose lines:**
  - the client IP of agent API requests (who used which credential) as
    Quick-Release's security data;
  - the envelope addresses of mail as the organization's data.

  The two purposes are distinct, but the stores are one: both sit in the
  same Workers Logs. **inferred**

### Options for E1

| Option | What it means | What it changes |
| --- | --- | --- |
| **A. Position as written:** Quick-Release is controller of the invocation logs (IP and envelope addresses), under Art. 6(1)(f) | Brief A3 and E1 as they stand | A written legitimate interest assessment for these logs, done before launch (EDPB exec. summary), stating the incident-investigation need. Quick-Release's controller Art. 30 record lists them (#89). Quick-Release needs its own privacy notice, naming 6(1)(f) and the interest (Art. 13(1)(d)/14(2)(b)). Senders never meet Quick-Release, so Art. 14 applies: notice within one month or the Art. 14(5)(b) disproportionate-effort route with "making the information publicly available". Quick-Release answers objections and access requests for these logs itself. A DPA clause tells organizations Quick-Release keeps these as controller. SCC Module Two applies to this data. |
| **B. Processor data:** the logs are the organization's, kept under its instruction in the DPA annex | Quick-Release keeps no data as its own controller here | No Quick-Release legitimate interest assessment for these logs. The organization's basis and its privacy notice cover them (naming processors as recipients, Art. 13(1)(e)). The DPA annex fixes "invocation logs: IP, envelope addresses, 7 days, global, no delete" as instructed processing. Quick-Release may not use them for its own cross-tenant purposes (e.g. blocking an abusive IP for every organization) without becoming controller of that use. Brief A3 shrinks to the in-memory IP block list and abuse handling. |
| **C. Split** | IP of agent API requests: Quick-Release's controller data (A). Envelope addresses of mail: the organization's (B) | Both sets of changes, each smaller. The legitimate interest assessment covers only API clients, who are the organization's agent operators, a closer relationship than mail senders. Documents must say which field belongs to which role, although they share one store. |
| **D. Remove the API IP** | ADR 0011 fallback: separate agent-API Worker with invocation logs off, probe first (cloudflare-own-logs.md open question 1) | A design change before go-live. It removes the IP from Workers Logs only. Zone HTTP analytics and Security Events still keep it 31 days (E2). The envelope addresses stay in `email()` invocation logs. So D alone does not make "no IP or address at Cloudflare" true. It shortens the IP's stay in one store and has to be combined with A, B or C for the rest. |

## E2. Is disclosing the stores we can't turn off enough?

The stores, from cloudflare-own-logs.md §4, §5 and §7. None of them can be
configured on our plan.

| Store | Personal data | Retention |
| --- | --- | --- |
| Email Routing analytics | Sender, recipient, **subject**, message id, auth results | 31 days |
| Zone HTTP analytics | Client IP and path of sampled agent API requests | 31 days |
| Security Events | IP, path and query of requests a security rule acted on or flagged | 31 days |
| Workers Issues occurrences | Request details of failed invocations | 7 days |

One more, not in the brief: **Cloudflare's own Network Data**, which
Cloudflare derives from the same traffic as a controller (Privacy Policy
§2, §6; above). **source**; that it reaches our traffic is **inferred**,
since the policy covers Cloudflare's whole network.

### What the sources say

- **Disclosure is how the GDPR's information duties are met:**
  - **Art. 13 and 14** require naming the recipients and "the period for
    which the personal data will be stored". Under Art. 14 that means
    "within a reasonable period … at the latest within one month". Art.
    14(5)(b) allows public notice instead where individual notice "would
    involve a disproportionate effort".
  - **Art. 28(3)(h):** the processor "makes available to the controller all
    information necessary to demonstrate compliance".

  **source**.
- **Disclosure does not discharge the other principles.**
  - Data must be "limited to what is necessary" (Art. 5(1)(c)) and kept "no
    longer than is necessary" (Art. 5(1)(e)), by design and by default
    (Art. 25).
  - EDPB 1/2024 §50: "the mere fulfilment of the information obligations
    set out in Articles 12, 13 and 14 GDPR is not sufficient in itself" for
    expectations.
  - Art. 25(1) does take into account "the state of the art, the cost of
    implementation" when choosing measures.

  **source**.
- **The organization picks the processor and its essential means.**
  - The controller "shall use only processors providing sufficient
    guarantees" (Art. 28(1)).
  - Duration and data types are essential means, the controller's to decide
    (EDPB 07/2020 §40).
  - The choice of "hard- or software" may be left to the processor (§40).

  **source**.
- **When to inform.** The duty is owed "at the time of collection … and from
  the point of view of the controller" (C-413/23 P ¶111). The information
  must come before the processing, not after (¶112). **source**.
- **Special categories in content.** Cloudflare's DPA Annex 1 anticipates
  that customers' content "may include special categories of data" and
  covers it with its Annex 2 security measures. **source**. A subject line
  can carry such data ("Re: your test results"). **inferred**

### What follows

- **Disclosure is the only tool the law leaves for these stores.** The
  platform offers no switch, so minimisation and storage limitation cannot
  be met by configuration. The remaining Art. 25(1) question is whether a
  provider without these copies, or Cloudflare's Enterprise add-ons, is a
  reasonable cost. The add-ons localise data but do not shorten it
  (cloudflare-own-logs.md §4–5). **inferred**
- **Who must be told:**
  - **Under option B**, the organization, in the DPA annex. It is the
    organization's notice to data subjects that names Cloudflare and the
    31 days. **inferred** from Art. 13(1)(e), 28(3)(h).
  - **Where Quick-Release is controller (options A and C)**, Quick-Release
    must also tell the data subjects, in its own notice. **inferred**
- **What the organization is told today**
  ([organization-notice.md](../handover/organization-notice.md), "What
  erasure does not reach"): "the service's logs and mail-routing records,
  which hold sender and recipient addresses (the routing records also the
  subject) and expire on their own within 31 days". It does not mention:
  - the agents' client IP;
  - that the copies are stored worldwide;
  - that they cannot be deleted before they expire;
  - Cloudflare's controller-side Network Data. **source** (the notice);
    gaps **inferred**.
- **Overlap with brief C2** (erasure cannot reach Workers Logs and Email
  Routing analytics). E2 is the same disclosure seen from the transparency
  side. One answer serves both. **inferred**

### Options for E2

| Option | What it changes |
| --- | --- |
| **1. Disclose, as #86 decided** | Facts sheet "The platform's own copies" and the DPA annex list all four stores with fields, period, location and "no delete". The organization notice adds the client IP, global storage and no delete. No design change. |
| **2. Disclose, plus Cloudflare's Network Data** | As 1, plus one line that Cloudflare uses traffic data for its own security purposes as an independent controller, with a link to its policy. No design change. |
| **3. Disclose, plus reduce what can be reduced** | As 1 or 2. Also check that no custom security rule on the agent API host flags normal requests, so Security Events stay near empty. Whether managed rules on our plan can be kept off that host is **not researched**. Issues occurrences could go with `issues.enabled: false`, but that loses the only alert `skeleton` keeps (ADR 0011). |
| **4. Change provider or plan** | Enterprise Customer Metadata Boundary keeps these in the EU but not shorter. Another mail edge or host is a large design change. Changes brief D1 more than E2. |

## Open for the grilling

1. **Role for the invocation logs:** A (Quick-Release controller of all), B
   (organization's data), or C (split: API client IP ours, envelope addresses
   theirs)? This also settles brief A3's scope.
2. **If A or C:** who writes the legitimate interest assessment before
   launch, and does it state the incident-investigation need concretely
   enough to pass necessity (no Monitor reads the IP or addresses)?
3. **If A or C:** does Quick-Release publish its own privacy notice (Art. 14
   via public notice under 14(5)(b)), and how does it answer an Art. 21
   objection to logs it cannot filter or delete?
4. **Option D (separate agent-API Worker):** keep it as counsel's fallback
   only, now that it is clear it leaves the IP in zone HTTP analytics and
   Security Events and the addresses in `email()` logs?
5. **E2:** disclose all four stores (option 1), and also add Cloudflare's
   Network Data (option 2)? Look into keeping Security Events empty
   (option 3)?
6. **Organization notice:** add the client IP, worldwide storage and "cannot
   be deleted" before it goes out with the DPA (#88)?
7. **Subject lines in Email Routing analytics:** is a disclosure enough,
   given that subjects can hold special category data?
8. **For counsel after launch:** whether the service is a "publicly
   available electronic communications service" (ePrivacy Art. 6 traffic
   data), and whether Quick-Release falls under NIS2 (Art. 6(1)(c) instead
   of (f)). Neither was researched here.
