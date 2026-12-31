#!/usr/bin/env node
/**
 * Has the tracker been collected lately? If not, start a collection, a few
 * times a day at most, and say so loudly when that is not enough.
 *
 *   node scripts/collection-watchdog.mjs --runs runs.json [--now ISO] [--output "$GITHUB_OUTPUT"]
 *
 * Run by .github/workflows/collection-watchdog.yml every three hours, from a
 * checkout of main (it reads data/opportunities.auto.json and
 * data/board-checks/) and the recent runs of build-samples.yml (the Actions
 * API's `workflow_runs`, saved to a file by the workflow).
 *
 * WHY
 * ---
 * GitHub does not guarantee a schedule. Over 20 November to 4 December 2026
 * it started the 06:30 tracker schedule 2 to 21 hours late, and on 1 December
 * not at all. #397 added a 14:15 backstop schedule, which covers a late or
 * dropped start, but two schedules can both be dropped, and a run that starts
 * and fails (a transient board, a GitHub hiccup at the merge) leaves the day
 * uncollected until tomorrow's schedule. Every uncollected day is a day the
 * Hiring Pulse can never compare, and a day the site's feed ages.
 *
 * WHAT IT DECIDES (watchdogDecision, pure)
 * ---------------------------------------
 *   none      the feed on main is younger than STALE_HOURS, or main already
 *             holds today's (UTC) board checks: today is collected
 *   wait      a collection is queued or running, or one started within
 *             SPACING_MINUTES: let it finish before judging
 *   dispatch  start build-samples.yml on main
 *   give-up   the feed is stale and this watchdog has already started
 *             MAX_PER_DAY collections today (UTC): stop asking, fail the run
 *             so GitHub tells the owner
 *
 * And separately, `failing`: the last FAILING_FROM finished collections all
 * failed while the feed is stale. The run then ends red whatever it decided,
 * after starting the collection it was going to start. From 29 to 31 December
 * 2026 nine collections failed in the same suite and this stayed green: GitHub
 * ran it only two or three times a day, so MAX_PER_DAY starts never fell in
 * one UTC day and it never gave up.
 *
 * Why it cannot loop or double-collect: it dispatches only when nothing is
 * queued or running, never within SPACING_MINUTES of the last start, at most
 * MAX_PER_DAY times a UTC day, and never once today's board checks are on
 * main; and build-samples.yml runs in one concurrency group that never
 * cancels, so a dispatch can only queue behind a run, not beside it.
 */

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const STALE_HOURS = 28;
export const MAX_PER_DAY = 3;
export const SPACING_MINUTES = 150;
/** One failure can be a board or GitHub; this many running is a fault a restart will not fix. */
export const FAILING_FROM = 2;
/** Who a dispatch from the watchdog runs as: the repository's GITHUB_TOKEN. */
export const WATCHDOG_ACTOR = 'github-actions[bot]';
const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];

/** How many of the newest finished runs failed in a row. A cancelled run says nothing either way. */
export function failuresInARow(runs = []) {
  const done = runs
    .filter((r) => r.status === 'completed' && r.conclusion !== 'cancelled' && r.conclusion !== 'skipped')
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const ok = done.findIndex((r) => r.conclusion === 'success');
  return ok === -1 ? done.length : ok;
}

/**
 * @param feedGeneratedAt  data/opportunities.auto.json's generatedAt on main (string, or null if unreadable)
 * @param haveToday        whether main holds data/board-checks/<today UTC>.json
 * @param runs             build-samples.yml's recent runs: [{ id, event, status, conclusion, created_at, triggering_actor: { login } }]
 * @param now              Date
 */
export function watchdogDecision({ feedGeneratedAt, haveToday = false, runs = [], now = new Date() }, opts = {}) {
  const { staleHours = STALE_HOURS, maxPerDay = MAX_PER_DAY, spacingMinutes = SPACING_MINUTES, actor = WATCHDOG_ACTOR } = opts;
  const stamp = Date.parse(feedGeneratedAt ?? '');
  const ageHours = Number.isFinite(stamp) ? (now.getTime() - stamp) / 3_600_000 : Infinity;
  const age = Number.isFinite(ageHours) ? `${Math.round(ageHours)}h` : 'unreadable';
  const today = now.toISOString().slice(0, 10);
  const mine = runs.filter((r) => r.event === 'workflow_dispatch' && (r.triggering_actor?.login ?? r.actor?.login) === actor && String(r.created_at).slice(0, 10) === today);
  const failures = failuresInARow(runs);
  const base = { ageHours: Number.isFinite(ageHours) ? Math.round(ageHours * 10) / 10 : null, dispatchedToday: mine.length, failures, failing: ageHours > staleHours && !haveToday && failures >= FAILING_FROM };

  if (ageHours <= staleHours) return { ...base, action: 'none', reason: `the feed on main is ${age} old, inside ${staleHours}h` };
  if (haveToday) return { ...base, action: 'none', reason: `main already holds today's (${today}) board checks` };
  const active = runs.filter((r) => ACTIVE.includes(r.status));
  if (active.length) return { ...base, action: 'wait', reason: `a collection is ${active[0].status} (run ${active[0].id}); judged again on the next check` };
  const latest = runs.map((r) => Date.parse(r.created_at)).filter(Number.isFinite).sort((a, b) => b - a)[0];
  if (latest !== undefined && now.getTime() - latest < spacingMinutes * 60_000) {
    return { ...base, action: 'wait', reason: `a collection started ${Math.round((now.getTime() - latest) / 60_000)} minutes ago; judged again after ${spacingMinutes}` };
  }
  if (mine.length >= maxPerDay) {
    return { ...base, action: 'give-up', reason: `the feed on main is ${age} old and ${mine.length} collections started by this watchdog today have not refreshed it; read those runs` };
  }
  return { ...base, action: 'dispatch', reason: `the feed on main is ${age} old (past ${staleHours}h) and no collection is running; starting one (${mine.length + 1} of ${maxPerDay} today)` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n) => {
    const i = process.argv.indexOf(`--${n}`);
    return i > -1 ? process.argv[i + 1] : undefined;
  };
  const now = arg('now') ? new Date(arg('now')) : new Date();
  if (Number.isNaN(now.getTime())) {
    console.error('--now must be an ISO timestamp');
    process.exit(2);
  }
  let feedGeneratedAt = null;
  try {
    feedGeneratedAt = JSON.parse(readFileSync('data/opportunities.auto.json', 'utf8')).generatedAt ?? null;
  } catch {
    /* unreadable: stale by definition */
  }
  const haveToday = existsSync(`data/board-checks/${now.toISOString().slice(0, 10)}.json`);
  let runs = [];
  const runsFile = arg('runs');
  if (runsFile) {
    const parsed = JSON.parse(readFileSync(runsFile, 'utf8'));
    runs = Array.isArray(parsed) ? parsed : parsed.workflow_runs ?? [];
  }
  const d = watchdogDecision({ feedGeneratedAt, haveToday, runs, now });
  const line = `${d.action}: ${d.reason}`;
  if (d.action === 'give-up') console.log(`::error title=Tracker not collected::${line}`);
  else if (d.action === 'dispatch') console.log(`::warning title=Tracker collection started by the watchdog::${line}`);
  else console.log(line);
  if (d.failing) console.log(`::error title=Tracker collections keep failing::the last ${d.failures} collections failed and the feed is ${d.ageHours ?? 'an unknown number of'} hours old; read the newest Collect and build run`);
  const out = arg('output');
  if (out) appendFileSync(out, `action=${d.action}\nfailing=${d.failing}\n`);
}
