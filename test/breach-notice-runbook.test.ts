/**
 * The breach-notice runbook (#145) carries out #119: either co-founder
 * declares and notifies alone, the 48 hours run from *established*, notices
 * follow DPA Annex III and Clause 9.2 in English and Portuguese, and the
 * Provider's own data has a second track to the CNPD within 72 hours.
 */
import { describe, expect, it } from "vitest";
import controllerRecord from "../docs/data-protection/art30-controller-record.md?raw";
import processorRecord from "../docs/data-protection/art30-processor-record.md?raw";
import factsSheet from "../docs/data-protection/processing-facts-sheet.md?raw";
import dpa from "../docs/handover/dpa.md?raw";
import dpaPt from "../docs/handover/dpa.pt.md?raw";
import runbook from "../docs/runbooks/breach-notice.md?raw";
import { flatSection as section, section as rawSection } from "./markdown-helpers.ts";

/** The text from one bold paragraph lead to the next, on one line. */
const paragraph = (text: string, from: string, to: string) => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`no paragraph ${from}`);
  return text.slice(start, end).replace(/\s+/g, " ");
};

/** DPA Annex III's paragraph on the breach notice's time, channel and content. */
const annexIII = paragraph(dpa, "**Other elements of a personal data breach notice (Clause 9.2)**", "**For transfers to");
const annexIIIPt = paragraph(dpaPt, "**Outros elementos de uma notificação de violação de dados pessoais", "**Para transferências");

/** One template in one language, without its quote marks, on one line. */
const template = (kind: string, language: string) =>
  rawSection(rawSection(runbook, `### ${kind}`), `#### ${language}`)
    .replace(/^> ?/gm, "")
    .replace(/\s+/g, " ");

const clock = section(runbook, "## The clock");
const channel = section(runbook, "### Channel");
const scope = section(runbook, "### Scope: one notice per organization");
const processing = section(controllerRecord, "## 4. Processing (tratamentos)");

describe("the runbook keeps what DPA Annex III promises", () => {
  it.each([
    ["48 hours from becoming aware", /within \*\*48 hours\*\*/, clock, /The \*\*48 hours\*\* to each affected organization .* start at \*\*established\*\*/],
    ["unclear after 24 hours is a breach", /still unclear 24 hours after the incident is detected/, clock, /still unclear 24 hours after detection is treated as a breach/],
    ["email to the breach contact", /By email to the organization's breach contact \(Annex I\)/, channel, /\*\*To:\*\* the organization's \*\*breach contact\*\* named in its DPA's Annex I/],
    ["a phone call after 24 hours", /no acknowledgement within 24 hours, the Provider phones the breach contact/, channel, /No acknowledgement within 24 hours: the incident lead phones the breach contact/],
    ["only its own data, all when in doubt", /never names other organizations.*all are notified/, scope, /never names another organization.*When in doubt, all/],
  ])("%s", (_, promise, runbookSection, rule) => {
    expect(annexIII).toMatch(promise);
    expect(runbookSection).toMatch(rule);
  });

  it("sends from outside bnq.pt, as the DPA's notices clause says", () => {
    expect(dpa.replace(/\s+/g, " ")).toMatch(/never from an address under `bnq\.pt`/);
    expect(channel).toMatch(/\*\*Never from an address under `bnq\.pt`\*\*/);
  });
});

describe("the clock", () => {
  it("starts the 48 hours at established, at reasonable certainty, not at the first alert", () => {
    expect(clock).toMatch(/\*\*Detected\*\*/);
    expect(clock).toMatch(/\*\*Established\*\*: when we have \*\*reasonable certainty\*\*/);
    expect(clock).toMatch(/A first alert alone is not established/);
  });

  it("sends the first notice at detected + 24 hours when it is still unclear", () => {
    expect(clock).toMatch(/\*\*send the first notice then\*\*/);
  });

  it("counts Cloudflare's notice as detected, and the facts sheet says the same", () => {
    expect(clock).toMatch(/Cloudflare's notice.*counts as \*detected\*/);
    expect(clock).toMatch(/Cloudflare's own incident time is logged, but it doesn't start our clock/);
    const facts = section(factsSheet, "## Breach notice");
    expect(facts).toMatch(/counts as a \*detected\* security incident/);
    expect(facts).not.toMatch(/our clock starts when its notice reaches us/);
  });
});

describe("the people", () => {
  it("lets either co-founder declare and send alone, with an incident lead who hands over explicitly", () => {
    const who = section(runbook, "## Who does what");
    expect(who).toMatch(/Either co-founder declares and sends alone/);
    expect(who).toMatch(/no second sign-off/);
    expect(who).toMatch(/The first co-founder aware .* is its incident lead/);
    expect(who).toMatch(/Handover is explicit/);
  });

  it("reads ALERT_EMAIL and Cloudflare's notice mailbox every day, and has absences announced ahead", () => {
    const watching = section(runbook, "## Watching: the daily read");
    expect(watching).toMatch(/Every day, weekends included, at least one co-founder reads both mailboxes/);
    expect(watching).toContain("`ALERT_EMAIL`");
    expect(watching).toMatch(/Cloudflare's security notices/);
    expect(watching).toMatch(/Absences are announced ahead/);
    expect(watching).toMatch(/both\*\* will be away for more than a day, the alert mailbox goes on a phone/);
  });

  it("sends one notice per affected organization", () => {
    expect(scope).toMatch(/One notice per affected organization/);
  });
});

describe("the templates", () => {
  const languages = [
    {
      language: "English",
      items: ["What happened", "Data concerned", "Likely consequences", "Measures", "Contact point", "Next update"],
      times: ["`<detected time>`", "`<established time>`", "`<detected time + 24 hours>`"],
      counts: /`<n>` inboxes, `<n>` messages and `<n>` senders, where possible/,
      decision: /Notifying the CNPD \(Article 33 GDPR\) and the people affected \(Article 34\) is your decision/,
      receipt: /Please reply to confirm you have received this notice/,
      closing: /No further updates will follow/,
    },
    {
      language: "Português (europeu)",
      items: ["O que aconteceu", "Dados em causa", "Consequências prováveis", "Medidas", "Ponto de contacto", "Próxima atualização"],
      times: ["`<hora de deteção>`", "`<hora de confirmação>`", "`<hora de deteção + 24 horas>`"],
      counts: /`<n>` caixas, `<n>` mensagens e `<n>` remetentes, sempre que possível/,
      decision: /Notificar a CNPD \(artigo 33\.º do RGPD\) e as pessoas afetadas \(artigo 34\.º\) é decisão sua/,
      receipt: /Pedimos que confirme a receção desta notificação/,
      closing: /Não enviaremos mais atualizações/,
    },
  ];

  it.each(languages)("gives the first notice the Clause 9.2 minimum in $language", ({ language, items, times, counts, decision, receipt }) => {
    const notice = template("First notice", language);
    for (const item of items) expect(notice).toContain(`**${item}:**`);
    for (const time of times) expect(notice).toContain(time);
    expect(notice).toMatch(counts);
    expect(notice).toMatch(decision);
    expect(notice).toMatch(receipt);
  });

  it.each(languages)("has phased updates with a next-update time, and a closing notice, in $language", ({ language, items, closing }) => {
    expect(template("Update", language)).toContain(`**${items[5]}:**`);
    expect(template("Closing notice", language)).toMatch(closing);
  });

  it("uses the DPA's Portuguese terms", () => {
    for (const term of ["contacto para violações", "violação de dados pessoais", "confirmado", "caixas"]) expect(annexIIIPt).toContain(term);
    const pt = template("First notice", "Português (europeu)");
    expect(pt).toContain("`<contacto para violações>`");
    expect(pt).toContain("violação de dados pessoais");
    expect(pt).toContain("acordo de subcontratação");
    expect(pt).toMatch(/confirmámos/);
  });
});

describe("the Provider's own data", () => {
  const trackB = section(runbook, "## Track B: the Provider's own data");

  it("notifies the CNPD within 72 hours unless unlikely to result in a risk, and the people affected if the risk is high", () => {
    expect(trackB).toMatch(/\*\*The CNPD, within 72 hours of established\*\* \(Art\. 33\(1\)\), \*\*unless the breach is unlikely to result in a risk\*\*/);
    expect(trackB).toMatch(/\*\*The people affected, if the risk is high\*\* \(Art\. 34\)/);
  });

  it("covers every processing the controller record lists", () => {
    const ids = processing.match(/\| T\d\d \|/g)?.map((cell) => cell.slice(2, 5)) ?? [];
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(trackB).toContain(`(${id})`);
  });
});

describe("the breach log", () => {
  const log = section(runbook, "## The breach log");

  it("logs every incident assessed, privately", () => {
    expect(log).toMatch(/One entry for \*\*every security incident assessed\*\*, including those judged not to be a breach/);
    expect(log).toMatch(/never in this repository/);
  });

  it("has a field for everything the controller record's T03 says the log holds", () => {
    const t03 = processing.match(/\| T03 \|[^|]*\|[^|]*\|/)?.[0] ?? "";
    for (const [inRecord, field] of [
      ["What happened", "Facts"],
      ["detected and established times", "Detected"],
      ["detected and established times", "Established"],
      ["decision and reason", "Decision and why"],
      ["who was notified, when and with what", "Organizations notified"],
      ["follow-ups", "Follow-ups"],
    ]) {
      expect(t03).toContain(inRecord);
      expect(log).toContain(`| ${field} |`);
    }
    for (const field of ["Reference", "Cloudflare's notice", "Incident lead", "Measures", "CNPD", "People affected", "Closed"])
      expect(log).toContain(`| ${field} |`);
  });

  it("keeps entries as long as the controller record's T03 says", () => {
    expect(processing).toMatch(/The term of the DPA the entry concerns plus 5 years/);
    expect(log).toContain("the term of the DPA the entry concerns plus 5 years");
  });
});

describe("the rehearsal", () => {
  it("scripts a tabletop run from detection to a sent notice and a log entry, and records whether it was run", () => {
    const script = section(runbook, "## Tabletop rehearsal");
    expect(script).toMatch(/from detection to a sent notice and a log entry/);
    expect(script).toMatch(/\| 1 \| .*Cloudflare's notice mailbox/);
    expect(script).toMatch(/It passes when/);
    expect(section(runbook, "## Rehearsal")).toMatch(/Not rehearsed yet|Rehearsed on/);
  });
});

describe("the Art. 30 records", () => {
  it("link the runbook from their incident-response measures", () => {
    expect(section(controllerRecord, "## 6. Security measures (medidas de segurança)")).toMatch(/\| M04 \|.*\(\.\.\/runbooks\/breach-notice\.md\)/);
    expect(section(processorRecord, "## 6. Security measures (medidas de segurança)")).toMatch(/\| M10 \|.*\(\.\.\/runbooks\/breach-notice\.md\)/);
  });
});
