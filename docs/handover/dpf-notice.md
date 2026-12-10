# Notice of a change to the DPF transfer basis

The email every organization receives if the EU–US Data Privacy Framework
stops covering our transfers to Cloudflare, Inc. (DPA S5(c)): the
Commission's adequacy decision is suspended or annulled, or Cloudflare, Inc.'s
certification lapses. The DPF variant of the
[sub-processor notice](subprocessor-notice.md), text accepted by the
co-founders in [#120](https://github.com/Quick-Release/bnq-agent-inbox/issues/120)
(decisions in [#114](https://github.com/Quick-Release/bnq-agent-inbox/issues/114)).
These events can't be polled, so the
[sub-processor watch](../../.github/workflows/subprocessor-watch.yml) opens a
"DPF check (<month>)" issue on the 1st of each month with the four items to
check by hand and this text (#139, [ADR 0010](../adr/0010-data-protection-retention-and-erasure.md)).
The watch's code (`scripts/subprocessor-watch.ts`) holds the same text, and
`test/subprocessor-watch.test.ts` fails if the two differ, or if the English
body drifts from #120's accepted text (#170). The Portuguese and both
subject lines await a co-founder's acceptance in
[#171](https://github.com/Quick-Release/bnq-agent-inbox/issues/171).

## When it is sent

- **What starts the clock:** the day we become aware (on a DPF check, or from
  any other source) that the DPF decision was suspended or annulled, or that
  Cloudflare, Inc.'s DPF List entry lapsed. Note that day on the DPF check
  issue.
- **Deadline:** without undue delay, and within **10 working days** of that
  day (DPA S5(c)).
- **Who:** every organization, to its Annex I contact person, from an address
  outside `bnq.pt`, the English and the Portuguese text in the same email (as
  for a sub-processor change).
- **After sending:** organizations may pause their inboxes or terminate
  without penalty (S5(d), then S6). Once the Standard Contractual Clauses are
  the actual basis, write the transfer impact assessment (Clause 14 of those
  clauses, S5(e)) and send it by the date the notice gives.

## Template

Keep the one alternative in `{…/…/…}` that happened and delete the others.
`{date}` (PT `{data}`) is the day the event took effect; `{assessmentBy}`
(PT `{data da avaliação}`) is the date we promise the transfer impact
assessment; #120's accepted text called both `{date}`. Dates are
`YYYY-MM-DD`.

### English

**Subject:** Change to the basis of our transfers to the USA

The EU–US Data Privacy Framework {was suspended / was annulled by the CJEU in C-703/25 P / no longer covers Cloudflare, Inc.} on {date}. Transfers to Cloudflare, Inc. now rely on the Standard Contractual Clauses (Module Three), which its DPA applies automatically. You may suspend the transfers or end the service without penalty; tell us by replying. We are preparing the transfer impact assessment and will send it by {assessmentBy}.

### Português

**Assunto:** Alteração ao fundamento das nossas transferências para os EUA

O Quadro de Privacidade de Dados UE-EUA {foi suspenso / foi anulado pelo TJUE no processo C-703/25 P / deixou de abranger a Cloudflare, Inc.} em {data}. As transferências para a Cloudflare, Inc. passam a assentar nas cláusulas contratuais-tipo (Módulo Três), que o acordo de tratamento de dados da Cloudflare aplica automaticamente. Pode suspender as transferências ou pôr termo ao serviço sem penalização; diga-nos respondendo a este e-mail. Estamos a preparar a avaliação de impacto da transferência e enviá-la-emos até {data da avaliação}.
