/**
 * Is the board-check record whole? The Hiring Pulse's four questions of
 * data/board-checks/, as pure functions (scripts/check-board-checks.mjs runs
 * them in the tracker collection, scripts/data-health.mjs once a day from
 * outside it).
 *
 * WHY
 * ---
 * The Pulse compares two days only when both exist, both were collected under
 * the same labelled method, and a board was read completely on both. Each of
 * those failed quietly in autumn 2026, and the day files are immutable, so
 * every failure that is not caught on the day is permanent:
 *
 *   - five days have no file at all. Two were collections refused at the
 *     publication gate for an unrelated file (the economic backdrop), with
 *     the board checks already written; nothing outside the run said so.
 *   - three fingerprints ran unlabelled for seventeen days, because the suite
 *     that would have failed was in no workflow's list. 40 of 57 days were
 *     method breaks on weekly readings.
 *   - on 14 November 64 boards failed at once (149 read completely against
 *     about 210), a day no comparison can use.
 *
 * WHAT IT FLAGS
 * -------------
 *   missing-day             a date from the first day file through `through`
 *                           with no file, unless KNOWN_GAPS or the Actions
 *                           record (data/board-check-gaps.json) explains it. A gap
 *                           is acknowledged in a reviewed diff, the same way a
 *                           fingerprint is, and never by writing a file for it.
 *   unreadable-day          a day file that does not parse
 *   no-fingerprint          a day file that does not say what code collected it
 *   unlabelled-fingerprint  a day file, or the code on disk, whose fingerprint
 *                           is not in lib/collection-method.json
 *   registry-unpublished    data/collection-methods.json differs from the
 *                           registry, so the site would resolve stale labels
 *   stale                   the newest day file is older than STALE_HOURS
 *   coverage-drop           the newest day read completely (`ok`) far fewer
 *                           boards than the trailing median of healthy days
 *                           (COVERAGE), and it is new or worse than the day
 *                           before. The same collapse persisting, no worse,
 *                           is `coverage-degraded` in `degraded`: reported
 *                           every run, never red (December 2026: Workday)
 *
 * Every one is a problem, not a warning: each costs comparisons, and a run
 * that is red is the only alert this repository has (GitHub mails the owner).
 * None stops a publication. The collection publishes first and turns red
 * after, so a flagged day is still recorded. None of the DEGRADED_DAY_CODES
 * stops a collection either (gateProblems): see the note above it.
 */

/**
 * Days with no file, each explained from the runs' own logs (the Actions API,
 * 27 November 2026). None can be recovered: no artefact of any of these runs
 * holds the day's checks. The handoff artifact is uploaded only after the
 * publication gate passes and is kept three days; no run log prints the file.
 * A day is never reconstructed from neighbouring days or from the feed.
 */
export const KNOWN_GAPS = {
  '2026-09-26':
    'before the Pulse\'s first clean day (27 Sep). The publication branch of PR #82 was rebuilt from main by the 27 Sep runs before observations were immutable (G3); its final head holds 25 and 27 Sep only, and the handoff artifact has expired',
  '2026-10-10':
    'run 38053897894 failed in the collector suites (a fixture #129 did not update) before the sync ran; no collection happened. Runs on 11 Oct failed the same way until it was fixed',
  '2026-11-17':
    'run 44125255731 failed in the collector suites (funds-explorer, a 13F book written by the open-data run) before the sync ran; no collection happened. Fixed by #330 (--producer tracker)',
  '2026-11-20':
    'run 44765901827 collected and wrote the day\'s checks (227 ok, 3 partial, 3 failed, per its log), then the publication gate refused the run because the economic backdrop (sync_econ.py: the IMF datamapper API answered 404) was "missing from this run"; the artifact is uploaded only after the gate, so nothing kept the file. The econ and premium files are now optional for the gate',
  '2026-11-21':
    'runs 44916246932 and 44954617019 each collected (230 ok, 3 partial, 2 failed) and were refused at the gate exactly as on 20 Nov (IMF API 404); nothing kept the file. Two dispatches on 22 Nov failed the same way (429) before run 45034923582 published 22 Nov',
  '2026-12-01':
    'GitHub started no scheduled run of Collect and build that UTC day: run 46497622617 (30 Nov 19:39) was followed by run 46802133637 (2 Dec 03:22), so nothing was collected and there is no artefact to recover. GitHub was starting the 06:30 schedule 9 to 21 hours late that fortnight, so a late start crossed midnight',
  '2026-12-03':
    'run 47063344073 failed in the collector suites before the sync ran: board-check-health asserted the live record, and 1 Dec (no run) and 2 Dec (a correctly flagged Workday collapse) were not yet acknowledged, so the gate refused every later collection. No collection happened. The gate now asserts only what a missed day cannot cause (gateProblems)',
  '2026-12-04':
    'run 47362880656 failed in the collector suites before the sync ran, exactly as on 3 Dec. No collection happened',
  '2026-12-05':
    'runs 47538745996 (15:52) and 47579549389 (22:55) each failed in "Test the collector\'s classifiers and pagination" (board-check-health, 46 of 47 suites passed) before the sync ran, exactly as on 3 and 4 Dec. No collection happened. Fixed by #406',
  '2026-12-29':
    'runs 52551257965, 52615210397 and 52639745454 failed in the collector suites before the sync ran: #512 added a line Python 3.11 cannot parse (scripts/precedent_transactions/database.py). No collection happened. Fixed by #530',
  '2026-12-30':
    'runs 52697998115, 52771965588, 52799227549, 52836870836 and 52864854008 failed in the collector suites before the sync ran: #512 added a line Python 3.11 cannot parse (scripts/precedent_transactions/database.py). No collection happened. Fixed by #530',
};

/**
 * Gaps explained from the Actions record rather than by hand
 * (lib/gap-evidence.mjs, written to data/board-check-gaps.json by the
 * collection). A day with no run at all, or whose every run failed before the
 * sync started, is a known cause and needs no reviewed diff; only a day the
 * record cannot explain stays a problem. KNOWN_GAPS (above) wins where both
 * speak, being a person's reading of the same evidence.
 */
export const EXPLAINED_CAUSES = ['no-run', 'failed-before-collection', 'collected-not-published'];

/**
 * What a missed or degraded day causes: a gap, a stale record, a collapse in
 * coverage. Each is a red signal (the collection's `board-checks` job after
 * publication, and the daily data-health run), never a reason to stop the next
 * collection. From 2 to 4 December 2026 a suite that asserted the live record
 * ran before collection: one correctly flagged day stopped every later run,
 * and each stopped run became a new permanent gap. A gate that stops on a gap
 * manufactures gaps.
 */
export const DEGRADED_DAY_CODES = ['missing-day', 'stale', 'coverage-drop'];

/**
 * The problems that may stop a collection before it starts: those the code or
 * the registry causes (an unlabelled fingerprint, an unpublished registry, an
 * unreadable or unsigned file), which a person fixes in a reviewed diff and
 * which collecting under would make worse.
 */
export function gateProblems(result) {
  return result.problems.filter((p) => !DEGRADED_DAY_CODES.includes(p.code));
}

/** How old the newest day file may be. The collection is daily but GitHub has started it up to twelve hours late; 48h is a day missed outright plus that. */
export const STALE_HOURS = 48;

/**
 * Whether today's board checks are late enough to be worth an alert now,
 * while the day can still be collected, rather than tomorrow, as a missing
 * day that never can be.
 *
 * boardCheckHealth judges the record through yesterday, because the check
 * from outside (scripts/data-health.mjs) runs before GitHub has always
 * started today's collection. So a UTC day with no run was first named the
 * next evening, when its board checks were already lost: 29 December 2026 was
 * reported at 22:57 on the 30th. The tracker watchdog
 * (scripts/collection-watchdog.mjs) restarts a day from 16:00 UTC; if the
 * day's file is still not on main at TODAY_DUE_HOUR, that has not worked (the
 * watchdog's own schedule dropped too, its starts failing, or publication
 * stuck), and a person has the rest of the day to start one. Returns a
 * problem ({ code: 'today-due', date, detail }) or null. Pure.
 */
export const TODAY_DUE_HOUR = 20;
export function todayDue({ dates = [], now = new Date(), dueHour = TODAY_DUE_HOUR } = {}) {
  const today = iso(now);
  if (now.getUTCHours() < dueHour || dates.includes(today)) return null;
  const latest = [...dates].sort().at(-1) ?? 'none';
  return {
    code: 'today-due',
    date: today,
    detail: `no board-check file for ${today} on main at ${now.toISOString().slice(11, 16)} UTC (newest ${latest}); the day is lost at midnight unless a collection runs and publishes before then. Read the Collect and build and Tracker watchdog runs, and start build-samples.yml by hand if nothing is running`,
  };
}

/**
 * Coverage: the newest day's `ok` boards against the median of up to `window`
 * earlier days, flagged when below `ratio` of it AND at least `minDrop` boards
 * down. Calibrated on 25 Sep to 26 Nov 2026: day to day the count moves by one
 * to three boards and steps up when the registry grows; 14 November (149
 * against a trailing median of 210) is the one collapse, and the only day this flags.
 * The absolute floor keeps a registry of a few dozen boards from flagging a
 * one-board wobble. Fewer than `minDays` earlier days and nothing is said.
 */
export const COVERAGE = { window: 14, minDays: 5, ratio: 0.85, minDrop: 10, worsenBy: 10 };

const DAY_MS = 86_400_000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

function datesBetween(from, to) {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) out.push(iso(t));
  return out;
}

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * The coverage verdict for each of `days` (sorted by date, parsed), in order.
 *
 * Each day is judged against the median of up to `window` earlier days that
 * were not themselves flagged. Until December 2026 the baseline was every
 * earlier day, so a collapse that lasted (Workday's challenge from 2 December)
 * dragged its own baseline down and, after a week, stopped being flagged
 * while coverage stayed degraded. Measured against healthy days only, a
 * lasting collapse stays visible for as long as it lasts.
 */
export function coverageSeries(days, opts = COVERAGE) {
  const usable = days.filter((d) => d.file && Number.isFinite(d.file.counts?.ok));
  const out = [];
  const healthy = [];
  for (const d of usable) {
    const ok = d.file.counts.ok;
    const before = healthy.slice(-opts.window);
    if (before.length < opts.minDays) {
      out.push({ date: d.date, ok, median: null, flagged: false });
      healthy.push(ok);
      continue;
    }
    const med = median(before);
    const flagged = ok < opts.ratio * med && med - ok >= opts.minDrop;
    out.push({ date: d.date, ok, median: med, flagged });
    if (!flagged) healthy.push(ok);
  }
  return out;
}

/**
 * The coverage verdict for the newest of `days`, and whether a flagged day is
 * new, persisting or worsening.
 *
 *   new         the day before it was not flagged: a new collapse, red
 *   worsening   the day before was flagged and this day read `worsenBy` or
 *               more fewer boards completely: red again
 *   persisting  the day before was flagged and this day is no worse: the
 *               same known condition, reported as degraded coverage every
 *               run without turning each one red
 */
export function coverageVerdict(days, opts = COVERAGE) {
  const series = coverageSeries(days, opts);
  if (!series.length) return null;
  const latest = series[series.length - 1];
  if (!latest.flagged) return latest;
  const prev = series.length > 1 ? series[series.length - 2] : null;
  const trend = !prev?.flagged ? 'new' : latest.ok <= prev.ok - opts.worsenBy ? 'worsening' : 'persisting';
  return { ...latest, trend, previous: prev ? { date: prev.date, ok: prev.ok } : null };
}

/**
 * @param days                [{ date, file }] where file is the parsed day file, or null if unreadable
 * @param registry            lib/collection-method.json, parsed
 * @param publishedMatches    whether data/collection-methods.json equals the registry
 * @param currentFingerprint  the code on disk, when the caller is the collection (optional)
 * @param through             the last date a file is due for (YYYY-MM-DD)
 * @param now                 Date
 * @param gaps                KNOWN_GAPS, injectable for tests
 */
export function boardCheckHealth({ days, registry, publishedMatches = true, currentFingerprint, through, now = new Date(), gaps = KNOWN_GAPS, explained = {} }) {
  const problems = [];
  // Known conditions, reported and never red: persisting degraded coverage.
  const degraded = [];
  // Gaps the Actions record explains (lib/gap-evidence.mjs), by date.
  const gapsExplained = [];
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const have = new Set(sorted.map((d) => d.date));
  const labelled = registry?.fingerprints ?? {};

  if (!sorted.length) {
    problems.push({ code: 'missing-day', detail: 'there are no board-check files at all' });
    return { problems, degraded, latest: null, coverage: null, gapsAcknowledged: [], gapsExplained };
  }

  const gapsAcknowledged = [];
  for (const date of datesBetween(sorted[0].date, through)) {
    if (have.has(date)) continue;
    if (gaps[date]) gapsAcknowledged.push(date);
    else if (EXPLAINED_CAUSES.includes(explained?.[date]?.cause)) gapsExplained.push({ date, cause: explained[date].cause, detail: explained[date].detail });
    else problems.push({ code: 'missing-day', detail: `no board-check file for ${date}; find out why from that day's run, then recover it from a genuine artefact of that run or record the reason in KNOWN_GAPS (lib/board-check-health.mjs)${explained?.[date] ? `; the Actions record says: ${explained[date].detail}` : '; the Actions record does not explain it'}` });
  }

  for (const { date, file } of sorted) {
    if (!file) {
      problems.push({ code: 'unreadable-day', detail: `data/board-checks/${date}.json is not readable JSON` });
      continue;
    }
    if (!file.fingerprint) problems.push({ code: 'no-fingerprint', detail: `data/board-checks/${date}.json does not carry the fingerprint of the code that collected it` });
    else if (!labelled[file.fingerprint]) {
      problems.push({ code: 'unlabelled-fingerprint', detail: `${date} was collected by fingerprint ${file.fingerprint}, which lib/collection-method.json does not label; run node scripts/collection-method.mjs --fingerprint ${file.fingerprint} --new-method|--same-as <fp> --note "..."` });
    }
  }
  if (currentFingerprint && !labelled[currentFingerprint]) {
    problems.push({ code: 'unlabelled-fingerprint', detail: `the collector's code (fingerprint ${currentFingerprint}) is not labelled; every day it runs compares with nothing until it is. Run node scripts/collection-method.mjs` });
  }
  if (!publishedMatches) {
    problems.push({ code: 'registry-unpublished', detail: 'data/collection-methods.json differs from lib/collection-method.json; run node scripts/collection-method.mjs --publish' });
  }

  const latest = sorted[sorted.length - 1];
  const stamp = Date.parse(latest.file?.checkedAt ?? `${latest.date}T00:00:00Z`);
  const ageHours = Math.round((now.getTime() - stamp) / 3_600_000);
  if (!Number.isFinite(stamp) || ageHours > STALE_HOURS) {
    problems.push({ code: 'stale', detail: `the newest board-check file is ${latest.date}, ${ageHours}h old, past ${STALE_HOURS}h` });
  }

  const coverage = coverageVerdict(sorted);
  if (coverage?.flagged) {
    const base = `${coverage.date} read ${coverage.ok} boards completely against a trailing median of ${coverage.median} healthy days; below ${COVERAGE.ratio * 100}% and ${COVERAGE.minDrop}+ boards down, so most comparisons with that day are lost`;
    if (coverage.trend === 'persisting') {
      degraded.push({ code: 'coverage-degraded', detail: `${base}. The same condition as ${coverage.previous.date} (${coverage.previous.ok}), no worse: reported, not red` });
    } else {
      problems.push({ code: 'coverage-drop', detail: `${base}. ${coverage.trend === 'new' ? 'A new collapse' : `Worse than ${coverage.previous.date} (${coverage.previous.ok}) by ${coverage.previous.ok - coverage.ok}`}` });
    }
  }
  return { problems, degraded, latest: latest.date, ageHours, coverage, gapsAcknowledged, gapsExplained };
}

/** Coverage in one word: `ok`, `degraded` (known, no worse) or `dropped` (new or worse). */
export function coverageState(result) {
  if (result?.problems?.some((p) => p.code === 'coverage-drop')) return 'dropped';
  if (result?.degraded?.some((d) => d.code === 'coverage-degraded')) return 'degraded';
  return 'ok';
}

/** The operator's table, for a job summary. */
export function healthSummary(result, title = 'Board-check record') {
  const lines = [`### ${title}`, ''];
  lines.push(`Newest day file: \`${result.latest ?? 'none'}\`${result.ageHours !== undefined ? ` (${result.ageHours}h old)` : ''}.`);
  if (result.coverage) {
    lines.push(`Boards read completely on ${result.coverage.date}: ${result.coverage.ok}${result.coverage.median !== null ? ` (trailing median ${result.coverage.median})` : ''}.`);
  }
  if (result.gapsAcknowledged?.length) lines.push(`Acknowledged gaps: ${result.gapsAcknowledged.join(', ')} (lib/board-check-health.mjs KNOWN_GAPS).`);
  if (result.gapsExplained?.length) lines.push(`Gaps explained by the Actions record: ${result.gapsExplained.map((g) => `${g.date} (${g.cause})`).join(', ')} (data/board-check-gaps.json).`);
  lines.push('');
  for (const d of result.degraded ?? []) lines.push(`- **${d.code}** (known, not red): ${d.detail}`);
  if (!result.problems.length && !(result.degraded ?? []).length) lines.push('No problems: every day is on file, every fingerprint is labelled and published, the record is fresh and coverage is normal.');
  else for (const p of result.problems) lines.push(`- **${p.code}**: ${p.detail}`);
  return lines.join('\n') + '\n';
}
