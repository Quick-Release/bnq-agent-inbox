/**
 * The Art. 13/14 template (#142) is the wording an organization adapts for
 * its own privacy notice, to tell senders and the people named in mail that
 * software agents read it. DPA Clause S3 promises it, so the DPA and the
 * organization notice must link it, and what it says about transfers and
 * Cloudflare's logs must be what the organization notice says.
 */
import { describe, expect, it } from "vitest";
import dpa from "../docs/handover/dpa.md?raw";
import dpaPt from "../docs/handover/dpa.pt.md?raw";
import sheet from "../docs/data-protection/processing-facts-sheet.md?raw";
import notice from "../docs/handover/organization-notice.md?raw";
import noticePt from "../docs/handover/organization-notice.pt.md?raw";
import template from "../docs/handover/privacy-notice-template.md?raw";
import templatePt from "../docs/handover/privacy-notice-template.pt.md?raw";

/** The paragraph of the DPA that starts with Clause S3's bold heading. */
const clauseS3 = (text: string) => {
  const at = text.indexOf("**S3.");
  if (at < 0) throw new Error("no Clause S3");
  return text.slice(at, text.indexOf("\n\n", at));
};

/** The wording the organization adapts: everything below the first rule, on one line. */
const body = (text: string) => {
  const at = text.indexOf("\n---\n");
  if (at < 0) throw new Error("no rule before the template wording");
  return text.slice(at + 5).replace(/\s+/g, " ");
};

/** Each "<n> days" (or "<n> dias") in the text, as a number of days. */
const days = (text: string) => [...text.matchAll(/\b(\d+) (?:days?|dias?)\b/g)].map(([, n]) => Number(n));

/** Every number in the text, as written, sorted. */
const numbers = (text: string) => [...text.matchAll(/\d+/g)].map(([n]) => n).sort();

/** How many fill-in placeholders: an opening square bracket not starting a Markdown link. */
const placeholders = (text: string) => [...text.matchAll(/\[(?![^\]]*\]\()/g)].length;

describe("the Art. 13/14 template", () => {
  const en = body(template);
  const pt = body(templatePt);

  it("names only periods the facts sheet states", () => {
    const known = new Set(days(sheet.replace(/\s+/g, " ")));
    expect(days(en).length).toBeGreaterThan(0);
    expect(days(en).filter((d) => !known.has(d))).toEqual([]);
  });

  it("carries the same numbers in Portuguese as in English", () => {
    expect(numbers(pt)).toEqual(numbers(en));
  });

  it("has the same placeholders to fill in, in both languages", () => {
    expect(placeholders(en)).toBeGreaterThan(0);
    expect(placeholders(pt)).toBe(placeholders(en));
  });

  it.each([
    ["says where data is stored and processed, as the notice does", /stored in the EU; they may be processed outside the EEA, including in the USA/, /conservados na UE; podem ser tratados fora do EEE, incluindo nos EUA/],
    ["names the transfer basis in the notice's order", /Data Privacy Framework.*Standard Contractual Clauses/, /Quadro de Privacidade de Dados.*cláusulas contratuais-tipo/],
    ["gives Cloudflare's log periods, worldwide and undeletable", /7 days, stored anywhere in the world.*31 days.*cannot be deleted early/, /7 dias, em qualquer parte do mundo.*31 dias.*não podem ser apagadas antes/],
    ["names the subject line and warns about it", /subject for 31 days.*sensitive details.*out of the subject/, /assunto durante 31 dias.*dados sensíveis.*no assunto/],
    ["discloses Cloudflare's own use of traffic data", /traffic data.*as a controller/, /dados de tráfego.*como responsável pelo tratamento/],
    ["says software agents read the mail", /read by our software agents/, /lido pelos nossos agentes de software/],
    ["names the processor and the sub-processor", /GETQUICK, our processor.*Cloudflare, Inc\., its sub-processor/, /GETQUICK, nossa subcontratante.*Cloudflare, Inc\., sua subcontratante ulterior/],
    ["names the supervisory authority", /CNPD/, /CNPD/],
  ])("%s", (_, english, portuguese) => {
    expect(en).toMatch(english);
    expect(pt).toMatch(portuguese);
  });

  it("gives Cloudflare's logs the periods the organization notice gives them", () => {
    // Workers Logs (envelope sender and recipient) 7 days worldwide; Email Routing analytics (with the subject) 31 days.
    expect(body(notice)).toMatch(/envelope sender and recipient\*\*\. Kept 7 days, stored anywhere in the world/);
    expect(body(notice)).toMatch(/Email Routing analytics:\*\* the sender, recipient, \*\*subject\*\*.* for 31 days/);
  });

  it("never names Quick-Release as a party", () => {
    expect(en + pt).not.toMatch(/Quick-Release/);
  });

  it.each([
    ["DPA Clause S3", clauseS3(dpa), "privacy-notice-template.md"],
    ["DPA Clause S3 (PT)", clauseS3(dpaPt), "privacy-notice-template.pt.md"],
    ["organization notice", notice, "privacy-notice-template.md"],
    ["organization notice (PT)", noticePt, "privacy-notice-template.pt.md"],
  ])("is linked from the %s", (_, text, file) => {
    expect(text).toContain(`](${file})`);
  });
});
