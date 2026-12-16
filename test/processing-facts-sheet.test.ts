/**
 * The processing facts sheet (ADR 0010, #73) is what the lawyer writes the
 * Art. 28 DPA annex and the Art. 30 records from, so its periods must stay
 * true to the config as built. Its "Periods set by our config" table names,
 * for each period, the config value it comes from; this test reads that table
 * and checks three things:
 *
 * 1. every row's stated period equals the config value it names;
 * 2. every value in the five configs whose path names Days, Hours or
 *    Seconds has a row, unless it is listed in
 *    `NOT_RETENTION` (a new period cannot ship undocumented);
 * 3. every duration the sheet mentions anywhere is either one of those rows
 *    or a row of its "Periods not set by our config" table, so the prose
 *    cannot name a period the code (or the platform list) doesn't have.
 *
 * It also checks that the quarantine budget the sheet and the organization
 * notice quote is the one in the config (#133), and that the organization
 * notice names only the sheet's periods, in both languages alike (#141).
 */
import { describe, expect, it } from "vitest";
import sheet from "../docs/data-protection/processing-facts-sheet.md?raw";
import notice from "../docs/handover/organization-notice.md?raw";
import noticePt from "../docs/handover/organization-notice.pt.md?raw";
import { feedLimits } from "../feed-limits.ts";
import { agentActionLimits, identityLimits } from "../identity-limits.ts";
import { ingestionLimits } from "../ingestion-limits.ts";
import { retentionLimits } from "../retention-limits.ts";

const CONFIG = { retentionLimits, ingestionLimits, agentActionLimits, identityLimits, feedLimits } as const;

/**
 * Time values in the configs that are not how long data is kept: rate-limit
 * windows, write throttles and feed fetch timing. Anything else with a time unit in its name
 * needs a row in the sheet.
 */
const NOT_RETENTION: ReadonlySet<string> = new Set([
  "ingestionLimits.rateLimit.periodSeconds",
  "identityLimits.rotationOverlapSeconds.default",
  "identityLimits.rotationOverlapSeconds.max",
  "identityLimits.lastUsedWriteIntervalSeconds",
  // How often a feed is fetched and when a failing one stops (ADR 0014): no data is kept by them.
  "feedLimits.maxTtlHours",
  "feedLimits.maxBackoffHours",
  "feedLimits.disabledAfterHours",
]);

const SECONDS = { second: 1, minute: 60, hour: 3600, day: 86_400, year: 365 * 86_400 } as const;
type Unit = keyof typeof SECONDS;

/** "90 days", "6 hours", "2 years": a duration as the sheet writes it. */
const DURATION = /\b(\d[\d,]*) (second|minute|hour|day|year)s?\b/g;

/** Each duration in the text, in seconds, with the words that stated it. */
const durationsIn = (text: string): ReadonlyArray<{ readonly text: string; readonly seconds: number }> =>
  [...text.matchAll(DURATION)].map(([match, n, unit]) => ({ text: match, seconds: Number(n!.replaceAll(",", "")) * SECONDS[unit as Unit] }));

/** The unit a config value is in, from its path: `*Seconds`, `*Hours` or `*Days`. */
const unitOf = (path: string): Unit => {
  if (/Seconds/.test(path)) return "second";
  if (/Hours/.test(path)) return "hour";
  if (/Days/.test(path)) return "day";
  throw new Error(`no time unit in config path ${path}`);
};

const configValue = (path: string): number => {
  const value = path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], CONFIG);
  if (typeof value !== "number") throw new Error(`config path ${path} is not a number`);
  return value;
};

/** The rows of the Markdown table under a heading, as cell arrays (header and rule dropped). */
const tableUnder = (heading: string): ReadonlyArray<ReadonlyArray<string>> => {
  const start = sheet.indexOf(`\n${heading}\n`);
  if (start < 0) throw new Error(`no heading ${heading}`);
  const lines = sheet.slice(start + heading.length + 2).split("\n");
  const first = lines.findIndex((line) => line.startsWith("|"));
  const rows: string[] = [];
  for (const line of lines.slice(first)) {
    if (!line.startsWith("|")) break;
    rows.push(line);
  }
  return rows.slice(2).map((row) => row.slice(1, -1).split(" | ").map((cell) => cell.trim()));
};

const CONFIG_HEADING = "## Periods set by our config";
const OTHER_HEADING = "## Periods not set by our config";

/** Config rows: [what, period, counted from, config value, enforced by]. */
const configRows = () =>
  tableUnder(CONFIG_HEADING).map(([what, period, , config]) => {
    const path = /^`([\w.]+)`$/.exec(config ?? "")?.[1];
    if (path === undefined) throw new Error(`row "${what}": config value must be one backticked path, got ${config}`);
    // "730 days (2 years)" states one period twice; the first is the one checked.
    const stated = durationsIn(period ?? "");
    if (new Set(stated.map(({ seconds }) => seconds)).size !== 1) {
      throw new Error(`row "${what}": period must state one duration, got ${period}`);
    }
    return { what, path, stated: stated[0]!.seconds };
  });

/** Every number in the configs whose path names a time unit, less `NOT_RETENTION`. */
const requiredPaths = (): ReadonlyArray<string> => {
  const leaves = (node: unknown, path: string): string[] =>
    typeof node === "number" ? [path]
    : typeof node === "object" && node !== null ? Object.entries(node).flatMap(([key, value]) => leaves(value, `${path}.${key}`))
    : [];
  return Object.entries(CONFIG)
    .flatMap(([name, config]) => leaves(config, name))
    .filter((path) => /Days|Hours|Seconds/.test(path) && !NOT_RETENTION.has(path));
};

describe("the processing facts sheet", () => {
  it("states every period in its config table as the config value it names", () => {
    const rows = configRows();
    expect(rows.length).toBeGreaterThan(0);
    for (const { what, path, stated } of rows) {
      expect({ what, seconds: stated }).toEqual({ what, seconds: configValue(path) * SECONDS[unitOf(path)] });
    }
  });

  it("has a row for every retention period in the config", () => {
    const documented = new Set(configRows().map(({ path }) => path));
    expect(requiredPaths().filter((path) => !documented.has(path))).toEqual([]);
  });

  it("names no duration outside its two period tables", () => {
    const known = new Set([
      ...configRows().map(({ stated }) => stated),
      ...tableUnder(OTHER_HEADING).flatMap(([, period]) => durationsIn(period ?? "").map(({ seconds }) => seconds)),
    ]);
    const unknown = durationsIn(sheet).filter(({ seconds }) => !known.has(seconds)).map(({ text }) => text);
    expect(unknown).toEqual([]);
  });

  it("quotes the quarantine budget the config sets, as does the organization notice", () => {
    const { messages, bytes } = ingestionLimits.quarantineBudget;
    const budgets = (text: string, messagesOr: string) =>
      [...text.replace(/\s+/g, " ").matchAll(new RegExp(`(\\d[\\d,]*) ${messagesOr} (\\d+) MiB`, "g"))]
        .map(([, n, mib]) => ({ messages: Number(n!.replaceAll(",", "")), bytes: Number(mib) * 1024 ** 2 }));
    for (const [name, text, messagesOr] of [
      ["facts sheet", sheet, "messages or"],
      ["notice", notice, "messages or"],
      ["notice (PT)", noticePt, "mensagens ou"],
    ] as const) {
      expect({ name, budgets: budgets(text, messagesOr) }).toEqual({ name, budgets: [{ messages, bytes }] });
    }
  });
});

/**
 * The organization notice (#141) is what the organization reads before it
 * signs, so its numbers must be the facts sheet's, and the Portuguese copy it
 * actually receives must say the same as the English source.
 */
describe("the organization notice", () => {
  /** The text the organization receives: everything below the first rule. */
  const body = (text: string) => {
    const at = text.indexOf("\n---\n");
    if (at < 0) throw new Error("no rule before the notice text");
    return text.slice(at + 5).replace(/\s+/g, " ");
  };
  const en = body(notice);
  const pt = body(noticePt);

  const PT_UNIT: Record<string, Unit> = { segundo: "second", minuto: "minute", hora: "hour", dia: "day", ano: "year" };
  /** Each duration as "<seconds>" or "<n> working days", in reading order. */
  const durationsEn = (text: string) =>
    [...text.matchAll(/\b(\d[\d,]*) (working )?(second|minute|hour|day|year)s?\b/g)].map(([, n, working, unit]) =>
      working ? `${n} working days` : String(Number(n!.replaceAll(",", "")) * SECONDS[unit as Unit]));
  const durationsPt = (text: string) =>
    [...text.matchAll(/\b(\d[\d.]*) (segundo|minuto|hora|dia|ano)s?( úteis)?\b/g)].map(([, n, unit, working]) =>
      working ? `${n} working days` : String(Number(n!.replaceAll(".", "")) * SECONDS[PT_UNIT[unit!]!]));

  it("names only periods the facts sheet states", () => {
    const sheetDurations = new Set(durationsEn(sheet.replace(/\s+/g, " ")));
    expect(durationsEn(en).length).toBeGreaterThan(0);
    expect(durationsEn(en).filter((d) => !sheetDurations.has(d))).toEqual([]);
  });

  it("gives the same periods in Portuguese as in English", () => {
    expect(durationsPt(pt).sort()).toEqual(durationsEn(en).sort());
  });

  it("carries the same numbers in Portuguese as in English", () => {
    const numbers = (text: string) => [...text.matchAll(/\d[\d,.]*\d|\d/g)].map(([n]) => n.replace(/[,.]$/, "").replace(/[,.](?=\d{3}\b)/g, "")).sort();
    expect(numbers(pt)).toEqual(numbers(en));
  });

  it.each([
    ["names the Provider", /GETQUICK/, /GETQUICK/],
    ["promises the breach notice as decided", /personal data breach.*without undue delay and at the latest within 48 hours/, /violação de dados pessoais.*sem demora injustificada e, o mais tardar, no prazo de 48 horas/],
    ["names the CNPD list item for the DPIA", /Regulamento n\.º 1\/2018 \(item 9\)/, /Regulamento n\.º 1\/2018 \(ponto 9\)/],
    ["says where data is stored and processed", /stored in the EU; they may be processed outside the EEA, including in the USA/, /conservados na UE; podem ser tratados fora do EEE, incluindo nos EUA/],
    ["names the transfer basis in order", /Data Privacy Framework.*Standard Contractual Clauses/, /Quadro de Privacidade de Dados.*cláusulas contratuais-tipo/],
    ["discloses the logs and the stores", /Workers Logs.*Email Routing analytics.*HTTP analytics.*Security Events.*Workers Issues.*Network Data/, /Workers Logs.*Email Routing.*Análise HTTP.*Security Events.*Workers Issues.*Network Data/],
    ["names the possible hold's reply", /`421`/, /`421`/],
    ["links the DPA", /\]\(dpa\.md\)/, /\]\(dpa\.pt\.md\)/],
  ])("%s", (_, english, portuguese) => {
    expect(en).toMatch(english);
    expect(pt).toMatch(portuguese);
  });

  it("never names Quick-Release as a party", () => {
    expect(en + pt).not.toMatch(/Quick-Release/);
  });
});
