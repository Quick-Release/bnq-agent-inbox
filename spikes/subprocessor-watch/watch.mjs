// PROTOTYPE, throwaway (#120). Watches Cloudflare's sub-processor feed and
// list pages, and decides whether a change needs an issue. No dependencies.
//
// Pure part: parseFeed, parseTables, check(state, snapshot, now) -> result,
// renderIssue(event). IO part: fetchSnapshot(). The pure part is what a real
// watch would keep.

export const FEED_URL = "https://www.cloudflare.com/gdpr/subprocessors/rss.xml/";
export const PAGES = {
	services: "https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/",
	professional: "https://www.cloudflare.com/gdpr/subprocessors/professional-services/",
};

// Cloudflare DPA §4.3 / §4.4 (processing facts sheet) and ADR 0010's promises.
const DAY = 86_400_000;
export const TERMS = { cfNoticeDays: 30, cfObjectDays: 10, passOnDays: 2, orgObjectDays: 7 };

// Guards against false alarms: a feed or page that doesn't look like the one
// we know is a broken watch, never a sub-processor change.
const FEED_ANCHOR_GUID = "3XhZUtmtsM5xxfUylIgHv1"; // "RSS Feed Created", 2022
const MIN_FEED_ITEMS = 10;
const MIN_ROWS = { services: 15, professional: 3 };
const MAX_ROW_CHURN = 0.5; // more than half the rows changing = layout change
// Cloudflare may edit the page and post the feed item on different days: a
// second signal within this window is a comment on the first issue.
const FOLLOW_UP_DAYS = 14;

const decode = (s) =>
	s
		.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;|&#39;|&#x27;/g, "'")
		.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
// Collapse whitespace and Unicode look-alikes so a re-render isn't a change.
const norm = (s) =>
	decode(s)
		.normalize("NFKC")
		.replace(/[‐-―‑]/g, "-")
		.replace(/\s+/g, " ")
		.trim();

export function parseFeed(xml) {
	const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, body]) => {
		const tag = (t) => norm(body.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1] ?? "");
		return { guid: tag("guid"), title: tag("title"), pubDate: tag("pubDate"), description: tag("description") };
	});
	return items.filter((i) => i.guid);
}

export function parseTables(html) {
	const rows = [];
	for (const [tr] of html.matchAll(/<tr[\s\S]*?<\/tr>/g)) {
		const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => norm(m[1]));
		if (cells.length === 0) continue; // header row (<th>)
		// Two-column rows (affiliates) have no activity cell.
		const [name, activity, location] = cells.length >= 3 ? cells : [cells[0], "", cells[1] ?? ""];
		rows.push({ name, activity, location });
	}
	return rows;
}

const rowKey = (r) => `${r.name} | ${r.activity} | ${r.location}`;

// Sanity: returns a reason string if the snapshot can't be trusted.
export function insane(snapshot) {
	if (snapshot.feed.length < MIN_FEED_ITEMS) return `feed has ${snapshot.feed.length} items (expected at least ${MIN_FEED_ITEMS})`;
	if (!snapshot.feed.some((i) => i.guid === FEED_ANCHOR_GUID)) return "feed is missing its 2022 anchor item";
	for (const [page, min] of Object.entries(MIN_ROWS)) {
		const n = snapshot.tables[page]?.length ?? 0;
		if (n < min) return `${page} page has ${n} rows (expected at least ${min})`;
	}
	return null;
}

// state: { seen: string[] (feed guids), rows: {page: string[] row keys}, alerted: {key, at}[] }
// Returns { state, events, broken, notes }. events need an issue; broken needs a failed run.
export function check(state, snapshot, now) {
	const notes = [];
	const reason = insane(snapshot);
	if (reason) return { state, events: [], broken: reason, notes };

	if (!state) {
		// First run: baseline, never alarm on history.
		return {
			state: {
				seen: snapshot.feed.map((i) => i.guid).sort(),
				rows: Object.fromEntries(Object.entries(snapshot.tables).map(([p, rs]) => [p, rs.map(rowKey).sort()])),
				alerted: [],
			},
			events: [],
			broken: null,
			notes: [`baseline: ${snapshot.feed.length} feed items, ${Object.values(snapshot.tables).flat().length} rows`],
		};
	}

	const seen = new Set(state.seen);
	const newItems = snapshot.feed.filter((i) => !seen.has(i.guid));
	const gone = state.seen.filter((g) => !snapshot.feed.some((i) => i.guid === g));
	if (gone.length) notes.push(`feed items disappeared (ignored): ${gone.join(", ")}`);

	const added = [];
	const removed = [];
	const nextRows = {};
	for (const [page, rs] of Object.entries(snapshot.tables)) {
		const before = new Set(state.rows[page] ?? []);
		const after = new Set(rs.map(rowKey));
		nextRows[page] = [...after].sort();
		const a = rs.filter((r) => !before.has(rowKey(r)));
		const d = [...before].filter((k) => !after.has(k));
		if ((a.length + d.length) / Math.max(before.size, 1) > MAX_ROW_CHURN)
			return { state, events: [], broken: `${page} page: ${a.length} rows added, ${d.length} removed (layout change?)`, notes };
		added.push(...a.map((r) => ({ page, ...r })));
		removed.push(...d.map((k) => ({ page, key: k })));
	}

	const alerted = new Set(state.alerted.map((a) => a.key));
	const last = state.alerted.at(-1);
	const followUpOf = last && now - last.at < FOLLOW_UP_DAYS * DAY ? last.key : null;
	const events = [];
	const tableChange = added.length + removed.length > 0 ? { added, removed } : null;
	for (const item of newItems) {
		const key = `feed:${item.guid}`;
		if (!alerted.has(key)) events.push({ key, item, tableChange, detectedAt: now, followUpOf });
	}
	if (newItems.length === 0 && tableChange) {
		// The page changed with no feed item (Cloudflare forgot the feed, or edited a row).
		const key = `page:${[...added.map(rowKey), ...removed.map((r) => r.key)].sort().join(" / ")}`;
		if (!alerted.has(key)) events.push({ key, item: null, tableChange, detectedAt: now, followUpOf });
	}

	return {
		state: {
			seen: [...new Set([...state.seen, ...snapshot.feed.map((i) => i.guid)])].sort(),
			rows: nextRows,
			alerted: [...state.alerted, ...events.map((e) => ({ key: e.key, at: now }))],
		},
		events,
		broken: null,
		notes,
	};
}

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

export function deadlines(event) {
	const notice = event.item ? Date.parse(event.item.pubDate) : event.detectedAt;
	const cfObject = notice + TERMS.cfObjectDays * DAY;
	const passOn = event.detectedAt + TERMS.passOnDays * DAY;
	const orgObject = passOn + TERMS.orgObjectDays * DAY;
	return {
		notice: iso(notice),
		earliestStart: iso(notice + TERMS.cfNoticeDays * DAY),
		cfObject: iso(cfObject),
		passOn: iso(passOn),
		orgObject: iso(Math.min(orgObject, cfObject - DAY)),
		compressed: orgObject > cfObject - DAY,
		lateDetection: event.detectedAt - notice > DAY,
	};
}

export function renderIssue(event) {
	const d = deadlines(event);
	const what = event.item ? event.item.description.replace(/\s*Details (available )?at https?:\S+/, "") : "The list pages changed without a feed item.";
	const title = `Sub-processor change: ${event.item?.title ?? "list page edited"} (pass on by ${d.passOn})`;
	const rows = (event.tableChange?.added ?? []).map((r) => `| added | ${r.name} | ${r.activity || "(affiliate)"} | ${r.location} | ${r.page} |`);
	const gone = (event.tableChange?.removed ?? []).map((r) => {
		const [name, activity, location] = r.key.split(" | ");
		return `| removed | ${name} | ${activity || "(affiliate)"} | ${location} | ${r.page} |`;
	});
	const body = [
		`**Cloudflare says:** ${what}`,
		"",
		rows.length + gone.length
			? ["| | Sub-processor | Task | Location | Page |", "|---|---|---|---|---|", ...rows, ...gone].join("\n")
			: "_No row changed on the list pages yet: read the pages and fill in the sub-processor, task and location by hand._",
		"",
		"| Date | What |",
		"|---|---|",
		`| ${d.notice} | Cloudflare's notice (feed date) |`,
		`| **${d.passOn}** | **Pass on to every organization** (2 days from detection) |`,
		`| ${d.orgObject} | Organizations' objections due${d.compressed ? " (**shortened**: must land before our deadline to Cloudflare)" : " (7 days)"} |`,
		`| **${d.cfObject}** | **Our objection to Cloudflare due** (10 days from its notice) |`,
		`| ${d.earliestStart} | Earliest start of the new sub-processor (30 days from notice); an objector's data is deleted before this |`,
		"",
		d.lateDetection ? "> ⚠️ Detected more than a day after Cloudflare's notice: the deadlines are tighter than usual.\n" : "",
		"- [ ] Decide whether it touches us (does it process customer data for a service we use?)",
		"- [ ] Send the notice (EN/PT) to every organization",
		"- [ ] Record objections; raise any with Cloudflare before the deadline",
		"- [ ] If unresolved: offboarding runbook before the start date",
		"",
		`<!-- subprocessor-watch key: ${event.key} -->`,
	].join("\n");
	return { title, body };
}

const UA = "subprocessor-watch (prototype)";
async function get(url) {
	const res = await fetch(url, { headers: { "user-agent": UA, accept: "*/*" }, signal: AbortSignal.timeout(30_000) });
	if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
	return res.text();
}

export async function fetchSnapshot() {
	const [xml, services, professional] = await Promise.all([get(FEED_URL), get(PAGES.services), get(PAGES.professional)]);
	return { feed: parseFeed(xml), tables: { services: parseTables(services), professional: parseTables(professional) } };
}
