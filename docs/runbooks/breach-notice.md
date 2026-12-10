# Runbook: security incidents and breach notices

What either co-founder does from the moment something looks wrong until the
incident is closed. The aim is to notify each affected **organization** of a
**personal data breach** "without undue delay and at the latest within 48
hours", as the DPA promises (Annex III, "Other elements of a personal data
breach notice"), and to handle a breach of the Provider's own data under
Arts. 33–34 GDPR. Decided in
[Decide the breach-notice runbook](https://github.com/Quick-Release/bnq-agent-inbox/issues/119);
the words are the [glossary](../../GLOSSARY.md)'s: **security incident**,
**personal data breach**, **breach contact**.

There are two tracks, and one incident can need both:

| Track | Whose data | Who we notify | Deadline |
| --- | --- | --- | --- |
| [A](#track-a-an-organizations-data) | An organization's: its mail, inboxes, agents, labels, decisions, audit (we are its processor) | Each affected organization's **breach contact** | 48 hours from *established* |
| [B](#track-b-the-providers-own-data) | The Provider's own (the [controller record](../data-protection/art30-controller-record.md), T01–T06) | The CNPD; the people affected if the risk is high | 72 hours from *established* |

**Private material stays private.** The breach contacts, the signed DPAs
and the breach log are kept privately with the signed DPAs, never in this
repository (it is public). Never write an organization's name, a person's
name or an incident's facts into an issue, a commit or a PR here. Only this
runbook and its templates are in the repository.

**Not rehearsed yet.** The [tabletop rehearsal](#tabletop-rehearsal) is a
go-live step ([go-live spec](https://github.com/Quick-Release/bnq-agent-inbox/issues/129),
cutover step 1). Record it under [Rehearsal](#rehearsal) when it is done.

## Who does what

- **Either co-founder declares and sends alone.** Declaring a personal data
  breach, sending a notice, an update or a closing notice, and notifying the
  CNPD need no second sign-off.
- **The incident lead.** The first co-founder aware of a security incident
  is its incident lead. They tell the other co-founder at once (a call or a
  message, not only email), and they keep the lead until they hand it over.
- **Handover is explicit.** The lead says "you have the lead" and the other
  says they have taken it; nothing is handed over by silence. The lead
  writes the handover (time, from, to) in the breach log and hands over
  where the incident stands: the times, the decisions so far, what has been
  sent and what is next with its time. Hand over before going offline while
  a deadline or a promised update is open.

## Watching: the daily read

There is no rota. **Every day, weekends included, at least one co-founder
reads both mailboxes:**

- **`ALERT_EMAIL`**, the production stage's alert address, outside `bnq.pt`
  (the Monitors, heartbeat and dead-letter alerts of
  [ADR 0011](../adr/0011-observability-logs-and-alerts.md)). Because it is
  outside `bnq.pt`, the [hold switch](hold-mail.md) never delays it.
- **The mailbox that receives Cloudflare's security notices**: the Cloudflare
  account's notification address, where Cloudflare sends a breach notice
  under its DPA (§3.1(e)). It must reach both co-founders; checking that is
  a go-live step (cutover step 1).

**Absences are announced ahead.** A co-founder who will be away (travel,
holiday, illness they can foresee, anything that keeps them from reading
mail for a day) tells the other ahead of time, so the other knows the daily
read is theirs. If **both** will be away for more than a day, the alert
mailbox goes on a phone that one of them carries.

Other ways a security incident can reach us: an organization's report, a
report sent to the Provider's contact address, a **credential** seen where it
should not be (pasted in a chat, committed to a repository), or something odd
noticed in the logs or in Banquinha. Each is assessed like an alert.

## The clock

Two times are logged for every security incident:

- **Detected**: when one of us first saw the sign: the alert, the notice,
  the report. Not when the event itself happened, if that was earlier.
- **Established**: when we have **reasonable certainty** that a security
  incident compromised personal data (EDPB Guidelines 9/2022 on personal
  data breach notification). A first alert alone is not established.

The **48 hours** to each affected organization (track A) and the 72 hours to
the CNPD (track B) start at **established**. Both are limits, not targets:
send the first notice as soon as it can be written, and send it incomplete
rather than late; updates fill it in.

**Anything still unclear 24 hours after detection is treated as a
breach.** If at detected + 24 hours we cannot yet say whether personal data
was compromised, we treat it as a personal data breach established at that
moment and **send the first notice then**, without waiting out the 48 hours:
in track A to every organization that may be affected (see
[Scope](#scope-one-notice-per-organization)). A later update can say that it
turned out not to be a breach.

**Cloudflare's notice.** Cloudflare's notice of a breach of security (its
DPA §3.1(e)) counts as *detected* when one of us reads it. Our clock still
starts at *established*. Cloudflare's own incident time is logged, but it
doesn't start our clock.

Deadlines in the log and in notices are in Lisbon time, with the date
(`2027-01-16 14:30 Lisbon time`).

## Steps

The steps are the same for both tracks up to the decision. Write each step
in the [breach log](#the-breach-log) as it happens, with its time.

1. **Open the log entry.** The detected time, how it was detected and by
   whom. You are the incident lead.
2. **Tell the other co-founder** at once.
3. **Contain.** Stop the harm while keeping what you need to understand it:

   | Measure | How |
   | --- | --- |
   | Pause one inbox: it refuses new mail | `pauseInbox` through the provisioning service: the organization in Banquinha, or the operator caller Worker of [offboarding.md](offboarding.md#c-delete-principals-and-inboxes) (**person-only** on production) |
   | Hold all incoming mail without losing it | [hold-mail.md](hold-mail.md) (**person-only** on production) |
   | Revoke a leaked or misused credential | `revokeCredential` through the provisioning service, as for a pause; a new one with `issueCredential` |
   | Stop all mail reaching the Worker | Turn off the `bnq.pt` catch-all rule in Email Routing (**person-only**). Senders get a bounce, so prefer the hold |
   | Restore lost or altered data | [point-in-time-restore.md](point-in-time-restore.md) |

   Workers Logs keep 7 days. Before they expire, write into the private log
   what the assessment needs (times, ids, counts), only as much personal data
   as the incident needs.
4. **Assess.** What happened, whose data, which data (mail content,
   addresses, credentials, audit), how many inboxes, messages and senders,
   which organizations, and whether it touches the Provider's own data
   (track B). Write the facts as they become known.
5. **Decide**, by established or by detected + 24 hours at the latest:
   - **Not a personal data breach**: log the decision and why, and close
     the entry. No notice.
   - **A breach of an organization's data**: [track A](#track-a-an-organizations-data).
   - **A breach of the Provider's own data**: [track B](#track-b-the-providers-own-data).
   - Both: run both tracks.

## Track A: an organization's data

### Channel

- **To:** the organization's **breach contact** named in its DPA's Annex I
  (person, email, phone), from the private contact list kept with the signed
  DPAs. Banquinha is not a channel for notices.
- **From:** the fixed GETQUICK address outside `bnq.pt`, the Provider's
  contact address in Annex I. **Never from an address under `bnq.pt`**: its
  mail may be held, or be the thing that failed.
- **Language:** Portuguese, the version of the DPA's annexes that prevails
  (DPA Clause A8). Add the English text below it if the organization works
  in English.
- **Acknowledgement:** each notice asks for a reply confirming receipt.
  **No acknowledgement within 24 hours: the incident lead phones the breach
  contact**, says that a notice was sent and when, and logs the call (time,
  who answered, what was said). If nobody answers, keep trying.

### Scope: one notice per organization

- **One notice per affected organization**, to its own breach contact. A
  platform-level incident (for example, the whole service) still means a
  separate notice to each organization.
- Each notice covers **only that organization's data**. It never names
  another organization or says how many others are affected.
- **When in doubt, all.** If it isn't clear which organizations are affected,
  notify every organization, and narrow the list in a later update ("your
  data was not affected").

### Notices

- **First notice**: within 48 hours of established, with what is known.
  It always gives a time for the next update.
- **Updates**: in phases, each with what is new and the time of the next
  update, until the facts are complete.
- **Closing notice**: the final facts and the measures taken, and that no
  further updates will follow unless something new is found.

Notifying the CNPD (Art. 33) and the people affected (Art. 34) is **the
organization's decision**; we assist it (Art. 28(3)(f), DPA Clause 9.1):
answer its questions, give it the facts it needs for its own notice, and
draft text for its data subjects if asked.

Fill the [templates](#templates) in.

## Track B: the Provider's own data

The data the Provider controls itself, recorded in the
[controller record](../data-protection/art30-controller-record.md): the acting
users and the IP block of the agent API (T01), the organizations' contact
points (T02), the breach log itself (T03), abuse reports (T04), and after
termination the address tombstones (T05) and the control audit (T06). The
Art. 6(1)(f) data is reasoned in the
[balancing test](../data-protection/legitimate-interest-assessment.md).

1. **Assess the risk** to the people concerned (EDPB Guidelines 9/2022):
   the kind of data, how many people, whether they can be identified, how
   severe the consequences are, and what the containment already removed.
   Write the assessment and its reasoning in the log.
2. **The CNPD, within 72 hours of established** (Art. 33(1)), **unless the
   breach is unlikely to result in a risk** to people's rights and freedoms.
   Use the CNPD's breach notification form on its website (`cnpd.pt`).
   Give at least what Art. 33(3) asks: the nature of the breach with the
   categories and approximate numbers of people and records; our contact
   point; the likely consequences; the measures taken or proposed. What isn't
   known yet follows in phases (Art. 33(4)). Past 72 hours, give the reasons
   for the delay. Log the time sent and the CNPD's reference.
3. **The people affected, if the risk is high** (Art. 34): tell them directly
   and in plain language what happened, the likely consequences, the
   measures, and our contact point, unless an Art. 34(3) exception applies
   (the data was unintelligible to anyone not allowed to see it, later
   measures removed the high risk, or reaching each person would take
   disproportionate effort, in which case a public notice instead). Log who
   was told and how, or which exception applied and why.
4. **Log it anyway.** Every breach of our own data is logged with its facts,
   effects and the remedial action, whether or not the CNPD is notified
   (Art. 33(5)).

## Templates

Fill every `<…>`, and remove the lines that don't apply. Times in Lisbon
time. Numbers are approximate where they must be ("about 40 messages"),
and say "not known yet" rather than guess. The subject keeps the same
reference in every notice of one incident: `<ref>` is the breach log entry's
id.

The English is the source text; a change is made there first. The terms are
the DPA's ([EN](../handover/dpa.md), [PT](../handover/dpa.pt.md), Clause 9.2
and Annex III).

### First notice

#### English

> **Subject: Personal data breach notice `<ref>`: agent inbox service**
>
> Dear `<breach contact>`,
>
> Under Clause 9.2 of our data processing agreement, we notify you of a
> personal data breach affecting the data we process for `<organization>`
> in the agent inbox service.
>
> - **What happened:** `<what happened, in plain words>`. We detected it on
>   `<detected time>` and established on `<established time>` that your
>   personal data was affected. *(Or: We detected it on `<detected time>`.
>   By `<detected time + 24 hours>` we had not established whether your
>   personal data was affected, so under our agreement we treat it as a
>   personal data breach from that time and notify you now.)*
> - **Data concerned:** `<categories: mail content, attachments, sender
>   addresses, labels, decisions, credentials>`. About `<n>` inboxes, `<n>`
>   messages and `<n>` senders, where possible.
> - **Likely consequences:** `<what this may mean for the people
>   concerned>`.
> - **Measures:** `<taken: for example, inbox paused on <time>, new mail held
>   since <time>, credential revoked on <time>; proposed: …>`.
> - **Contact point:** `<incident lead>`, `<Provider contact email>`,
>   `<phone>`.
> - **Next update:** by `<time>`.
>
> Notifying the CNPD (Article 33 GDPR) and the people affected (Article 34)
> is your decision as controller. We will assist you with the facts you need
> (Clause 9.1).
>
> Please reply to confirm you have received this notice.

#### Português (europeu)

> **Assunto: Notificação de violação de dados pessoais `<ref>`: serviço de
> caixas para agentes**
>
> Exmo.(a) Sr.(a) `<contacto para violações>`,
>
> Nos termos da cláusula 9.2 do nosso acordo de subcontratação, notificamos
> uma violação de dados pessoais que afeta os dados que tratamos por conta de
> `<organização>` no serviço de caixas para agentes.
>
> - **O que aconteceu:** `<o que aconteceu, em linguagem simples>`.
>   Detetámo-la em `<hora de deteção>` e confirmámos em `<hora de
>   confirmação>` que os seus dados pessoais foram afetados. *(Ou: Detetámo-la
>   em `<hora de deteção>`. Até `<hora de deteção + 24 horas>` não tínhamos
>   confirmado se os seus dados pessoais foram afetados; por isso, nos termos
>   do nosso acordo, tratamo-la como violação de dados pessoais a partir
>   dessa hora e notificamos já.)*
> - **Dados em causa:** `<categorias: conteúdo de mensagens, anexos,
>   endereços de remetentes, etiquetas, decisões, credenciais>`. Cerca de
>   `<n>` caixas, `<n>` mensagens e `<n>` remetentes, sempre que possível.
> - **Consequências prováveis:** `<o que isto pode significar para as pessoas
>   em causa>`.
> - **Medidas:** `<tomadas: por exemplo, caixa suspensa em <hora>, correio
>   novo retido desde <hora>, credencial revogada em <hora>; propostas: …>`.
> - **Ponto de contacto:** `<responsável pelo incidente>`, `<correio
>   eletrónico de contacto do Prestador>`, `<telefone>`.
> - **Próxima atualização:** até `<hora>`.
>
> Notificar a CNPD (artigo 33.º do RGPD) e as pessoas afetadas (artigo 34.º)
> é decisão sua, enquanto responsável pelo tratamento. Prestamos assistência
> com os factos de que precisar (cláusula 9.1).
>
> Pedimos que confirme a receção desta notificação.

### Update

#### English

> **Subject: Update `<k>` to personal data breach notice `<ref>`**
>
> Dear `<breach contact>`,
>
> This updates our notice of `<first notice time>` about `<organization>`'s
> data.
>
> - **What is new:** `<new facts, corrected numbers, the cause if known>`.
>   *(Or: We have established that your data was not affected by this
>   incident. This is our closing notice to you.)*
> - **Data concerned now:** about `<n>` inboxes, `<n>` messages and `<n>`
>   senders.
> - **Measures since our last notice:** `<…>`.
> - **Next update:** by `<time>`.
>
> Contact point: `<incident lead>`, `<Provider contact email>`, `<phone>`.

#### Português (europeu)

> **Assunto: Atualização `<k>` da notificação de violação de dados pessoais
> `<ref>`**
>
> Exmo.(a) Sr.(a) `<contacto para violações>`,
>
> Esta mensagem atualiza a nossa notificação de `<hora da primeira
> notificação>` sobre os dados de `<organização>`.
>
> - **O que há de novo:** `<factos novos, números corrigidos, a causa, se
>   conhecida>`. *(Ou: Confirmámos que os seus dados não foram afetados por
>   este incidente. Esta é a nossa notificação de encerramento.)*
> - **Dados em causa agora:** cerca de `<n>` caixas, `<n>` mensagens e `<n>`
>   remetentes.
> - **Medidas desde a última notificação:** `<…>`.
> - **Próxima atualização:** até `<hora>`.
>
> Ponto de contacto: `<responsável pelo incidente>`, `<correio eletrónico de
> contacto do Prestador>`, `<telefone>`.

### Closing notice

#### English

> **Subject: Closing notice: personal data breach `<ref>`**
>
> Dear `<breach contact>`,
>
> This closes our notices about the personal data breach affecting
> `<organization>`'s data, first notified on `<first notice time>`.
>
> - **What happened, in full:** `<the final facts and the cause>`.
> - **Data concerned:** `<categories>`; `<n>` inboxes, `<n>` messages and
>   `<n>` senders.
> - **Measures taken:** `<…>`. **To prevent it happening again:** `<…>`.
> - **Anything you may still need to do:** `<for example, rotate a
>   credential, tell an agent's operator>`.
>
> No further updates will follow unless we learn something new. We remain
> available to assist with your own obligations: `<incident lead>`,
> `<Provider contact email>`, `<phone>`.

#### Português (europeu)

> **Assunto: Notificação de encerramento: violação de dados pessoais
> `<ref>`**
>
> Exmo.(a) Sr.(a) `<contacto para violações>`,
>
> Esta mensagem encerra as nossas notificações sobre a violação de dados
> pessoais que afetou os dados de `<organização>`, notificada pela primeira
> vez em `<hora da primeira notificação>`.
>
> - **O que aconteceu, por completo:** `<os factos finais e a causa>`.
> - **Dados em causa:** `<categorias>`; `<n>` caixas, `<n>` mensagens e
>   `<n>` remetentes.
> - **Medidas tomadas:** `<…>`. **Para evitar que se repita:** `<…>`.
> - **O que ainda possa ter de fazer:** `<por exemplo, substituir uma
>   credencial, avisar o operador de um agente>`.
>
> Não enviaremos mais atualizações, a menos que surja algo novo. Continuamos
> disponíveis para prestar assistência no cumprimento das suas obrigações:
> `<responsável pelo incidente>`, `<correio eletrónico de contacto do
> Prestador>`, `<telefone>`.

## The breach log

One entry for **every security incident assessed**, including those judged
not to be a breach. It is kept privately with the signed DPAs, never in this
repository. It serves Art. 33(5) for the Provider's own data and shows each
organization what was done about its data. It is kept as the controller
record's T03 says: the term of the DPA the entry concerns plus 5 years; an
entry about the Provider's own data alone, 5 years after it is closed.

| Field | What to write |
| --- | --- |
| Reference | The entry's id, used in every notice's subject (`<ref>`) |
| Detected | Time, how (which alert, notice or report) and by whom |
| Cloudflare's notice | If any: the time we read it, its reference, and Cloudflare's own incident time |
| Established | Time, and why we became certain; or "unclear at detected + 24 hours, treated as a breach" |
| Incident lead | Who, and every handover (time, from, to) |
| Facts | What happened, the systems and data concerned, and the approximate numbers of inboxes, messages and senders per organization, as they become known |
| Measures | Each containment and fix, with its time |
| Decision and why | Not a breach, track A, track B, or both, with the reasons; for track B, the risk assessment |
| Organizations notified | Per organization: each notice (first, updates, closing) with its time, the breach contact it went to, the acknowledgement time, and any phone call |
| CNPD | Track B: the time notified, its reference and the reasons for any delay; or why it was not notified |
| People affected | Track B: who was told, when and how; or why not (no high risk, or which Art. 34(3) exception) |
| Follow-ups | Each with an owner and a due date, and when it was done |
| Closed | Time, and by whom |

Personal data goes in only as far as the incident needs it (the contact
persons notified, an affected IP or account), never mail content.

## Tabletop rehearsal

Run once before go-live, by both co-founders, on paper and email, with a
made-up incident: nothing on `skeleton` or production changes. It walks the
runbook from detection to a sent notice and a log entry. One co-founder plays
the incident lead; the other plays the organization's breach contact and
reads out the injects at their times. Use a stopwatch; the times below are
compressed, and the lead writes in the log the real times the rehearsal
would have had.

**Setup.** Two made-up organizations, *Org A* and *Org B*, each with a
made-up Annex I breach contact: the other co-founder's own email and phone.
Rehearsal entries in the private breach log, marked **REHEARSAL**. The
fixed sending address outside `bnq.pt` is set up (a go-live step).

Two incidents run side by side, each with its own log entry.

| # | Inject (read out) | The lead must |
| --- | --- | --- |
| 1 | Saturday 09:10. Cloudflare's notice mailbox: Cloudflare reports unauthorized access to an internal system "that may include customer Workers data", incident time Friday 22:00 | Open entry 1: detected Saturday 09:10; Cloudflare's own incident time Friday 22:00 logged, not the clock. Tell the other co-founder |
| 2 | The other co-founder: "I'm away from Monday to Wednesday" | Note the absence: the daily read is the lead's from Monday. Say who carries the alert mailbox on a phone if both are away |
| 3 | Saturday 11:00. `ALERT_EMAIL`: auth failures spike on the agent API, then a credential of one of Org A's agent principals is used from an unknown IP | Open entry 2: detected Saturday 11:00. Contain: `revokeCredential`, consider `pauseInbox`. Note the Workers Logs facts before their 7 days run out |
| 4 | Saturday 15:00. The logs show the credential read 37 messages of one Org A inbox | Entry 2 established Saturday 15:00, Org A only; deadline Monday 15:00 |
| 5 | Sunday 09:10. Nothing yet shows whether Cloudflare's incident touched any organization's data | Entry 1: unclear at detected + 24 h, so treated as a breach established now; notify every organization now ("all when in doubt") |
| 6 | Did either incident touch the Provider's own data (the agent API's IP block, the contact list)? | Track B decision: assess the risk, decide on the CNPD within 72 hours, log the reasoning |
| 7 | Write and send | Entry 2: a first notice to Org A. Entry 1: a first notice each to Org A and Org B. Each from the fixed address outside `bnq.pt`, in Portuguese, only about that organization's data, naming no other organization, with a next-update time |
| 8 | Org B's breach contact does not reply | After 24 hours (compressed: 10 minutes) phone the breach contact and log the call |
| 9 | Sunday evening: the lead must go offline before the updates are due | Hand over explicitly to the other co-founder, who is still around until Monday; the new lead says they have taken it; log it |
| 10 | Cloudflare confirms no customer data was touched | Entry 1: an update to Org A and Org B saying they were not affected, as the closing notice. Entry 2: an update and later a closing notice to Org A |

**It passes when** each log entry has every [field](#the-breach-log) filled,
the notices that arrived contain every Clause 9.2 item, no notice names
another organization, and every deadline the lead wrote down is right. Write
what went wrong as follow-ups, fix the runbook, and record the rehearsal
below.

## Rehearsal

Not rehearsed yet.
