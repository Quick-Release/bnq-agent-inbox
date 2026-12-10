/**
 * The DPIA input pack (#143) gives an organization the facts it needs for its
 * own data protection impact assessment, which CNPD Regulamento n.º 1/2018
 * item 9 likely requires. It is built from the processing facts sheet, so its
 * periods must be the sheet's; it flags subject lines in Email Routing
 * analytics; it says it is input, not a DPIA; and the organization notice and
 * the DPA must link it.
 */
import { describe, expect, it } from "vitest";
import dpa from "../docs/handover/dpa.md?raw";
import dpaPt from "../docs/handover/dpa.pt.md?raw";
import pack from "../docs/handover/dpia-input-pack.md?raw";
import packPt from "../docs/handover/dpia-input-pack.pt.md?raw";
import notice from "../docs/handover/organization-notice.md?raw";
import noticePt from "../docs/handover/organization-notice.pt.md?raw";
import sheet from "../docs/data-protection/processing-facts-sheet.md?raw";

/** The text the organization receives: everything below the first rule, on one line. */
const body = (text: string) => {
  const at = text.indexOf("\n---\n");
  if (at < 0) throw new Error("no rule before the pack itself");
  return text.slice(at + 5).replace(/\s+/g, " ");
};

/** The section of a Markdown text from a heading to the next heading of its level or higher. */
const section = (text: string, heading: string) => {
  const at = text.indexOf(`\n${heading}\n`);
  if (at < 0) throw new Error(`no heading ${heading}`);
  const level = heading.match(/^#+/)?.[0].length ?? 2;
  const next = text.slice(at + heading.length + 2).search(new RegExp(`\\n#{1,${level}} `));
  return next < 0 ? text.slice(at) : text.slice(at, at + heading.length + 2 + next);
};

/** Each English duration, as "<n> <unit>" with the unit singular: "30 day", "48 hour". */
const periods = (text: string) =>
  [...text.replace(/(\d),(\d{3})\b/g, "$1$2").matchAll(/\b(\d+) (second|minute|hour|day|week|month|year)s?\b/g)].map(([, n, unit]) => `${n} ${unit}`);

/** Every number in the text, thousands separators dropped, sorted. */
const numbers = (text: string) =>
  [...text.matchAll(/\d[\d,.]*\d|\d/g)].map(([n]) => n.replace(/[,.](?=\d{3}\b)/g, "")).sort();

/** How many level-2 and level-3 headings the pack itself has. */
const headings = (text: string) => {
  const at = text.indexOf("\n---\n");
  if (at < 0) throw new Error("no rule before the pack itself");
  return text.slice(at).match(/^#{2,3} /gm)?.length ?? 0;
};

describe("the DPIA input pack", () => {
  const en = body(pack);
  const pt = body(packPt);

  it("names only periods the facts sheet states", () => {
    const known = new Set(periods(sheet.replace(/\s+/g, " ")));
    expect(periods(en).length).toBeGreaterThan(0);
    expect(periods(en).filter((period) => !known.has(period))).toEqual([]);
  });

  it("gives every period our config sets", () => {
    const configTable = section(sheet, "## Periods set by our config").replace(/\s+/g, " ");
    const missing = [...new Set(periods(configTable))].filter((period) => !periods(en).includes(period));
    expect(missing).toEqual([]);
  });

  it("carries the same numbers in Portuguese as in English", () => {
    expect(numbers(pt)).toEqual(numbers(en));
  });

  it("has the same sections in both languages", () => {
    expect(headings(pack)).toBeGreaterThan(0);
    expect(headings(packPt)).toBe(headings(pack));
  });

  it.each([
    ["data subjects", /## Data subjects/, /## Titulares dos dados/],
    ["data", /## The data/, /## Os dados/],
    ["flows", /## How data flows/, /## Como circulam os dados/],
    ["periods", /## How long data is kept/, /## Prazos de conservação/],
    ["recipients", /## Recipients/, /## Destinatários/],
    ["transfers", /## Transfers/, /## Transferências/],
    ["security measures", /## Security measures as built/, /## Medidas de segurança tal como construídas/],
  ])("covers the %s", (_, english, portuguese) => {
    expect(en).toMatch(english);
    expect(pt).toMatch(portuguese);
  });

  it.each([
    ["names the CNPD list item", /Regulamento n\.º 1\/2018 \(item 9\)/, /Regulamento n\.º 1\/2018 \(ponto 9\)/],
    ["says it is input, not a DPIA", /This pack is not a DPIA/, /Este conjunto não é uma AIPD/],
    ["flags subject lines in Email Routing analytics as possibly special category", /Email Routing analytics.*subject.*special categor/, /análise do Email Routing.*assunto.*categorias especiais/],
    ["says where data is stored and processed", /stored in the EU; they may be processed outside the EEA, including in the USA/, /conservados na UE; podem ser tratados fora do EEE, incluindo nos EUA/],
    ["names the transfer basis in order", /Data Privacy Framework.*Standard Contractual Clauses/, /Quadro de Privacidade de Dados.*cláusulas contratuais-tipo/],
    ["discloses the logs and the stores", /Workers Logs.*Email Routing analytics.*HTTP analytics.*Security Events.*Workers Issues.*Network Data/, /Workers Logs.*Email Routing.*[Aa]nálise HTTP.*Security Events.*Workers Issues.*Network Data/],
    ["names the Provider and its sub-processor", /GETQUICK.*Cloudflare, Inc\./, /GETQUICK.*Cloudflare, Inc\./],
  ])("%s", (_, english, portuguese) => {
    expect(en).toMatch(english);
    expect(pt).toMatch(portuguese);
  });

  it("never names Quick-Release as a party", () => {
    expect(en + pt).not.toMatch(/Quick-Release/);
  });

  it.each([
    ["organization notice", notice, "dpia-input-pack.md"],
    ["organization notice (PT)", noticePt, "dpia-input-pack.pt.md"],
    ["DPA", dpa, "dpia-input-pack.md"],
    ["DPA (PT)", dpaPt, "dpia-input-pack.pt.md"],
    ["facts sheet", sheet, "../handover/dpia-input-pack.md"],
  ])("is linked from the %s", (_, text, file) => {
    expect(text).toContain(`](${file})`);
  });
});
