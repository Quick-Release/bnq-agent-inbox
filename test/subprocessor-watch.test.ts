/**
 * The sub-processor watch (#138, prototype #120): what a fetch of Cloudflare's
 * feed and list pages leads to (a baseline, nothing, an issue, a comment or a
 * failed run), the dates it counts from Cloudflare's notice, and the issue it
 * writes. The fixtures are the live feed and the pages' tables as fetched on
 * 2026-12-10; nothing here touches the network.
 */
import { describe, expect, it } from "vitest";
import feedXml from "./fixtures/subprocessor-watch/feed.xml?raw";
import professionalHtml from "./fixtures/subprocessor-watch/professional.html?raw";
import servicesHtml from "./fixtures/subprocessor-watch/services.html?raw";
import dpfTemplate from "../docs/handover/dpf-notice.md?raw";
import noticeTemplate from "../docs/handover/subprocessor-notice.md?raw";
import {
  alertOf, baseline, check, dates, DPF_NOTICE, keyMarker, NOTICE, objectBy, readSnapshot, renderIssue, runBrokenWatch, runDpfCheck, runWatch, watchIssues, withAlert, WatchFailure,
  type ChangeEvent, type CheckResult, type FeedItem, type RawSnapshot, type Snapshot, type WatchState,
} from "../scripts/subprocessor-watch.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-10T12:00:00Z");
const RAW: RawSnapshot = { feed: feedXml, services: servicesHtml, professional: professionalHtml };

const live = (): Snapshot => {
  const read = readSnapshot(RAW);
  if ("broken" in read) throw new Error(read.broken);
  return structuredClone(read.snapshot);
};

describe("reading Cloudflare's feed and pages", () => {
  it("reads every feed item and both pages' rows, affiliates without a task", () => {
    const snapshot = live();
    expect(snapshot.feed).toHaveLength(16);
    expect(snapshot.feed.find((item) => item.guid === "33BRrZXybVAcNkuM4Mu0Zm")).toMatchObject({
      title: "September 19, 2023", pubDate: "Tue, 29 Aug 2023 09:30:03 GMT",
    });
    expect(snapshot.tables.services).toHaveLength(30);
    expect(snapshot.tables.professional).toHaveLength(6);
    expect(snapshot.tables.services).toContainEqual({ name: "Google LLC", activity: "Cloudflare Developer Platform, Cloudflare Zero Trust and AI Gateway", location: "European Economic Area, United States, Australia, India" });
    expect(snapshot.tables.services).toContainEqual({ name: "Cloudflare Portugal, Unipessoal Lda.", activity: "", location: "Portugal" });
  });
});

describe("the first run", () => {
  it("builds the baseline from the live data and opens nothing", () => {
    const state = baseline(live());
    expect(state.seen).toHaveLength(16);
    expect(state.rows.services).toHaveLength(30);
    expect(state.alerts).toEqual([]);
    const next = check(state, live(), NOW);
    expect(next).toMatchObject({ broken: null, events: [] });
  });
});

type Checked = Extract<CheckResult, { broken: null }>;
const ok = (result: CheckResult): Checked => {
  if (result.broken !== null) throw new Error(`broken: ${result.broken}`);
  return result;
};
/** The state after the run posted its events (issue numbers from 100). */
const posted = (result: Checked, at: number, issue = 100): WatchState =>
  result.events.reduce((state, event, index) => withAlert(state, alertOf(event, issue + index, at)), result.state);

const NEW_ITEM: FeedItem = {
  guid: "0d7c1b9e-0000-4000-8000-000000000001",
  title: "December 9, 2026",
  pubDate: "Wed, 09 Dec 2026 18:00:00 GMT",
  description: "Added Example Analytics GmbH for Workers Logs. Details at https://www.cloudflare.com/gdpr/subprocessors/",
  link: "",
};
const NEW_ROW = { name: "Example Analytics GmbH", activity: "Cloudflare Developer Platform (Workers Logs)", location: "Germany, United States" };
const withChange = (snapshot: Snapshot, item: FeedItem | null, row: typeof NEW_ROW | null): Snapshot => ({
  feed: item ? [...snapshot.feed.slice(0, 4), item, ...snapshot.feed.slice(4)] : snapshot.feed,
  tables: { ...snapshot.tables, services: row ? [...snapshot.tables.services, row] : snapshot.tables.services },
});

describe("the prototype's scenarios", () => {
  const base = baseline(live());

  it("ignores cosmetic churn: reordered items and rows, re-rendered whitespace, a re-stamped pubDate", () => {
    const snapshot = live();
    const feed = [...snapshot.feed].reverse().map((item, index) =>
      index === 3 ? { ...item, description: `  ${item.description.replace(/ /g, "  ")}\n` } : index === 5 ? { ...item, pubDate: new Date(NOW).toUTCString() } : item);
    const services = [...snapshot.tables.services].reverse();
    expect(ok(check(base, { feed, tables: { ...snapshot.tables, services } }, NOW)).events).toEqual([]);
  });

  it("opens one issue for a new feed item with its new row, and nothing on the next run", () => {
    const changed = withChange(live(), NEW_ITEM, NEW_ROW);
    const hit = ok(check(base, changed, NOW));
    expect(hit.events).toHaveLength(1);
    expect(hit.events[0]).toMatchObject({
      key: `feed:${NEW_ITEM.guid}`, item: NEW_ITEM, followUpOf: null,
      rows: [{ kind: "added", page: "services", row: NEW_ROW }],
    });
    expect(ok(check(posted(hit, NOW), changed, NOW + 6 * HOUR)).events).toEqual([]);
  });

  it("sees the change again when the state wasn't saved (the issue-key search stops the duplicate)", () => {
    const changed = withChange(live(), NEW_ITEM, NEW_ROW);
    ok(check(base, changed, NOW));
    expect(ok(check(base, changed, NOW + 6 * HOUR)).events.map((event) => event.key)).toEqual([`feed:${NEW_ITEM.guid}`]);
  });

  it("opens an issue for a page edit without a feed item, once", () => {
    const snapshot = live();
    const [first, ...rest] = snapshot.tables.professional;
    const edited: Snapshot = { ...snapshot, tables: { ...snapshot.tables, professional: [{ ...first!, location: "United States, India" }, ...rest] } };
    const hit = ok(check(base, edited, NOW));
    expect(hit.events).toHaveLength(1);
    expect(hit.events[0]).toMatchObject({
      item: null,
      rows: [{ kind: "changed", page: "professional", row: { name: "Accenture LLP", location: "United States, India" }, before: { location: "United States" } }],
    });
    expect(hit.events[0]!.key).toMatch(/^page:/);
    expect(ok(check(posted(hit, NOW), edited, NOW + 6 * HOUR)).events).toEqual([]);
  });

  it("fails on a challenge page instead of the feed or a list page", () => {
    const challenge = "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script src=\"/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1\"></script></body></html>";
    expect(readSnapshot({ ...RAW, feed: challenge })).toEqual({ broken: expect.stringContaining("feed is a challenge page") });
    expect(readSnapshot({ ...RAW, services: challenge })).toEqual({ broken: expect.stringContaining("services page is a challenge page") });
  });

  it("fails on an empty feed, or one without its 2022 anchor", () => {
    expect(check(base, { ...live(), feed: [] }, NOW).broken).toMatch(/feed has 0 items/);
    expect(check(base, { ...live(), feed: live().feed.filter((item) => item.guid !== "3XhZUtmtsM5xxfUylIgHv1") }, NOW).broken).toMatch(/2022 anchor/);
  });

  it("fails on a redesign that changes more than half of a page's rows", () => {
    const snapshot = live();
    const services = snapshot.tables.services.map((row) => ({ ...row, location: `${row.location} x` }));
    expect(check(base, { ...snapshot, tables: { ...snapshot.tables, services } }, NOW).broken).toMatch(/services page: 100% of its rows changed/);
  });

  it("fails on a missing or short table", () => {
    const snapshot = live();
    expect(check(base, { ...snapshot, tables: { ...snapshot.tables, professional: [] } }, NOW).broken).toMatch(/professional page has 0 rows \(expected at least 3\)/);
    expect(check(base, { ...snapshot, tables: { ...snapshot.tables, services: snapshot.tables.services.slice(0, 14) } }, NOW).broken).toMatch(/services page has 14 rows \(expected at least 15\)/);
  });

  it("notes a feed item that disappeared, without an alarm", () => {
    const snapshot = live();
    const tidied = ok(check(base, { ...snapshot, feed: snapshot.feed.slice(0, -1) }, NOW));
    expect(tidied.events).toEqual([]);
    expect(tidied.notes).toEqual(["feed items disappeared (ignored): 734e4c09-667e-4e4f-baab-9b8a88e2b97b"]);
  });

  it("makes the feed item a day after the page edit a follow-up of the first issue", () => {
    const day1 = withChange(live(), null, NEW_ROW);
    const first = ok(check(base, day1, NOW));
    expect(first.events).toHaveLength(1);
    const day2 = withChange(live(), NEW_ITEM, NEW_ROW);
    const second = ok(check(posted(first, NOW, 7), day2, NOW + DAY));
    expect(second.events).toHaveLength(1);
    expect(second.events[0]!.followUpOf).toMatchObject({ key: first.events[0]!.key, at: new Date(NOW).toISOString(), issue: 7 });
  });

  it("makes the page edit after its feed item a follow-up too, matched by the name in Cloudflare's text", () => {
    const first = ok(check(base, withChange(live(), NEW_ITEM, null), NOW));
    const second = ok(check(posted(first, NOW, 7), withChange(live(), NEW_ITEM, NEW_ROW), NOW + DAY));
    expect(second.events).toHaveLength(1);
    expect(second.events[0]!.followUpOf).toMatchObject({ issue: 7 });
  });

  it("opens a new issue for a different change within 14 days", () => {
    const first = ok(check(base, withChange(live(), null, NEW_ROW), NOW));
    const other = { ...NEW_ITEM, guid: "0d7c1b9e-0000-4000-8000-000000000002", description: "Added Other Vendor SAS for AI Gateway." };
    const otherRow = { name: "Other Vendor SAS", activity: "AI Gateway", location: "France" };
    const second = ok(check(posted(first, NOW, 7), withChange(withChange(live(), null, NEW_ROW), other, otherRow), NOW + DAY));
    expect(second.events).toHaveLength(1);
    expect(second.events[0]!.followUpOf).toBeNull();
  });

  it("counts the 14 days from the first issue, not from the last comment", () => {
    const day0 = ok(check(base, withChange(live(), null, NEW_ROW), NOW));
    const state0 = posted(day0, NOW, 7);
    const day10 = ok(check(state0, withChange(live(), NEW_ITEM, NEW_ROW), NOW + 10 * DAY));
    expect(day10.events[0]!.followUpOf).toMatchObject({ issue: 7 });
    const state10 = withAlert(day10.state, alertOf(day10.events[0]!, 7, NOW + 10 * DAY));
    const moved = { ...live(), tables: { ...live().tables, services: [...live().tables.services, { ...NEW_ROW, location: "Germany" }] } };
    const day15 = ok(check(state10, { ...moved, feed: withChange(live(), NEW_ITEM, null).feed }, NOW + 15 * DAY));
    expect(day15.events).toHaveLength(1);
    expect(day15.events[0]!.followUpOf).toBeNull();
  });

  it("opens a new issue for a signal more than 14 days after the last alert", () => {
    const first = ok(check(base, withChange(live(), null, NEW_ROW), NOW));
    const later = ok(check(posted(first, NOW), withChange(live(), NEW_ITEM, NEW_ROW), NOW + 15 * DAY));
    expect(later.events[0]!.followUpOf).toBeNull();
  });
});

describe("two feed items in one run", () => {
  it("gives each item the rows its text names", () => {
    const other = { ...NEW_ITEM, guid: "0d7c1b9e-0000-4000-8000-000000000002", description: "Removed Groq, Inc. from AI Gateway." };
    const snapshot = withChange(live(), NEW_ITEM, NEW_ROW);
    const services = snapshot.tables.services.filter((row) => row.name !== "Groq, Inc.");
    const both: Snapshot = { feed: [...snapshot.feed, other], tables: { ...snapshot.tables, services } };
    const { events } = ok(check(baseline(live()), both, NOW));
    expect(events.map((event) => [event.item?.guid, event.rows.map((change) => `${change.kind} ${change.row.name}`)])).toEqual([
      [NEW_ITEM.guid, ["added Example Analytics GmbH"]],
      [other.guid, ["removed Groq, Inc."]],
    ]);
  });
});

describe("replacements and removals", () => {
  const base = baseline(live());

  it("reads a new task for an existing sub-processor as a replacement, sent", () => {
    const snapshot = live();
    const services = snapshot.tables.services.map((row) => row.name === "CoreWeave, Inc." ? { ...row, activity: "Workers AI and AI Search" } : row);
    const [event] = ok(check(base, { ...snapshot, tables: { ...snapshot.tables, services } }, NOW)).events as [ChangeEvent];
    expect(event.rows).toEqual([{
      kind: "changed", page: "services",
      row: { name: "CoreWeave, Inc.", activity: "Workers AI and AI Search", location: "United States" },
      before: { name: "CoreWeave, Inc.", activity: "Workers AI", location: "United States" },
    }]);
  });

  it("reads a dropped row as a removal", () => {
    const snapshot = live();
    const services = snapshot.tables.services.filter((row) => row.name !== "Groq, Inc.");
    const [event] = ok(check(base, { ...snapshot, tables: { ...snapshot.tables, services } }, NOW)).events as [ChangeEvent];
    expect(event.rows).toEqual([{ kind: "removed", page: "services", row: { name: "Groq, Inc.", activity: "AI Gateway", location: "United States" } }]);
  });
});

describe("the date rule: every date from Cloudflare's notice", () => {
  // The live feed's newest item: titled July 21, published 20 July 2026 at 21:59 UTC.
  const item: FeedItem = { guid: "734e4c09-667e-4e4f-baab-9b8a88e2b97b", title: "July 21, 2026", pubDate: "Mon, 20 Jul 2026 21:59:02 GMT", description: "", link: "" };

  it("counts pass-on, objections, our objection and the earliest start from the pubDate", () => {
    expect(dates({ item, detectedAt: Date.parse("2026-07-21T06:00:00Z") })).toEqual({
      notice: "2026-07-20", hasNoticeDate: true,
      passOn: "2026-07-22", objectBy: "2026-07-28", objectByCap: "2026-07-29",
      cfObject: "2026-07-30", earliestStart: "2026-08-19",
      lateDetection: false, overdue: false,
    });
  });

  it("warns of late detection more than a day after the notice, and of an overdue pass-on after its date", () => {
    expect(dates({ item, detectedAt: Date.parse("2026-07-22T10:00:00Z") })).toMatchObject({ passOn: "2026-07-22", lateDetection: true, overdue: false });
    expect(dates({ item, detectedAt: Date.parse("2026-07-25T12:00:00Z") })).toMatchObject({
      passOn: "2026-07-22", objectBy: "2026-07-29", lateDetection: true, overdue: true,
    });
  });

  it("caps the organizations' deadline one day before ours, whenever the notice is sent", () => {
    const notice = Date.parse(item.pubDate);
    expect(new Date(objectBy(notice, Date.parse("2026-07-21T09:00:00Z"))).toISOString()).toBe("2026-07-28T09:00:00.000Z");
    expect(new Date(objectBy(notice, Date.parse("2026-07-24T09:00:00Z"))).toISOString()).toBe("2026-07-29T21:59:02.000Z");
  });

  it("counts a page-only change from detection, flagged as having no notice date", () => {
    expect(dates({ item: null, detectedAt: NOW })).toEqual({
      notice: "2026-12-10", hasNoticeDate: false,
      passOn: "2026-12-12", objectBy: "2026-12-17", objectByCap: "2026-12-19",
      cfObject: "2026-12-20", earliestStart: "2027-01-09",
      lateDetection: false, overdue: false,
    });
  });
});

describe("the issue", () => {
  const detectedAt = Date.parse("2026-12-10T06:00:00Z");
  const added: ChangeEvent = {
    key: `feed:${NEW_ITEM.guid}`, item: NEW_ITEM, detectedAt, followUpOf: null,
    rows: [{ kind: "added", page: "services", row: NEW_ROW }],
  };

  it("is titled with the pass-on date and holds Cloudflare's text, the row diff and the five dates", () => {
    const { title, body } = renderIssue(added);
    expect(title).toBe("Sub-processor change: December 9, 2026 (pass on by 2026-12-11)");
    expect(body).toMatch(/^\*\*Send to every organization\*\*/);
    expect(body).toContain("**Cloudflare says:** Added Example Analytics GmbH for Workers Logs.");
    expect(body).toContain("| added | Example Analytics GmbH | Cloudflare Developer Platform (Workers Logs) | Germany, United States | services |");
    for (const line of [
      "| 2026-12-09 | Cloudflare's notice (the feed item's date) |",
      "| **2026-12-11** | **Pass on to every organization** (notice + 2 days) |",
      "| 2026-12-17 | Organizations' objections due if sent today: min(send date + 7 days, 2026-12-18) |",
      "| **2026-12-19** | **Our objection to Cloudflare due** (notice + 10 days) |",
      "| 2027-01-08 | Earliest start of the new sub-processor (notice + 30 days); an objector's data is deleted before this |",
    ]) expect(body).toContain(line);
    expect(body).not.toMatch(/Late detection|Overdue|No notice date/);
    expect(body).toMatch(/<!-- subprocessor-watch key: feed:0d7c1b9e-0000-4000-8000-000000000001 -->$/);
  });

  it("carries the checklist and the EN and PT notice pre-filled, with the line to recompute objectBy", () => {
    const { body } = renderIssue(added);
    expect(body).toContain("- [ ] Send the notice below (EN and PT) to every organization's Annex I contact, from an address outside `bnq.pt`, by 2026-12-11");
    expect(body).toContain("- [ ] Raise any objection with Cloudflare by 2026-12-19");
    expect(body).toContain("Sent on a later day? Its objection date is **min(send date + 7 days, 2026-12-18)**");
    expect(body).toContain("> **Subject:** Change to our sub-processors: Example Analytics GmbH (object by 2026-12-17)");
    expect(body).toContain("> Cloudflare, Inc., our sub-processor for the agent inbox, has told us it will add **Example Analytics GmbH** as a sub-processor: Cloudflare Developer Platform (Workers Logs), in Germany, United States. It may start from **2027-01-08**.");
    expect(body).toContain("> **Assunto:** Alteração aos nossos subcontratantes: Example Analytics GmbH (oposição até 2026-12-17)");
    expect(body).toContain("pode opor-se até **2026-12-17**.");
    expect(body).toContain("Cloudflare's notice: https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/");
    expect(body).not.toMatch(/\{(name|task|location|nome|data)\}/);
  });

  it("warns when detection is late, and when the pass-on date has passed", () => {
    expect(renderIssue({ ...added, detectedAt: Date.parse("2026-12-10T19:00:00Z") }).body).toContain("**Late detection:**");
    const overdue = renderIssue({ ...added, detectedAt: Date.parse("2026-12-13T08:00:00Z") });
    expect(overdue.body).toContain("**Overdue:** detected after the pass-on date (2026-12-11). Send the notice today.");
    expect(overdue.body).toContain("(object by 2026-12-18)");
  });

  it("asks to confirm on the pages before sending when no row changed yet", () => {
    const { body } = renderIssue({ ...added, rows: [] });
    expect(body).toMatch(/^\*\*Send to every organization if this adds or replaces a sub-processor\*\*/);
    expect(body).toContain("> **Subject:** Change to our sub-processors: {name} (object by 2026-12-17)");
  });

  it("flags a page-only change as having no notice date", () => {
    const { title, body } = renderIssue({ key: "page:x", item: null, detectedAt, followUpOf: null, rows: added.rows });
    expect(title).toBe("Sub-processor change: list page edited (pass on by 2026-12-12)");
    expect(body).toContain("**No notice date:**");
    expect(body).toContain("| 2026-12-10 | Cloudflare's notice (**no notice date**: detection) |");
  });

  it("marks a replacement to send, showing the old and new task", () => {
    const { body } = renderIssue({
      ...added,
      rows: [{ kind: "changed", page: "services", row: { name: "CoreWeave, Inc.", activity: "Workers AI and AI Search", location: "United States" }, before: { name: "CoreWeave, Inc.", activity: "Workers AI", location: "United States" } }],
    });
    expect(body).toContain("**Send to every organization**");
    expect(body).toContain("| new task or location | CoreWeave, Inc. | Workers AI → Workers AI and AI Search | United States | services |");
    expect(body).toContain("will add **CoreWeave, Inc.** as a sub-processor: Workers AI and AI Search, in United States.");
  });

  it("marks a removal record only, with no notice to send", () => {
    const { title, body } = renderIssue({ ...added, rows: [{ kind: "removed", page: "services", row: { name: "Groq, Inc.", activity: "AI Gateway", location: "United States" } }] });
    expect(title).toBe("Sub-processor change: December 9, 2026 (record only)");
    expect(body).toContain("**Record only, do not send:**");
    expect(body).toContain("| removed | Groq, Inc. | AI Gateway | United States | services |");
    expect(body).not.toContain("**Subject:**");
  });
});

/** A run's outside world: the state file, a fixed fetch, and GitHub's issues as a list. */
const fakeWorld = (options: { state: WatchState | null; raw?: RawSnapshot; now?: number }) => {
  const world = {
    state: options.state,
    writes: 0,
    issues: [] as Array<{ number: number; title: string; body: string; labels: ReadonlyArray<string>; assignees: ReadonlyArray<string>; comments: string[] }>,
    log: [] as string[],
  };
  const ports = {
    readState: async () => world.state,
    writeState: async (state: WatchState) => { world.state = structuredClone(state); world.writes++; },
    fetchRaw: async () => options.raw ?? RAW,
    // GitHub's issue API behind the watch's own key search, as the runner wires it.
    github: watchIssues({
      listIssues: async () => world.issues.map((issue) => ({ number: issue.number, body: issue.body, comments: issue.comments.length })),
      listComments: async (number: number) => [...world.issues.find((issue) => issue.number === number)!.comments],
      openIssue: async (issue: { title: string; body: string; labels: ReadonlyArray<string>; assignees: ReadonlyArray<string> }) => {
        const number = 200 + world.issues.length;
        world.issues.push({ number, ...issue, comments: [] });
        return number;
      },
      comment: async (number: number, body: string) => { world.issues.find((issue) => issue.number === number)!.comments.push(body); },
    }),
    now: () => options.now ?? NOW,
    log: (line: string) => { world.log.push(line); },
  };
  return { world, ports };
};
const OPTIONS = { baseline: false, assignee: "watch-owner" };
const rawWith = (item: FeedItem | null, row: typeof NEW_ROW | null): RawSnapshot => ({
  feed: item ? RAW.feed.replace("</channel>", `<item><title>${item.title}</title><description>${item.description}</description><pubDate>${item.pubDate}</pubDate><guid isPermaLink="false">${item.guid}</guid></item></channel>`) : RAW.feed,
  services: row ? RAW.services.replace("</tbody>", `<tr><td>${row.name}</td><td>${row.activity}</td><td>${row.location}</td></tr></tbody>`) : RAW.services,
  professional: RAW.professional,
});

describe("a scheduled run", () => {
  it("fails when the state is missing, instead of re-baselining", async () => {
    const { world, ports } = fakeWorld({ state: null });
    await expect(runWatch(ports, OPTIONS)).rejects.toThrow(WatchFailure);
    await expect(runWatch(ports, OPTIONS)).rejects.toThrow(/state is missing/);
    expect(world.writes).toBe(0);
  });

  it("builds the baseline with --baseline and opens nothing; refuses a second baseline", async () => {
    const { world, ports } = fakeWorld({ state: null });
    expect(await runWatch(ports, { ...OPTIONS, baseline: true })).toEqual({ opened: [], commented: [] });
    expect(world.state).toEqual(baseline(live()));
    expect(world.issues).toEqual([]);
    await expect(runWatch(ports, { ...OPTIONS, baseline: true })).rejects.toThrow(/already exists/);
  });

  it("opens one labelled, assigned issue for a change and records the alert", async () => {
    const { world, ports } = fakeWorld({ state: baseline(live()), raw: rawWith(NEW_ITEM, NEW_ROW) });
    expect(await runWatch(ports, OPTIONS)).toEqual({ opened: [200], commented: [] });
    expect(world.issues).toHaveLength(1);
    expect(world.issues[0]).toMatchObject({ title: "Sub-processor change: December 9, 2026 (pass on by 2026-12-11)", labels: ["subprocessor-watch"], assignees: ["watch-owner"] });
    expect(world.state!.alerts).toMatchObject([{ key: `feed:${NEW_ITEM.guid}`, at: "2026-12-10T12:00:00.000Z", issue: 200 }]);
    await runWatch(ports, OPTIONS);
    expect(world.issues).toHaveLength(1);
  });

  it("opens no duplicate when the state was lost after the issue was opened", async () => {
    const { world, ports } = fakeWorld({ state: baseline(live()), raw: rawWith(NEW_ITEM, NEW_ROW) });
    await runWatch(ports, OPTIONS);
    world.state = baseline(live()); // the state commit never landed
    expect(await runWatch(ports, OPTIONS)).toEqual({ opened: [], commented: [] });
    expect(world.issues).toHaveLength(1);
    expect(world.state!.alerts).toMatchObject([{ key: `feed:${NEW_ITEM.guid}`, at: "2026-12-10T12:00:00.000Z", issue: 200 }]);
  });

  it("comments on the first issue for a second signal within 14 days", async () => {
    const day1 = fakeWorld({ state: baseline(live()), raw: rawWith(null, NEW_ROW) });
    await runWatch(day1.ports, OPTIONS);
    const day2 = fakeWorld({ state: day1.world.state, raw: rawWith(NEW_ITEM, NEW_ROW), now: NOW + DAY });
    day2.world.issues = day1.world.issues;
    expect(await runWatch(day2.ports, OPTIONS)).toEqual({ opened: [], commented: [200] });
    expect(day2.world.issues).toHaveLength(1);
    expect(day2.world.issues[0]!.comments[0]).toMatch(/^### Sub-processor change: December 9, 2026 \(pass on by 2026-12-11\)\n\n\*\*Follow-up signal\*\*/);
    expect(day2.world.state!.alerts.map((alert) => alert.issue)).toEqual([200, 200]);
  });

  it("fails on a broken fetch and keeps the state", async () => {
    const state = baseline(live());
    const { world, ports } = fakeWorld({ state, raw: { ...RAW, professional: "<html><body>We moved</body></html>" } });
    await expect(runWatch(ports, OPTIONS)).rejects.toThrow(/professional page has 0 rows/);
    expect(world.writes).toBe(0);
    expect(world.issues).toEqual([]);
  });
});

describe("the notice template in the handover docs", () => {
  it("is the text the watch pre-fills, in English and Portuguese", () => {
    expect(noticeTemplate).toContain(`**Subject:** ${NOTICE.en.subject}`);
    expect(noticeTemplate).toContain(`**Assunto:** ${NOTICE.pt.subject}`);
    for (const paragraph of [...NOTICE.en.body, ...NOTICE.pt.body]) expect(noticeTemplate).toContain(`\n\n${paragraph}\n`);
  });
});

describe("the monthly DPF check", () => {
  const at = (iso: string) => fakeWorld({ state: null, now: Date.parse(iso) });

  it("opens one assigned DPF check a month, on the first run on or after the 1st", async () => {
    const { world, ports } = at("2027-01-01T00:17:00Z");
    expect(await runDpfCheck(ports, OPTIONS)).toEqual({ opened: [200], commented: [] });
    expect(world.issues[0]).toMatchObject({ title: "DPF check (January 2027)", labels: ["subprocessor-watch"], assignees: ["watch-owner"] });
    ports.now = () => Date.parse("2027-01-20T06:17:00Z");
    expect(await runDpfCheck(ports, OPTIONS)).toEqual({ opened: [], commented: [] });
    ports.now = () => Date.parse("2027-02-03T06:17:00Z"); // every run on the 1st and 2nd was missed
    expect(await runDpfCheck(ports, OPTIONS)).toEqual({ opened: [201], commented: [] });
    expect(world.issues.map((issue) => issue.title)).toEqual(["DPF check (January 2027)", "DPF check (February 2027)"]);
  });

  it("starts in January 2027: December 2026 was checked by hand on 2026-12-09 (#120)", async () => {
    const { world, ports } = at("2026-12-10T12:00:00Z");
    expect(await runDpfCheck(ports, OPTIONS)).toEqual({ opened: [], commented: [] });
    expect(world.issues).toEqual([]);
  });

  it("lists the four items, the 10-working-day rule and the DPF variant notice in EN and PT", async () => {
    const { world, ports } = at("2027-01-01T00:17:00Z");
    await runDpfCheck(ports, OPTIONS);
    const body = world.issues[0]!.body;
    for (const item of ["C-703/25 P", "*Trump v. Slaughter*", "31 July 2026", "October 2027", "Cloudflare, Inc.", "DPF List", "2027-09-15"]) expect(body).toContain(item);
    expect(body.match(/^- \[ \] /gm)?.length).toBeGreaterThanOrEqual(4);
    expect(body).toMatch(/\*\*10 working days\*\*/);
    expect(body).toContain(`**Subject:** ${DPF_NOTICE.en.subject}`);
    expect(body).toContain(`**Assunto:** ${DPF_NOTICE.pt.subject}`);
    for (const paragraph of [...DPF_NOTICE.en.body, ...DPF_NOTICE.pt.body]) expect(body).toContain(`> ${paragraph}`);
    expect(body).toContain(keyMarker("dpf-check:2027-01"));
  });

  it("opens no duplicate when the month's issue is already there (closed once checked)", async () => {
    const { world, ports } = at("2027-01-01T00:17:00Z");
    world.issues.push({ number: 150, title: "DPF check (January 2027)", body: keyMarker("dpf-check:2027-01"), labels: [], assignees: [], comments: [] });
    expect(await runDpfCheck(ports, OPTIONS)).toEqual({ opened: [], commented: [] });
  });
});

describe("the DPF variant notice", () => {
  /** #120, decision 7 ("DPF variant"), as the co-founders accepted it. */
  const ACCEPTED_IN_120 =
    "The EU–US Data Privacy Framework {was suspended / was annulled by the CJEU in C-703/25 P / no longer covers Cloudflare, Inc.} on {date}. Transfers to Cloudflare, Inc. now rely on the Standard Contractual Clauses (Module Three), which its DPA applies automatically. You may suspend the transfers or end the service without penalty; tell us by replying. We are preparing the transfer impact assessment and will send it by {date}.";

  it("is the English body accepted in #120, with only the assessment's {date} named {assessmentBy}", () => {
    expect(DPF_NOTICE.en.body).toEqual([ACCEPTED_IN_120.replace(/\{date\}\.$/, "{assessmentBy}.")]);
  });
});

describe("the DPF variant template in the handover docs", () => {
  it("is the text the DPF check carries, in English and Portuguese", () => {
    expect(dpfTemplate).toContain(`**Subject:** ${DPF_NOTICE.en.subject}`);
    expect(dpfTemplate).toContain(`**Assunto:** ${DPF_NOTICE.pt.subject}`);
    for (const paragraph of [...DPF_NOTICE.en.body, ...DPF_NOTICE.pt.body]) expect(dpfTemplate).toContain(`\n\n${paragraph}\n`);
  });
});

describe("the broken watch", () => {
  const RUN = "https://github.com/owner/repo/actions/runs/1";
  const failing = (lastSuccess: string | null, now: string, created = "2026-12-10T13:00:00Z") => {
    const { world, ports } = fakeWorld({ state: null, now: Date.parse(now) });
    const run = { ...ports, lastSuccess: async () => (lastSuccess === null ? null : Date.parse(lastSuccess)), workflowCreated: async () => Date.parse(created) };
    return { world, run };
  };
  const BROKEN = { ...OPTIONS, runUrl: RUN };

  it("opens nothing in the first 24 hours of failed runs", async () => {
    const { world, run } = failing("2026-12-10T00:17:00Z", "2026-12-10T23:17:00Z");
    expect(await runBrokenWatch(run, BROKEN)).toEqual({ opened: [], commented: [] });
    expect(world.issues).toEqual([]);
  });

  it("after 24 hours opens one labelled, assigned issue, and comments on it on every later failed run", async () => {
    const { world, run } = failing("2026-12-10T00:17:00Z", "2026-12-11T00:17:00Z");
    expect(await runBrokenWatch(run, BROKEN)).toEqual({ opened: [200], commented: [] });
    expect(world.issues[0]).toMatchObject({ title: "Sub-processor watch is broken (no successful run since 2026-12-10 00:17 UTC)", labels: ["subprocessor-watch"], assignees: ["watch-owner"] });
    expect(world.issues[0]!.body).toContain(RUN);
    run.now = () => Date.parse("2026-12-11T06:17:00Z");
    expect(await runBrokenWatch(run, BROKEN)).toEqual({ opened: [], commented: [200] });
    expect(world.issues).toHaveLength(1);
    expect(world.issues[0]!.comments[0]).toContain(RUN);
  });

  it("opens a new issue for a later outage, after a successful run", async () => {
    const { world, run } = failing("2026-12-10T00:17:00Z", "2026-12-11T00:17:00Z");
    await runBrokenWatch(run, BROKEN);
    run.lastSuccess = async () => Date.parse("2026-12-20T00:17:00Z");
    run.now = () => Date.parse("2026-12-21T06:17:00Z");
    expect(await runBrokenWatch(run, BROKEN)).toEqual({ opened: [201], commented: [] });
    expect(world.issues).toHaveLength(2);
  });

  it("counts from the workflow's creation when no run ever succeeded, and points at the baseline", async () => {
    const { world, run } = failing(null, "2026-12-11T13:00:00Z");
    expect(await runBrokenWatch(run, BROKEN)).toEqual({ opened: [200], commented: [] });
    expect(world.issues[0]!.title).toBe("Sub-processor watch is broken (no successful run since 2026-12-10 13:00 UTC)");
    expect(world.issues[0]!.body).toContain("has never succeeded since the workflow was added (2026-12-10 13:00 UTC)");
    expect(world.issues[0]!.body).toContain("dispatch the workflow with `baseline` ticked");
  });
});

describe("the issue-key search of one run", () => {
  /** The watch's labelled issues as GitHub lists them (issue 2 closed), counting the API calls. */
  const github = (options: { failFirstListing?: boolean } = {}) => {
    const issues = [
      { number: 1, body: "unrelated", comments: 0 },
      { number: 2, body: "closed long ago", comments: 2 },
      { number: 3, body: `an issue ${keyMarker("dpf-check:2027-01")}`, comments: 1 },
    ];
    const comments: Record<number, string[]> = { 2: ["no key here", `follow-up ${keyMarker("feed:abc")}`], 3: ["checked"] };
    const calls = { listings: 0, comments: [] as number[] };
    const api = watchIssues({
      listIssues: async () => {
        calls.listings++;
        if (options.failFirstListing && calls.listings === 1) throw new Error("GitHub: HTTP 502");
        return structuredClone(issues);
      },
      listComments: async (issue) => { calls.comments.push(issue); return [...(comments[issue] ?? [])]; },
      openIssue: async () => 9,
      comment: async () => {},
    });
    return { api, calls };
  };

  it("finds a key in an issue's body or in a comment, or says none", async () => {
    const { api } = github();
    expect(await api.findByKey("dpf-check:2027-01")).toBe(3);
    expect(await api.findByKey("feed:abc")).toBe(2);
    expect(await api.findByKey("broken:2027-01-01T00:00:00.000Z")).toBeNull();
  });

  it("lists the issues once, and each issue's comments at most once, however many keys it looks for", async () => {
    const { api, calls } = github();
    for (const key of ["broken:x", "feed:abc", "dpf-check:2027-01", "page:y", "broken:x"]) await api.findByKey(key);
    expect(calls.listings).toBe(1);
    expect(calls.comments.sort()).toEqual([2, 3]);
  });

  it("finds what this run opened or commented since it listed the issues", async () => {
    const { api, calls } = github();
    expect(await api.findByKey("feed:new")).toBeNull();
    await api.openIssue({ title: "t", body: `new issue ${keyMarker("feed:new")}`, labels: [], assignees: [] });
    await api.comment(2, `comment ${keyMarker("page:z")}`);
    expect(await api.findByKey("feed:new")).toBe(9);
    expect(await api.findByKey("page:z")).toBe(2);
    expect(calls.listings).toBe(1);
  });

  it("lists again after a failed listing instead of keeping the failure", async () => {
    const { api, calls } = github({ failFirstListing: true });
    await expect(api.findByKey("feed:abc")).rejects.toThrow(/502/);
    expect(await api.findByKey("feed:abc")).toBe(2);
    expect(calls.listings).toBe(2);
  });
});
