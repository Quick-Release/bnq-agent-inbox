# Notice of a change to our sub-processors

The email every organization receives when Cloudflare adds or replaces one of
its sub-processors (DPA Clause 7.7(a) and S4). Text accepted by the
co-founders in [#120](https://github.com/Quick-Release/bnq-agent-inbox/issues/120);
the [sub-processor watch](../../.github/workflows/subprocessor-watch.yml)
(#138, [ADR 0010](../adr/0010-data-protection-retention-and-erasure.md))
pre-fills both languages on the issue it opens, so this page is the template
and the rules, not the usual way to write one. The watch's code
(`scripts/subprocessor-watch.ts`) holds the same text, and
`test/subprocessor-watch.test.ts` fails if the two differ. If the Data
Privacy Framework stops covering Cloudflare, Inc., the notice is its
[DPF variant](dpf-notice.md).

## When it is sent

- **What is sent:** an addition or a replacement on either of Cloudflare's
  lists ([Cloudflare services](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/),
  [professional services](https://www.cloudflare.com/gdpr/subprocessors/professional-services/)):
  a new sub-processor, or a new task or location for an existing one, with no
  judgement on whether we use that service. A removal is recorded on its
  issue and **never sent**.
- **Who:** every organization, to its Annex I contact person, from an
  address outside `bnq.pt` (as in the breach runbook). One email per
  sub-processor, the English and the Portuguese text in the same email.
- **Objections:** by reply, with reasons. We raise each with Cloudflare.

## The dates

Every date counts from **Cloudflare's notice** (the feed item's `pubDate`),
never from when we noticed it, so a late detection shortens only our slack:

| Date | Rule |
|---|---|
| Pass on to every organization | notice + 2 days |
| Organizations' objections (`objectBy`) | min(send date + 7 days, notice + 9 days) |
| Our objection to Cloudflare | notice + 10 days |
| Earliest start (`earliestStart`) | notice + 30 days; an objector's data is deleted before this |

The issue fills in `objectBy` for a notice sent the day the change is
detected. **Sending on a later day, recompute it** in both languages. For a
change seen only on the list pages (no feed item yet), the issue counts from
detection and says so: look for Cloudflare's email or feed item, and recount
from its date if it is earlier.

## Template

`{task}` and `{location}` are Cloudflare's own words from its list (English in
both languages); a Cloudflare affiliate has no task on the list and reads
"(Cloudflare affiliate)". Dates are `YYYY-MM-DD`. `{link}` is the feed item's
link when it has one, otherwise Cloudflare's list page the change is on.

### English

**Subject:** Change to our sub-processors: {name} (object by {objectBy})

Cloudflare, Inc., our sub-processor for the agent inbox, has told us it will add **{name}** as a sub-processor: {task}, in {location}. It may start from **{earliestStart}**.

Under Clause 7.7 of our data processing agreement you may object by **{objectBy}**. Reply to this email with your reasons. If you object, we raise it with Cloudflare. If it can't be resolved, you may end the service without penalty. We then return your mail if you ask, and delete your data before {name} starts.

If you don't object, nothing changes for you. Cloudflare's notice: {link}

### Português

**Assunto:** Alteração aos nossos subcontratantes: {nome} (oposição até {data})

A Cloudflare, Inc., nosso subcontratante para a caixa de correio de agentes, informou-nos de que vai recorrer a **{nome}** como subcontratante ulterior: {tarefa}, em {localização}. Pode começar a partir de **{início}**.

Nos termos da Cláusula 7.7 do nosso contrato de tratamento de dados, pode opor-se até **{data}**. Responda a este e-mail indicando os seus motivos. Se se opuser, levamos a oposição à Cloudflare. Se não for possível resolvê-la, pode pôr termo ao serviço sem penalização. Nesse caso, devolvemos o seu correio, se o pedir, e apagamos os seus dados antes de {nome} começar.

Se não se opuser, nada muda para si. Aviso da Cloudflare: {ligação}

## After sending

- Record each objection on the issue (who, when, the reasons in short).
- Raise every objection with Cloudflare by notice + 10 days.
- If one is not resolved before the earliest start: pause that organization
  and run the [offboarding runbook](../runbooks/offboarding.md), finished
  before the new sub-processor starts (DPA S4(c), S6).
