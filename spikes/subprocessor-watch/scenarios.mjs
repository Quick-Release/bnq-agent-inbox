// PROTOTYPE, throwaway (#120). Fetches the live feed and pages once, then
// pushes them through the watch in the cases that matter. Prints PASS/FAIL
// per scenario and the issue a real change would open.
//   node spikes/subprocessor-watch/scenarios.mjs
import { check, fetchSnapshot, renderIssue } from "./watch.mjs";

const live = await fetchSnapshot();
const clone = (s) => structuredClone(s);
const now = Date.now();
const HOUR = 3_600_000;
let failed = 0;

function expect(name, result, want) {
	const got = { events: result.events.length, broken: Boolean(result.broken) };
	const ok = got.events === want.events && got.broken === want.broken;
	if (!ok) failed++;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${got.events} issue(s)${result.broken ? `, broken: ${result.broken}` : ""}${result.notes.length ? ` [${result.notes.join("; ")}]` : ""}`);
	return result;
}

console.log(`live: ${live.feed.length} feed items, services ${live.tables.services.length} rows, professional ${live.tables.professional.length} rows\n`);

// 1. First run on the live feed: baseline only, no alarm on 16 old items.
const base = expect("first run seeds, no alarm", check(null, live, now), { events: 0, broken: false });

// 2. Next run, nothing changed.
expect("unchanged live feed", check(base.state, live, now + HOUR), { events: 0, broken: false });

// 3. Cosmetic churn: items reordered, whitespace and entities re-rendered,
//    pubDate re-stamped, rows reordered. Must not alarm.
const cosmetic = clone(live);
cosmetic.feed.reverse();
cosmetic.feed[3].description = `  ${cosmetic.feed[3].description.replace(/ /g, "  ")} `.trim();
cosmetic.feed[5].pubDate = new Date().toUTCString();
cosmetic.tables.services.reverse();
expect("reordered and re-stamped", check(base.state, cosmetic, now + HOUR), { events: 0, broken: false });

// 4. A real change: Cloudflare adds a feed item (placed in the middle, as the
//    live feed isn't date-ordered) and a row on the services page.
const changed = clone(live);
const notice = new Date(now - 5 * HOUR);
changed.feed.splice(4, 0, {
	guid: "prototype-0000-new-item",
	title: notice.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }),
	pubDate: notice.toUTCString(),
	description: "Added Example Analytics GmbH for Workers Logs. Details at https://www.cloudflare.com/gdpr/subprocessors/",
});
changed.tables.services.push({ name: "Example Analytics GmbH", activity: "Cloudflare Developer Platform (Workers Logs)", location: "Germany, United States" });
const hit = expect("new item + new row", check(base.state, changed, now), { events: 1, broken: false });

// 5. The next scheduled run sees the same change: no duplicate.
const again = expect("same change, next run", check(hit.state, changed, now + HOUR), { events: 0, broken: false });

// 5b. Same change, but the state wasn't saved (run crashed after opening the
//     issue). Dedup then has to come from the issue's key: shown by a
//     duplicate here, which the issue-search guard in the workflow stops.
expect("same change, state lost (needs issue-key guard)", check(base.state, changed, now + HOUR), { events: 1, broken: false });

// 6. Page edited, no feed item (Cloudflare forgot the feed, or moved a location).
const pageOnly = clone(live);
pageOnly.tables.professional[0] = { ...pageOnly.tables.professional[0], location: "United States, India" };
const po = expect("page edited without feed item", check(base.state, pageOnly, now), { events: 1, broken: false });
expect("page edit, next run", check(po.state, pageOnly, now + HOUR), { events: 0, broken: false });

// 7. Broken fetches: a challenge page, an empty feed, a redesigned page.
const challenge = clone(live);
challenge.feed = [];
expect("feed replaced by a challenge page", check(base.state, challenge, now), { events: 0, broken: true });
const redesign = clone(live);
redesign.tables.services = redesign.tables.services.map((r) => ({ ...r, location: `${r.location} ` + "x" }));
expect("page redesign changes every row", check(base.state, redesign, now), { events: 0, broken: true });
const shrunk = clone(live);
shrunk.tables.professional = [];
expect("table missing", check(base.state, shrunk, now), { events: 0, broken: true });

// 8. A feed item disappears (Cloudflare tidied the feed): note, no alarm.
const tidied = clone(live);
tidied.feed.pop();
expect("feed item removed", check(base.state, tidied, now), { events: 0, broken: false });

// 9. One change, two signals: the page on day 1, the feed item on day 2.
//    Must be one issue plus a comment, not two issues.
const day1 = clone(live);
day1.tables.services.push({ name: "Example Analytics GmbH", activity: "Workers Logs", location: "Germany" });
const d1 = expect("split change, day 1 (page)", check(base.state, day1, now), { events: 1, broken: false });
const day2 = clone(day1);
day2.feed.push({ guid: "prototype-split", title: "x", pubDate: new Date(now).toUTCString(), description: "Added Example Analytics GmbH." });
const d2 = expect("split change, day 2 (feed)", check(d1.state, day2, now + 24 * HOUR), { events: 1, broken: false });
const linked = d2.events[0].followUpOf === d1.events[0].key;
if (!linked) failed++;
console.log(`${linked ? "PASS" : "FAIL"}  split change, day 2 is a comment on day 1's issue, not a new issue`);

// 10. Late detection: the notice is 6 days old when we first see it.
const late = clone(changed);
late.feed[4].pubDate = new Date(now - 6 * 24 * HOUR).toUTCString();
const lateHit = check(base.state, late, now);

console.log(`\n--- issue for scenario 4 ---\n`);
const issue = renderIssue(hit.events[0]);
console.log(`# ${issue.title}\n\n${issue.body}`);
console.log(`\n--- issue for scenario 9 (late detection) ---\n`);
const lateIssue = renderIssue(lateHit.events[0]);
console.log(`# ${lateIssue.title}\n\n${lateIssue.body}`);

console.log(`\n${failed ? `${failed} FAILED` : "all scenarios pass"}`);
process.exit(failed ? 1 : 0);
