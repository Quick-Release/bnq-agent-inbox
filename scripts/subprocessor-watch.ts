/**
 * The sub-processor watch (#138; prototype and decisions in #120): reads
 * Cloudflare's sub-processor feed and its two list pages, and decides whether
 * a fetch needs an issue, a comment on an earlier issue, or a failed run.
 * Every date is counted from Cloudflare's notice date (the feed item's
 * `pubDate`), so late detection shortens only our slack, never the contract's
 * clock (DPA S4).
 *
 * Pure part: `readSnapshot`, `baseline`, `check`, `dates`, `renderIssue`.
 * `runWatch` runs one scheduled pass against ports (state file, fetch,
 * GitHub), so `test/subprocessor-watch.test.ts` drives it with fakes;
 * `scripts/run-subprocessor-watch.mjs` wires the real ones and
 * `.github/workflows/subprocessor-watch.yml` runs it every 6 hours.
 * Upkeep (#139): `runDpfCheck` opens the monthly "DPF check" issue and
 * `runBrokenWatch`, after a failed run, the "watch is broken" issue.
 * Dependency-free TypeScript that Node runs by stripping types.
 */

export const FEED_URL = "https://www.cloudflare.com/gdpr/subprocessors/rss.xml/";
export const PAGES = {
  services: "https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/",
  professional: "https://www.cloudflare.com/gdpr/subprocessors/professional-services/",
} as const;
export type Page = keyof typeof PAGES;
const PAGE_NAMES: ReadonlyArray<Page> = ["services", "professional"];

/** The label on every issue the watch opens (created on first use). */
export const LABEL = "subprocessor-watch";

const DAY = 86_400_000;
/** DPA S4 and Cloudflare DPA §4.3/§4.4, counted in days from Cloudflare's notice. */
export const TERMS = {
  passOnDays: 2,
  orgObjectDays: 7,
  /** Organizations' objections land at the latest one day before ours to Cloudflare. */
  objectByCapDays: 9,
  cfObjectDays: 10,
  earliestStartDays: 30,
} as const;

// Fake-alarm guards: a feed or page that doesn't look like the one we know is
// a broken watch (a failed run), never a sub-processor change.
const FEED_ANCHOR_GUID = "3XhZUtmtsM5xxfUylIgHv1"; // "Cloudflare Sub-Processors RSS Feed Created", 2022
const MIN_FEED_ITEMS = 10;
const MIN_ROWS: Readonly<Record<Page, number>> = { services: 15, professional: 3 };
/** More than half of a page's rows changing is a redesign, not a change. */
const MAX_ROW_CHURN = 0.5;
/** Cloudflare may edit a page and post the feed item on different days: a second signal within this window is a comment on the first issue. */
const FOLLOW_UP_DAYS = 14;
/** Markers of Cloudflare's bot challenge (or an error page) served instead of the feed or a list page. */
const CHALLENGE = /cf-chl|challenge-platform|cf_chl_opt|<title>\s*Just a moment|Attention Required! \| Cloudflare/i;

export interface FeedItem {
  readonly guid: string;
  readonly title: string;
  readonly pubDate: string;
  readonly description: string;
  readonly link: string;
}
export interface Row {
  readonly name: string;
  /** Empty for Cloudflare's affiliates, which the page lists without a task. */
  readonly activity: string;
  readonly location: string;
}
export interface Snapshot {
  readonly feed: ReadonlyArray<FeedItem>;
  readonly tables: Readonly<Record<Page, ReadonlyArray<Row>>>;
}
/** The feed's XML and the two pages' HTML, as fetched. */
export interface RawSnapshot {
  readonly feed: string;
  readonly services: string;
  readonly professional: string;
}

/** An issue or comment the watch posted, with the time of the signal. */
export interface Alert {
  readonly key: string;
  /** ISO time of the run that detected it. */
  readonly at: string;
  readonly issue: number;
  /** The sub-processors its rows named, and Cloudflare's text: what a later signal is matched against. */
  readonly names: ReadonlyArray<string>;
  readonly text: string;
}
/** `state.json` on the orphan `subprocessor-watch-state` branch. */
export interface WatchState {
  /** Every feed GUID seen (the feed isn't in date order, so not "the last item"). */
  readonly seen: ReadonlyArray<string>;
  readonly rows: Readonly<Record<Page, ReadonlyArray<Row>>>;
  readonly alerts: ReadonlyArray<Alert>;
}

export interface RowChange {
  /** `changed`: the same sub-processor on the same page with a new task or location (a replacement). */
  readonly kind: "added" | "changed" | "removed";
  readonly page: Page;
  readonly row: Row;
  /** The row as it was, for `changed`. */
  readonly before?: Row;
}
export interface ChangeEvent {
  /** Unique per change; the issue carries it as `<!-- subprocessor-watch key: … -->`. */
  readonly key: string;
  /** The new feed item, or null when only the pages changed. */
  readonly item: FeedItem | null;
  readonly rows: ReadonlyArray<RowChange>;
  readonly detectedAt: number;
  /** An earlier alert for the same change, on an issue first opened less than 14 days ago: this signal is a comment there. */
  readonly followUpOf: Alert | null;
}
export type CheckResult =
  | { readonly broken: string }
  | { readonly broken: null; readonly state: WatchState; readonly events: ReadonlyArray<ChangeEvent>; readonly notes: ReadonlyArray<string> };

const decode = (text: string): string =>
  text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&amp;/g, "&");
/** Collapses whitespace and Unicode look-alikes, so a re-render isn't a change. */
const norm = (text: string): string =>
  decode(text)
    .normalize("NFKC")
    .replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:])/g, "$1")
    .trim();

export const parseFeed = (xml: string): FeedItem[] =>
  [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)]
    .map(([, body = ""]) => {
      const tag = (name: string) => norm(body.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? "");
      return { guid: tag("guid"), title: tag("title"), pubDate: tag("pubDate"), description: tag("description"), link: tag("link") };
    })
    .filter((item) => item.guid !== "");

export const parseTables = (html: string): Row[] => {
  const rows: Row[] = [];
  for (const [tr] of html.matchAll(/<tr[\s\S]*?<\/tr>/g)) {
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((match) => norm(match[1] ?? ""));
    if (cells.length === 0) continue; // the header row (<th>)
    // Two-column rows (the affiliates) have no task.
    const [name = "", activity = "", location = ""] = cells.length >= 3 ? cells : [cells[0], "", cells[1]];
    rows.push({ name, activity, location });
  }
  return rows;
};

/** Parses a fetch, or says why it can't be trusted (a challenge page). */
export const readSnapshot = (raw: RawSnapshot): { readonly snapshot: Snapshot } | { readonly broken: string } => {
  for (const [what, text] of [["feed", raw.feed], ["services page", raw.services], ["professional page", raw.professional]] as const)
    if (CHALLENGE.test(text)) return { broken: `the ${what} is a challenge page, not Cloudflare's list` };
  return { snapshot: { feed: parseFeed(raw.feed), tables: { services: parseTables(raw.services), professional: parseTables(raw.professional) } } };
};

/** Why a snapshot can't be trusted, or null. */
export const untrustworthy = (snapshot: Snapshot): string | null => {
  if (snapshot.feed.length < MIN_FEED_ITEMS) return `the feed has ${snapshot.feed.length} items (expected at least ${MIN_FEED_ITEMS})`;
  if (!snapshot.feed.some((item) => item.guid === FEED_ANCHOR_GUID)) return "the feed is missing its 2022 anchor item";
  for (const page of PAGE_NAMES) {
    const count = snapshot.tables[page].length;
    if (count < MIN_ROWS[page]) return `the ${page} page has ${count} rows (expected at least ${MIN_ROWS[page]})`;
  }
  return null;
};

const rowKey = (row: Row): string => `${row.name} | ${row.activity} | ${row.location}`;
const sortedRows = (rows: ReadonlyArray<Row>): Row[] =>
  [...new Map(rows.map((row) => [rowKey(row), { name: row.name, activity: row.activity, location: row.location }])).entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, row]) => row);
const tablesOf = (snapshot: Snapshot): Record<Page, Row[]> => ({
  services: sortedRows(snapshot.tables.services),
  professional: sortedRows(snapshot.tables.professional),
});

/** The first run's state: everything seen, nothing alerted. Opens nothing, so history never alarms. */
export const baseline = (snapshot: Snapshot): WatchState => ({
  seen: [...new Set(snapshot.feed.map((item) => item.guid))].sort(),
  rows: tablesOf(snapshot),
  alerts: [],
});

/** One page's row diff; a removal and an addition of the same name are one replacement. */
const diffPage = (page: Page, before: ReadonlyArray<Row>, after: ReadonlyArray<Row>): { changes: RowChange[]; churn: number } => {
  const beforeKeys = new Set(before.map(rowKey));
  const afterKeys = new Set(after.map(rowKey));
  const added = after.filter((row) => !beforeKeys.has(rowKey(row)));
  const removed = before.filter((row) => !afterKeys.has(rowKey(row)));
  const changes: RowChange[] = [];
  const unmatched = [...removed];
  for (const row of added) {
    const index = unmatched.findIndex((old) => old.name === row.name);
    if (index === -1) changes.push({ kind: "added", page, row });
    else changes.push({ kind: "changed", page, row, before: unmatched.splice(index, 1)[0]! });
  }
  for (const row of unmatched) changes.push({ kind: "removed", page, row });
  return { changes, churn: changes.length / Math.max(before.length, 1) };
};

/** A sub-processor's name without its legal form, to find it in Cloudflare's prose ("Accenture (UK) Limited" → "accenture"). */
const coreName = (name: string): string =>
  (name.split(/[,(]/)[0] ?? name)
    .replace(/\b(inc|llc|llp|ltd|limited|corp|corporation|gmbh|sas|bv|b\.v|pbc|pte|plc|co|s\.a|sa|ag|ab|k\.k)\.?(\s|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
const mentions = (text: string, name: string): boolean => {
  const core = coreName(name);
  return core !== "" && text.toLowerCase().includes(core);
};
const itemText = (item: FeedItem | null): string => (item ? `${item.title} ${item.description}` : "");

/** With several new feed items in one run, each gets the rows its text names; rows no item names go to all of them. */
const rowsOf = (item: FeedItem, newItems: ReadonlyArray<FeedItem>, rows: ReadonlyArray<RowChange>): ReadonlyArray<RowChange> =>
  newItems.length === 1
    ? rows
    : rows.filter((change) => mentions(itemText(item), change.row.name) || !newItems.some((other) => mentions(itemText(other), change.row.name)));

/** The alert recorded once an event is posted. */
export const alertOf = (event: ChangeEvent, issue: number, at: number): Alert => ({
  key: event.key,
  at: new Date(at).toISOString(),
  issue,
  names: [...new Set(event.rows.map((change) => change.row.name))].sort(),
  text: itemText(event.item),
});

/**
 * The same change seen again (the page one day, the feed item the next): a
 * name in common, or one side's sub-processor named in the other's text,
 * on an issue first opened less than 14 days ago. The latest such alert.
 */
const followUpOf = (alerts: ReadonlyArray<Alert>, item: FeedItem | null, rows: ReadonlyArray<RowChange>, now: number): Alert | null => {
  const names = rows.map((change) => change.row.name);
  const text = itemText(item);
  const opened = new Map<number, number>();
  for (const alert of alerts) if (!opened.has(alert.issue)) opened.set(alert.issue, Date.parse(alert.at));
  const same = (alert: Alert) =>
    names.some((name) => alert.names.some((other) => coreName(other) === coreName(name)) || mentions(alert.text, name)) ||
    alert.names.some((name) => mentions(text, name));
  return [...alerts].reverse().find((alert) => now - (opened.get(alert.issue) ?? 0) < FOLLOW_UP_DAYS * DAY && same(alert)) ?? null;
};

/** Compares a fetch with the state: what needs an issue, and the next state (without the alerts, which `withAlert` adds once posted). */
export const check = (state: WatchState, snapshot: Snapshot, now: number): CheckResult => {
  const reason = untrustworthy(snapshot);
  if (reason) return { broken: reason };

  const notes: string[] = [];
  const seen = new Set(state.seen);
  const newItems = snapshot.feed.filter((item) => !seen.has(item.guid));
  const current = new Set(snapshot.feed.map((item) => item.guid));
  const gone = state.seen.filter((guid) => !current.has(guid));
  if (gone.length > 0) notes.push(`feed items disappeared (ignored): ${gone.join(", ")}`);

  const rows: RowChange[] = [];
  for (const page of PAGE_NAMES) {
    const { changes, churn } = diffPage(page, state.rows[page] ?? [], snapshot.tables[page]);
    if (churn > MAX_ROW_CHURN)
      return { broken: `the ${page} page: ${Math.round(churn * 100)}% of its rows changed (a redesign?)` };
    rows.push(...changes);
  }

  const alerted = new Set(state.alerts.map((alert) => alert.key));
  const events: ChangeEvent[] = [];
  const signal = (key: string, item: FeedItem | null, itemRows: ReadonlyArray<RowChange>) => {
    if (!alerted.has(key)) events.push({ key, item, rows: itemRows, detectedAt: now, followUpOf: followUpOf(state.alerts, item, itemRows, now) });
  };
  for (const item of newItems) signal(`feed:${item.guid}`, item, rowsOf(item, newItems, rows));
  if (newItems.length === 0 && rows.length > 0)
    // The pages changed with no feed item (not posted yet, or a row edited).
    signal(`page:${rows.map((change) => `${change.kind} ${change.page} ${rowKey(change.row)}`).sort().join(" / ")}`, null, rows);

  return {
    broken: null,
    state: { seen: [...new Set([...state.seen, ...current])].sort(), rows: tablesOf(snapshot), alerts: state.alerts },
    events,
    notes,
  };
};

/** The state with one posted alert recorded. */
export const withAlert = (state: WatchState, alert: Alert): WatchState => ({ ...state, alerts: [...state.alerts, alert] });

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export interface Dates {
  /** Cloudflare's notice: the feed item's `pubDate`, or the detection time for a page-only change. */
  readonly notice: string;
  /** False for a page-only change (or an unreadable `pubDate`): the dates count from detection. */
  readonly hasNoticeDate: boolean;
  readonly passOn: string;
  /** Organizations' deadline if the notice is sent the day it is detected. */
  readonly objectBy: string;
  readonly objectByCap: string;
  readonly cfObject: string;
  readonly earliestStart: string;
  readonly lateDetection: boolean;
  /** Detected after the pass-on date: send at once. */
  readonly overdue: boolean;
}

/** `min(sentAt + 7 days, notice + 9 days)`: the organizations' deadline for a notice sent at `sentAt`. */
export const objectBy = (notice: number, sentAt: number): number =>
  Math.min(sentAt + TERMS.orgObjectDays * DAY, notice + TERMS.objectByCapDays * DAY);

/** The deadlines, all from Cloudflare's notice date. */
export const dates = (event: Pick<ChangeEvent, "item" | "detectedAt">): Dates => {
  const published = event.item ? Date.parse(event.item.pubDate) : Number.NaN;
  const hasNoticeDate = Number.isFinite(published);
  const notice = hasNoticeDate ? published : event.detectedAt;
  const passOn = notice + TERMS.passOnDays * DAY;
  return {
    notice: isoDay(notice),
    hasNoticeDate,
    passOn: isoDay(passOn),
    objectBy: isoDay(objectBy(notice, event.detectedAt)),
    objectByCap: isoDay(notice + TERMS.objectByCapDays * DAY),
    cfObject: isoDay(notice + TERMS.cfObjectDays * DAY),
    earliestStart: isoDay(notice + TERMS.earliestStartDays * DAY),
    lateDetection: event.detectedAt > notice + DAY,
    overdue: event.detectedAt > passOn,
  };
};

/**
 * The notice organizations receive (#120, accepted as drafted), by email to
 * each organization's Annex I contact from an address outside `bnq.pt`. The
 * same text is the template in `docs/handover/subprocessor-notice.md`.
 */
export const NOTICE = {
  en: {
    subject: "Change to our sub-processors: {name} (object by {objectBy})",
    body: [
      "Cloudflare, Inc., our sub-processor for the agent inbox, has told us it will add **{name}** as a sub-processor: {task}, in {location}. It may start from **{earliestStart}**.",
      "Under Clause 7.7 of our data processing agreement you may object by **{objectBy}**. Reply to this email with your reasons. If you object, we raise it with Cloudflare. If it can't be resolved, you may end the service without penalty. We then return your mail if you ask, and delete your data before {name} starts.",
      "If you don't object, nothing changes for you. Cloudflare's notice: {link}",
    ],
  },
  pt: {
    subject: "Alteração aos nossos subcontratantes: {nome} (oposição até {data})",
    body: [
      "A Cloudflare, Inc., nosso subcontratante para a caixa de correio de agentes, informou-nos de que vai recorrer a **{nome}** como subcontratante ulterior: {tarefa}, em {localização}. Pode começar a partir de **{início}**.",
      "Nos termos da Cláusula 7.7 do nosso contrato de tratamento de dados, pode opor-se até **{data}**. Responda a este e-mail indicando os seus motivos. Se se opuser, levamos a oposição à Cloudflare. Se não for possível resolvê-la, pode pôr termo ao serviço sem penalização. Nesse caso, devolvemos o seu correio, se o pedir, e apagamos os seus dados antes de {nome} começar.",
      "Se não se opuser, nada muda para si. Aviso da Cloudflare: {ligação}",
    ],
  },
} as const;

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(/\{([^}]+)\}/g, (placeholder, name: string) => values[name] ?? placeholder);

const quote = (lines: ReadonlyArray<string>): string => lines.map((line) => (line === "" ? ">" : `> ${line}`)).join("\n");

/** A Cloudflare affiliate has no task on the list. */
const AFFILIATE = "(Cloudflare affiliate)";
const taskOf = (activity: string): string => activity || AFFILIATE;

/** One language's notice as a Markdown quote, the subject first. */
const quoteNotice = (subjectLabel: string, notice: { readonly subject: string; readonly body: ReadonlyArray<string> }, values: Readonly<Record<string, string>>): string =>
  quote([`**${subjectLabel}:** ${fill(notice.subject, values)}`, ...notice.body.flatMap((paragraph) => ["", fill(paragraph, values)])]);

const renderNotice = (row: Row | null, d: Dates, link: string): string => {
  const name = row?.name ?? "{name}";
  const task = row ? taskOf(row.activity) : "{task}";
  const location = row?.location ?? "{location}";
  return [
    quoteNotice("Subject", NOTICE.en, { name, task, location, earliestStart: d.earliestStart, objectBy: d.objectBy, link }),
    "",
    quoteNotice("Assunto", NOTICE.pt, { nome: name, tarefa: task, localização: location, início: d.earliestStart, data: d.objectBy, ligação: link }),
  ].join("\n");
};

/** Additions and replacements are sent; a change of removals only is recorded (DPA Clause 7.7(a), #120). */
export const toSend = (event: Pick<ChangeEvent, "item" | "rows">): boolean =>
  event.rows.length === 0 ? event.item !== null : event.rows.some((change) => change.kind !== "removed");

export const keyMarker = (key: string): string => `<!-- subprocessor-watch key: ${key} -->`;

const cell = (text: string): string => text.replace(/\|/g, "\\|");
const KIND = { added: "added", changed: "new task or location", removed: "removed" } as const;
const diffTable = (rows: ReadonlyArray<RowChange>): string =>
  [
    "| Change | Sub-processor | Task | Location | Page |",
    "|---|---|---|---|---|",
    ...rows.map((change) => {
      const fromTo = (now: string, then: string | undefined) => (then !== undefined && then !== now ? `${cell(then)} → ${cell(now)}` : cell(now));
      return `| ${KIND[change.kind]} | ${cell(change.row.name)} | ${fromTo(taskOf(change.row.activity), change.before && taskOf(change.before.activity))} | ${fromTo(change.row.location, change.before?.location)} | ${change.page} |`;
    }),
  ].join("\n");

/** The issue for a change (or, with `followUpOf`, the same text as a comment on the earlier issue). */
export const renderIssue = (event: ChangeEvent): { readonly title: string; readonly body: string } => {
  const d = dates(event);
  const send = toSend(event);
  const link = event.item?.link || (event.rows[0] ? PAGES[event.rows[0].page] : "https://www.cloudflare.com/gdpr/subprocessors/");
  const what = event.item
    ? event.item.description.replace(/\s*Details (available )?at https?:\S+/, "").trim() || event.item.title
    : "The list pages changed without a feed item.";
  const title = `Sub-processor change: ${event.item?.title ?? "list page edited"} (${send ? `pass on by ${d.passOn}` : "record only"})`;
  const sendRows = event.rows.filter((change) => change.kind !== "removed");

  const warnings = [
    d.hasNoticeDate ? "" : "> [!WARNING]\n> **No notice date:** no feed item gives Cloudflare's notice date, so these dates count from detection. Look for Cloudflare's email or a feed item, and recount from its date if it is earlier.",
    d.overdue
      ? `> [!CAUTION]\n> **Overdue:** detected after the pass-on date (${d.passOn}). Send the notice today.`
      : d.lateDetection ? `> [!WARNING]\n> **Late detection:** detected more than a day after Cloudflare's notice; the pass-on date (${d.passOn}) is close. Send at once.` : "",
  ].filter((line) => line !== "");

  const body = [
    ...(event.followUpOf ? [`**Follow-up signal** for the change in this issue (within ${FOLLOW_UP_DAYS} days of its first alert).`, ""] : []),
    !send
      ? "**Record only, do not send:** a removal needs no notice to organizations."
      : event.rows.length === 0
        ? "**Send to every organization if this adds or replaces a sub-processor** (no row changed on the list pages yet: read them first; a removal is record only)."
        : "**Send to every organization** (an addition or replacement, DPA Clause 7.7(a) and S4).",
    "",
    ...warnings.flatMap((warning) => [warning, ""]),
    `**Cloudflare says:** ${what}${event.item?.link ? ` (${event.item.link})` : ""}`,
    "",
    event.rows.length > 0
      ? diffTable(event.rows)
      : "_No row changed on the list pages yet: read the pages and fill in the sub-processor, task and location by hand._",
    "",
    "| Date | What |",
    "|---|---|",
    `| ${d.notice} | Cloudflare's notice (${d.hasNoticeDate ? "the feed item's date" : "**no notice date**: detection"}) |`,
    `| **${d.passOn}** | **Pass on to every organization** (notice + ${TERMS.passOnDays} days) |`,
    `| ${d.objectBy} | Organizations' objections due if sent today: min(send date + ${TERMS.orgObjectDays} days, ${d.objectByCap}) |`,
    `| **${d.cfObject}** | **Our objection to Cloudflare due** (notice + ${TERMS.cfObjectDays} days) |`,
    `| ${d.earliestStart} | Earliest start of the new sub-processor (notice + ${TERMS.earliestStartDays} days); an objector's data is deleted before this |`,
    "",
    ...(send
      ? [
          `- [ ] Send the notice below (EN and PT) to every organization's Annex I contact, from an address outside \`bnq.pt\`, by ${d.passOn}`,
          "- [ ] Record each objection (a reply with reasons)",
          `- [ ] Raise any objection with Cloudflare by ${d.cfObject}`,
          `- [ ] If one is unresolved: pause that organization and run the offboarding runbook (\`docs/runbooks/offboarding.md\`), finished before ${d.earliestStart}`,
          "",
          `Sent on a later day? Its objection date is **min(send date + ${TERMS.orgObjectDays} days, ${d.objectByCap})**: recompute \`objectBy\` in both languages before sending.`,
          "",
          ...(sendRows.length > 0 ? sendRows.map((change) => renderNotice(change.row, d, link)) : [renderNotice(null, d, link)]).flatMap((notice) => [notice, ""]),
        ]
      : ["- [ ] Confirm the removal on Cloudflare's page; nothing is sent", ""]),
    keyMarker(event.key),
  ].join("\n");
  return { title, body };
};

/** A watch issue as GitHub lists it: its body and how many comments it has. */
export interface ListedIssue {
  readonly number: number;
  readonly body: string | null;
  readonly comments: number;
}
/** An issue the watch opens. */
export interface NewIssue {
  readonly title: string;
  readonly body: string;
  readonly labels: ReadonlyArray<string>;
  readonly assignees: ReadonlyArray<string>;
}
/** GitHub's issue API as the watch uses it. `listIssues` lists the watch's labelled issues, open and closed. */
export interface IssueApi {
  readonly listIssues: () => Promise<ReadonlyArray<ListedIssue>>;
  readonly listComments: (issue: number) => Promise<ReadonlyArray<string | null>>;
  readonly openIssue: (issue: NewIssue) => Promise<number>;
  readonly comment: (issue: number, body: string) => Promise<void>;
}

/**
 * The watch's issues for one run, with an exact issue-key search (#170): the
 * labelled issues are listed once, and each issue's comments fetched at most
 * once and only when a key isn't in an earlier place, however many keys the
 * run looks for. What the run opens or comments is remembered, so it is found
 * without listing again. A failed listing isn't kept, so a retry lists anew.
 * Exact, unlike GitHub's search, whose index lags behind a new issue.
 */
export const watchIssues = (api: IssueApi): WatchPorts["github"] => {
  let listing: Promise<ReadonlyArray<ListedIssue>> | null = null;
  const commentsOf = new Map<number, Promise<ReadonlyArray<string | null>>>();
  const postedThisRun: Array<{ readonly issue: number; readonly text: string }> = [];
  /** A promise cached until it fails. */
  const unlessFailed = <T>(promise: Promise<T>, forget: () => void): Promise<T> => {
    promise.catch(forget);
    return promise;
  };
  const listed = () => (listing ??= unlessFailed(api.listIssues(), () => { listing = null; }));
  const comments = (issue: number) => {
    const cached = commentsOf.get(issue) ?? unlessFailed(api.listComments(issue), () => commentsOf.delete(issue));
    commentsOf.set(issue, cached);
    return cached;
  };
  return {
    findByKey: async (key) => {
      const marker = keyMarker(key);
      const own = postedThisRun.find((post) => post.text.includes(marker));
      if (own) return own.issue;
      const issues = await listed();
      const inBody = issues.find((issue) => issue.body?.includes(marker));
      if (inBody) return inBody.number;
      for (const issue of issues)
        if (issue.comments > 0 && (await comments(issue.number)).some((text) => text?.includes(marker))) return issue.number;
      return null;
    },
    openIssue: async (issue) => {
      const number = await api.openIssue(issue);
      postedThisRun.push({ issue: number, text: issue.body });
      return number;
    },
    comment: async (issue, body) => {
      await api.comment(issue, body);
      postedThisRun.push({ issue, text: body });
    },
  };
};

/** The outside world of one run. */
export interface WatchPorts {
  readonly readState: () => Promise<WatchState | null>;
  readonly writeState: (state: WatchState) => Promise<void>;
  readonly fetchRaw: () => Promise<RawSnapshot>;
  readonly github: {
    /** The issue whose body or one of whose comments carries `keyMarker(key)`, or null. */
    readonly findByKey: (key: string) => Promise<number | null>;
    readonly openIssue: (issue: NewIssue) => Promise<number>;
    readonly comment: (issue: number, body: string) => Promise<void>;
  };
  readonly now: () => number;
  readonly log: (line: string) => void;
}
export interface WatchOptions {
  /** Build the first state instead of comparing: allowed only when there is none. */
  readonly baseline: boolean;
  /** GitHub login every issue is assigned to. */
  readonly assignee: string;
}

/** A run that must fail: missing state, a broken fetch. Never an issue. */
export class WatchFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WatchFailure";
  }
}

/** The issues a run opened and commented on. */
export interface Posted {
  readonly opened: ReadonlyArray<number>;
  readonly commented: ReadonlyArray<number>;
}
/** The ports of the upkeep runs, which only talk to GitHub. */
export type IssuePorts = Pick<WatchPorts, "github" | "now" | "log">;

/** One scheduled pass. Throws `WatchFailure` for a run that must fail. */
export const runWatch = async (ports: WatchPorts, options: WatchOptions): Promise<Posted> => {
  const state = await ports.readState();
  if (options.baseline && state) throw new WatchFailure("the state already exists: a baseline would hide changes since it was saved");
  if (!options.baseline && !state)
    throw new WatchFailure("the state is missing (branch subprocessor-watch-state, state.json); a new baseline could miss a change, so rebuild it by hand with --baseline only after checking Cloudflare's list");

  const read = readSnapshot(await ports.fetchRaw());
  if ("broken" in read) throw new WatchFailure(read.broken);
  const now = ports.now();

  if (!state) {
    const reason = untrustworthy(read.snapshot);
    if (reason) throw new WatchFailure(reason);
    const first = baseline(read.snapshot);
    await ports.writeState(first);
    ports.log(`baseline: ${first.seen.length} feed items, ${first.rows.services.length} + ${first.rows.professional.length} rows; nothing opened`);
    return { opened: [], commented: [] };
  }

  const result = check(state, read.snapshot, now);
  if (result.broken !== null) throw new WatchFailure(result.broken);
  for (const note of result.notes) ports.log(note);

  let next = result.state;
  const opened: number[] = [];
  const commented: number[] = [];
  for (const event of result.events) {
    const { title, body } = renderIssue(event);
    let issue = await ports.github.findByKey(event.key);
    if (issue !== null) ports.log(`${event.key}: already posted on #${issue}`);
    else if (event.followUpOf) {
      issue = event.followUpOf.issue;
      await ports.github.comment(issue, `### ${title}\n\n${body}`);
      commented.push(issue);
      ports.log(`${event.key}: commented on #${issue}`);
    } else {
      issue = await ports.github.openIssue({ title, body, labels: [LABEL], assignees: [options.assignee] });
      opened.push(issue);
      ports.log(`${event.key}: opened #${issue}`);
    }
    next = withAlert(next, alertOf(event, issue, now));
  }
  await ports.writeState(next);
  if (result.events.length === 0) ports.log("no change");
  return { opened, commented };
};

/**
 * The DPF variant (#120, accepted as drafted; PT alongside): sent by the same
 * channel within 10 working days of our becoming aware that the DPF decision
 * was suspended or annulled, or that Cloudflare, Inc.'s certification lapsed
 * (DPA S5(c)). The same text is the template in `docs/handover/dpf-notice.md`.
 */
export const DPF_NOTICE = {
  en: {
    subject: "Change to the basis of our transfers to the USA",
    body: [
      "The EU–US Data Privacy Framework {was suspended / was annulled by the CJEU in C-703/25 P / no longer covers Cloudflare, Inc.} on {date}. Transfers to Cloudflare, Inc. now rely on the Standard Contractual Clauses (Module Three), which its DPA applies automatically. You may suspend the transfers or end the service without penalty; tell us by replying. We are preparing the transfer impact assessment and will send it by {assessmentBy}.",
    ],
  },
  pt: {
    subject: "Alteração ao fundamento das nossas transferências para os EUA",
    body: [
      "O Quadro de Privacidade de Dados UE-EUA {foi suspenso / foi anulado pelo TJUE no processo C-703/25 P / deixou de abranger a Cloudflare, Inc.} em {data}. As transferências para a Cloudflare, Inc. passam a assentar nas cláusulas contratuais-tipo (Módulo Três), que o acordo de tratamento de dados da Cloudflare aplica automaticamente. Pode suspender as transferências ou pôr termo ao serviço sem penalização; diga-nos respondendo a este e-mail. Estamos a preparar a avaliação de impacto da transferência e enviá-la-emos até {data da avaliação}.",
    ],
  },
} as const;

/** The first month with a DPF check issue: December 2026 was checked by hand on 2026-12-09 (#120). */
export const FIRST_DPF_MONTH = "2027-01";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** The monthly DPF check: the four DPF events that can't be polled (#114, #120), checked by hand. */
export const renderDpfCheck = (month: string): { readonly key: string; readonly title: string; readonly body: string } => {
  const [year, number] = month.split("-");
  const key = `dpf-check:${month}`;
  const body = [
    "The DPF events can't be polled (#114, #120): check each by hand, note what you found, then close this issue.",
    "",
    "- [ ] **C-703/25 P**, the appeal against the DPF adequacy decision, on CURIA (https://curia.europa.eu/juris/liste.jsf?num=C-703/25): any judgment or order suspending or annulling the decision?",
    "- [ ] **The Commission's answer** to the EDPB's *Trump v. Slaughter* letter of 31 July 2026: has it answered, and does the answer suspend or reopen the DPF?",
    "- [ ] **The DPF periodic review**, due around October 2027: started, or concluded with a change to the decision?",
    "- [ ] **Cloudflare, Inc.'s DPF List entry** (https://www.dataprivacyframework.gov/list): still Active? Re-certification is due **2027-09-15**.",
    "- [ ] **The watch is alive:** `gh api repos/Quick-Release/bnq-agent-inbox/actions/workflows/subprocessor-watch.yml --jq .state` says `active`, and the workflow's last run is under 6 hours old.",
    "",
    "**The 10-working-day rule (DPA S5(c)):** if any item shows the DPF decision suspended or annulled, or Cloudflare, Inc.'s certification lapsed, note on this issue the day you became aware, and send the notice below to every organization's Annex I contact, from an address outside `bnq.pt`, within **10 working days** of that day, saying which basis now applies. Organizations may then pause their inboxes or terminate without penalty (S5(d)); once the Standard Contractual Clauses are the basis, write the transfer impact assessment (Clause 14, S5(e)). Template: `docs/handover/dpf-notice.md`.",
    "",
    quoteNotice("Subject", DPF_NOTICE.en, {}),
    "",
    quoteNotice("Assunto", DPF_NOTICE.pt, {}),
    "",
    keyMarker(key),
  ].join("\n");
  return { key, title: `DPF check (${MONTHS[Number(number) - 1]} ${year})`, body };
};

/** Opens this month's DPF check if no issue carries its key yet: on the first run on or after the 1st, so a missed run only delays it. */
export const runDpfCheck = async (ports: IssuePorts, options: Pick<WatchOptions, "assignee">): Promise<Posted> => {
  const month = new Date(ports.now()).toISOString().slice(0, 7); // YYYY-MM, which sorts as it reads
  if (month < FIRST_DPF_MONTH) return { opened: [], commented: [] };
  const { key, title, body } = renderDpfCheck(month);
  const existing = await ports.github.findByKey(key);
  if (existing !== null) {
    ports.log(`${key}: already on #${existing}`);
    return { opened: [], commented: [] };
  }
  const issue = await ports.github.openIssue({ title, body, labels: [LABEL], assignees: [options.assignee] });
  ports.log(`${key}: opened #${issue}`);
  return { opened: [issue], commented: [] };
};

/** Failed runs in a row for this long, from the last successful run, open the "watch is broken" issue (#120). */
export const BROKEN_AFTER_HOURS = 24;

/** What a failed run needs to know: GitHub's own record of the workflow's runs. */
export interface BrokenWatchPorts extends IssuePorts {
  /** When the workflow's last successful run on the default branch started, or null if none ever succeeded. */
  readonly lastSuccess: () => Promise<number | null>;
  /** When the workflow was added: where the count starts before its first success. */
  readonly workflowCreated: () => Promise<number>;
}

const isoMinute = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * Runs after a failed run. Once no run has succeeded for 24 hours, opens one
 * "watch is broken" issue per outage (keyed by its last success, so a later
 * outage gets its own) and comments on it at each later failed run.
 */
export const runBrokenWatch = async (
  ports: BrokenWatchPorts,
  options: Pick<WatchOptions, "assignee"> & { readonly runUrl: string },
): Promise<Posted> => {
  const lastSuccess = await ports.lastSuccess();
  const since = lastSuccess ?? (await ports.workflowCreated());
  const now = ports.now();
  const hours = Math.floor((now - since) / 3_600_000);
  if (hours < BROKEN_AFTER_HOURS) {
    ports.log(`failing for ${hours} h since ${isoMinute(since)}: under ${BROKEN_AFTER_HOURS} h, no issue yet`);
    return { opened: [], commented: [] };
  }
  const key = `broken:${new Date(since).toISOString()}`;
  const existing = await ports.github.findByKey(key);
  if (existing !== null) {
    await ports.github.comment(existing, `Still failing at ${isoMinute(now)} (${hours} h): ${options.runUrl}`);
    ports.log(`${key}: commented on #${existing}`);
    return { opened: [], commented: [existing] };
  }
  const body = [
    lastSuccess === null
      ? `The sub-processor watch has never succeeded since the workflow was added (${isoMinute(since)}).`
      : `No run of the sub-processor watch has succeeded since ${isoMinute(since)}: ${hours} hours. Cloudflare's sub-processor changes are not being watched, and the 2-day pass-on (DPA S4) runs regardless.`,
    "",
    `Latest failed run: ${options.runUrl}. Its log says which step failed and why.`,
    "",
    "- [ ] Read Cloudflare's [feed](https://www.cloudflare.com/gdpr/subprocessors/rss.xml/) and both list pages by hand for a change since the last success, and pass on any addition or replacement (`docs/handover/subprocessor-notice.md`)",
    "- [ ] Fix the cause:",
    "  - **the state is missing:** before the first run, dispatch the workflow with `baseline` ticked; after it, rebuild the state with `baseline` only once you have checked Cloudflare's list by hand (a new baseline hides changes since the last state);",
    "  - **a challenge page, a short feed or table, or a redesign:** Cloudflare changed its pages or blocked the runner; update the parser and its fixtures (`scripts/subprocessor-watch.ts`);",
    "  - **the DPF check, the keep-alive or GitHub's API:** the token's permissions or GitHub itself;",
    "- [ ] Close this issue once a run succeeds. A later outage opens a new one.",
    "",
    keyMarker(key),
  ].join("\n");
  const issue = await ports.github.openIssue({
    title: `Sub-processor watch is broken (no successful run since ${isoMinute(since)})`,
    body,
    labels: [LABEL],
    assignees: [options.assignee],
  });
  ports.log(`${key}: opened #${issue}`);
  return { opened: [issue], commented: [] };
};
