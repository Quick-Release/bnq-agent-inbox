# Sub-processor watch (PROTOTYPE)

Throwaway prototype for [Watch Cloudflare's sub-processor list and pass changes
on](https://github.com/Quick-Release/bnq-agent-inbox/issues/120). Lives only on
the `prototype/subprocessor-watch` branch; never merged.

- `watch.mjs`: the logic. `check(state, snapshot, now)` decides whether a fetch
  needs an issue, a comment on an earlier issue, or a failed run (broken
  watch); `renderIssue(event)` writes the issue. No dependencies.
- `scenarios.mjs`: fetches the live feed and both list pages once, then runs
  the cases: baseline, unchanged, cosmetic churn, a real change, the next run,
  lost state, page-only edit, a change split over two days, challenge page,
  redesign, missing table, removed feed item, late detection.
  `node spikes/subprocessor-watch/scenarios.mjs`
- `.github/workflows/prototype-subprocessor-watch.yml`: runs the scenarios on
  GitHub's runners (read-only, opens nothing).

Facts found on 2026-12-09:

- The feed has 16 items and is **not in date order** (the newest, 21 July
  2026, is last); GUIDs change format (UUID since 2026). State must be the
  set of seen GUIDs, not "the last item".
- The feed's descriptions are vague ("Details at …"); the sub-processor, task
  and location are only in the tables on `/cloudflare-services/` and
  `/professional-services/` (server-rendered HTML).
- Title dates and `pubDate` disagree (the September 19, 2023 item has
  `pubDate` 29 August 2023).
- The DPF items can't be polled: CURIA's case pages and the DPF List are
  JavaScript apps (the List's API is undocumented and answers 400/401); the
  Commission's answer and the 2027 review have no page.

## Verdict (2026-12-09, co-founders)

The watch works against the live feed and from GitHub's runners. Decided:
every 6 hours; state as JSON on an orphan `subprocessor-watch-state` branch
plus an issue-key guard; issue as prototyped plus the pre-filled EN/PT notice,
labelled `subprocessor-watch`, assigned to the user; DPF items by a monthly
checklist issue; notice text accepted; organizations' deadline capped one day
before ours; additions and replacements are sent, removals only recorded.
Full record: issue #120.
