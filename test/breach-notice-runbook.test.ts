/**
 * The breach-notice runbook (#145) carries out #119: either co-founder
 * declares and notifies alone, the 48 hours run from *established*, notices
 * follow DPA Annex III and Clause 9.2 in English and Portuguese, and the
 * Provider's own data has a second track to the CNPD within 72 hours.
 */
import { describe, expect, it } from "vitest";
import controllerRecord from "../docs/data-protection/art30-controller-record.md?raw";
import processorRecord from "../docs/data-protection/art30-processor-record.md?raw";
import dpa from "../docs/handover/dpa.md?raw";
import runbook from "../docs/runbooks/breach-notice.md?raw";
import { section as rawSection } from "./markdown-helpers.ts";

/** A section on one line, so a phrase may cross a line break. */
const section = (text: string, heading: string) => rawSection(text, heading).replace(/\s+/g, " ");

/** The DPA Annex III paragraph that sets the breach notice's time, channel and content. */
const annexIII = (() => {
  const start = dpa.indexOf("**Other elements of a personal data breach notice (Clause 9.2)**");
  const end = dpa.indexOf("**For transfers to (sub-)processors", start);
  if (start < 0 || end < 0) throw new Error("no breach-notice paragraph in DPA Annex III");
  return dpa.slice(start, end).replace(/\s+/g, " ");
})();

describe("the clock", () => {
  const clock = section(runbook, "## The clock");

  it("starts the 48 hours at established, not at the first alert", () => {
    expect(clock).toMatch(/\*\*Detected\*\*/);
    expect(clock).toMatch(/\*\*Established\*\*/);
    expect(clock).toContain("48 hours");
    expect(clock).toMatch(/reasonable certainty/);
  });

  it("treats anything still unclear 24 hours after detection as a breach", () => {
    expect(clock).toMatch(/still unclear 24 hours after/);
  });

  it("counts Cloudflare's notice as detected, without starting the clock at Cloudflare's own time", () => {
    expect(clock).toMatch(/Cloudflare's notice.*counts as \*detected\*/);
    expect(clock).toMatch(/Cloudflare's own incident time is (logged|recorded)/);
  });
});

describe("the people and the channel", () => {
  it("lets either co-founder declare and send alone, with an incident lead who hands over explicitly", () => {
    const who = section(runbook, "## Who does what");
    expect(who).toMatch(/Either co-founder declares and sends alone/);
    expect(who).toMatch(/no second sign-off/);
    expect(who).toMatch(/incident lead/);
    expect(who).toMatch(/Handover is explicit/);
  });

  it("reads ALERT_EMAIL and Cloudflare's notice mailbox every day, and has absences announced ahead", () => {
    const watching = section(runbook, "## Watching: the daily read");
    expect(watching).toMatch(/Every day, weekends included/);
    expect(watching).toContain("`ALERT_EMAIL`");
    expect(watching).toMatch(/Cloudflare's security notices/);
    expect(watching).toMatch(/Absences are announced ahead/);
  });

  it("mails the Annex I breach contact from outside bnq.pt and phones after 24 hours without acknowledgement, as Annex III says", () => {
    const channel = section(runbook, "### Channel");
    expect(channel).toMatch(/breach contact.*Annex I/);
    expect(channel).toMatch(/outside `bnq\.pt`/);
    expect(channel).toMatch(/No acknowledgement within 24 hours: the incident lead phones the breach contact/);
  });

  it("keeps the times the DPA's Annex III promises", () => {
    expect(annexIII).toMatch(/within \*\*48 hours\*\*/);
    expect(annexIII).toMatch(/still unclear 24 hours after the incident is detected/);
    expect(annexIII).toMatch(/no acknowledgement within 24 hours, the Provider phones the breach contact/);
    expect(section(runbook, "## The clock")).toMatch(/The \*\*48 hours\*\*/);
  });

  it("sends one notice per organization about its own data only, and all when in doubt", () => {
    const scope = section(runbook, "### Scope: one notice per organization");
    expect(scope).toMatch(/One notice per affected organization/);
    expect(scope).toMatch(/never names another organization/);
    expect(scope).toMatch(/When in doubt, all/);
  });
});

describe("the templates", () => {
  const languages = [
    ["English", ["What happened", "Data concerned", "Likely consequences", "Measures", "Contact point", "Next update"]],
    ["Português (europeu)", ["O que aconteceu", "Dados em causa", "Consequências prováveis", "Medidas", "Ponto de contacto", "Próxima atualização"]],
  ] as const;

  it.each(languages)("gives the first notice the Clause 9.2 minimum in %s", (language, items) => {
    const notice = section(rawSection(runbook, "### First notice"), `#### ${language}`);
    for (const item of items) expect(notice).toContain(`**${item}:**`);
    expect(notice).toMatch(/inboxes|caixas/);
    expect(notice).toMatch(/messages|mensagens/);
    expect(notice).toMatch(/senders|remetentes/);
    expect(notice).toMatch(/Article 33|artigo 33\.º/);
    expect(notice).toMatch(/Article 34|artigo 34\.º/);
  });

  it.each(languages)("has an update with a next-update time and a closing notice in %s", (language) => {
    const update = section(rawSection(runbook, "### Update"), `#### ${language}`);
    expect(update).toMatch(/\*\*(Next update|Próxima atualização):\*\*/);
    expect(section(rawSection(runbook, "### Closing notice"), `#### ${language}`)).toMatch(/Closing notice|Notificação de encerramento/);
  });
});

describe("the Provider's own data", () => {
  const trackB = section(runbook, "## Track B: the Provider's own data");

  it("notifies the CNPD within 72 hours unless unlikely to result in a risk, and the people affected if the risk is high", () => {
    expect(trackB).toMatch(/CNPD, within 72 hours of established/);
    expect(trackB).toMatch(/unless the breach is unlikely to result in a risk/);
    expect(trackB).toMatch(/if the risk is high\*\* \(Art\. 34\)/);
  });

  it("covers the processing the controller record lists", () => {
    for (const id of ["T01", "T02", "T03", "T04", "T05", "T06"]) expect(trackB).toContain(`(${id})`);
  });
});

describe("the breach log", () => {
  const log = section(runbook, "## The breach log");

  it("logs every incident assessed, privately, with the fields the controller record's T03 names", () => {
    expect(log).toMatch(/every security incident assessed/);
    expect(log).toMatch(/never in this repository/);
    for (const field of ["Detected", "Established", "Facts", "Decision and why", "Organizations notified", "Follow-ups"])
      expect(log).toContain(`| ${field} |`);
    expect(section(controllerRecord, "## 4. Processing (tratamentos)")).toMatch(
      /\| T03 \|.*detected and established times, decision and reason, who was notified, when and with what, follow-ups/,
    );
  });

  it("keeps entries as long as the controller record's T03 says", () => {
    expect(log).toContain("the term of the DPA the entry concerns plus 5 years");
    expect(section(controllerRecord, "## 4. Processing (tratamentos)")).toMatch(/The term of the DPA the entry concerns plus 5 years/);
  });
});

describe("the rehearsal", () => {
  it("scripts a tabletop run from detection to a sent notice and a log entry, and records whether it was run", () => {
    const script = section(runbook, "## Tabletop rehearsal");
    expect(script).toMatch(/detection to a sent notice and a log entry/);
    expect(script).toMatch(/\| 1 \|.*Cloudflare/);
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
