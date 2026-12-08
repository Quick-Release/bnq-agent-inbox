/**
 * The processing facts sheet (ADR 0010, #73) is what the lawyer writes the
 * Art. 28 DPA annex and the Art. 30 records from, so its periods must stay
 * true to the config as built. Its "Periods set by our config" table names,
 * for each period, the config value it comes from; this test reads that table
 * and checks three things:
 *
 * 1. every row's stated period equals the config value it names;
 * 2. every retention period in the config has a row (a new period cannot ship
 *    undocumented);
 * 3. every duration the sheet mentions anywhere is either one of those rows
 *    or a row of its "Periods not set by our config" table, so the prose
 *    cannot name a period the code (or the platform list) doesn't have.
 */
import { describe, expect, it } from "vitest";
import sheet from "../docs/data-protection/processing-facts-sheet.md?raw";
import { agentActionLimits, identityLimits } from "../identity-limits.ts";
import { ingestionLimits } from "../ingestion-limits.ts";
import { retentionLimits } from "../retention-limits.ts";

const CONFIG = { retentionLimits, ingestionLimits, agentActionLimits, identityLimits } as const;

const SECONDS = { second: 1, minute: 60, hour: 3600, day: 86_400 } as const;
type Unit = keyof typeof SECONDS;

/** "90 days", "6 hours", "1 day": a duration as the sheet writes it. */
const DURATION = /\b(\d[\d,]*) (second|minute|hour|day)s?\b/g;

const durationsIn = (text: string): ReadonlyArray<number> =>
  [...text.matchAll(DURATION)].map(([, n, unit]) => Number(n!.replaceAll(",", "")) * SECONDS[unit as Unit]);

/** The unit a config value is in, from its path: `*Seconds`, `*Hours`, or days. */
const unitOf = (path: string): Unit =>
  /Seconds/.test(path) ? "second" : /Hours/.test(path) ? "hour" : /Days/.test(path) ? "day" : (() => {
    throw new Error(`no time unit in config path ${path}`);
  })();

const resolve = (path: string): number => {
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
    const stated = durationsIn(period ?? "");
    if (stated.length !== 1) throw new Error(`row "${what}": period must state one duration, got ${period}`);
    return { what, path, stated: stated[0]! };
  });

/** Every time-valued leaf of the retention config, plus the other configs' retention periods. */
const requiredPaths = (): ReadonlyArray<string> => {
  const leaves = (node: unknown, path: string): string[] =>
    typeof node === "number" ? [path]
    : typeof node === "object" && node !== null ? Object.entries(node).flatMap(([key, value]) => leaves(value, `${path}.${key}`))
    : [];
  const retention = leaves(retentionLimits, "retentionLimits").filter((path) => /Days|Hours|Seconds/.test(path));
  return [
    ...retention,
    "ingestionLimits.quarantineExpirySeconds",
    "agentActionLimits.idempotencyRetentionSeconds",
    "identityLimits.credentialLifetimeDays.default",
    "identityLimits.credentialLifetimeDays.max",
  ];
};

describe("the processing facts sheet", () => {
  it("states every period in its config table as the config value it names", () => {
    const rows = configRows();
    expect(rows.length).toBeGreaterThan(0);
    for (const { what, path, stated } of rows) {
      expect({ what, seconds: stated }).toEqual({ what, seconds: resolve(path) * SECONDS[unitOf(path)] });
    }
  });

  it("has a row for every retention period in the config", () => {
    const documented = new Set(configRows().map(({ path }) => path));
    expect(requiredPaths().filter((path) => !documented.has(path))).toEqual([]);
  });

  it("names no duration outside its two period tables", () => {
    const known = new Set([
      ...configRows().map(({ stated }) => stated),
      ...tableUnder(OTHER_HEADING).flatMap(([, period]) => durationsIn(period ?? "")),
    ]);
    const unknown = [...sheet.matchAll(DURATION)]
      .filter(([, n, unit]) => !known.has(Number(n!.replaceAll(",", "")) * SECONDS[unit as Unit]))
      .map(([text]) => text);
    expect(unknown).toEqual([]);
  });
});
