/**
 * Why a day has no board-check file, read from the Actions record.
 *
 * WHY
 * ---
 * Until December 2026 every missing day needed a reviewed change to
 * KNOWN_GAPS (lib/board-check-health.mjs) before the record stopped being
 * red, and the evidence was always the same two or three facts from the
 * Actions API: no run started that UTC day, or every run that started failed
 * before the sync. Three such days (3, 4 and 5 December) each waited on a
 * code change. Those facts are machine-readable, so the collection reads them
 * itself and writes what it found to data/board-check-gaps.json. A gap the
 * record explains is reported, not red; a gap it cannot explain (a run that
 * collected and published, and still no file) stays a problem for a person.
 *
 * CAUSES
 *   no-run                    GitHub started no run of Collect and build that
 *                             UTC day (the scheduler dropped both schedules)
 *   failed-before-collection  every run that started failed before the sync
 *                             step began: nothing was collected
 *   collected-not-published   a run collected, and publication did not finish
 *   unexplained               none of the above: a person must look
 *
 * An entry, once written, is never rewritten: run logs expire after 90 days
 * and the first reading is the one made while the evidence existed.
 *
 * Pure: the caller fetches the runs and their jobs.
 */

export const GAPS_PATH = 'data/board-check-gaps.json';
export const GAPS_VERSION = 1;

/** The sync step's name in build-samples.yml; a run that never began it collected nothing. */
export const SYNC_STEP = 'Sync the opportunity tracker from public ATS boards';
export const COLLECT_JOB = 'Collect and validate';
export const PUBLISH_JOB_PREFIX = 'Publish';

const dayOf = (iso) => (typeof iso === 'string' ? iso.slice(0, 10) : null);

/**
 * What one run did, from its jobs.
 * @returns {'failed-before-collection'|'collected-not-published'|'published'|'not-collecting'|'in-progress'}
 */
export function runOutcome(run, jobs) {
  if (run?.status && run.status !== 'completed') return 'in-progress';
  const collect = (jobs ?? []).find((j) => j.name === COLLECT_JOB);
  // The `due` job decided the day was collected already, or the run was
  // cancelled before collect started.
  if (!collect || collect.conclusion === 'skipped') return 'not-collecting';
  const sync = (collect.steps ?? []).find((s) => s.name === SYNC_STEP);
  const began = sync && sync.conclusion && sync.conclusion !== 'skipped';
  if (!began) return 'failed-before-collection';
  const publish = (jobs ?? []).find((j) => typeof j.name === 'string' && j.name.startsWith(PUBLISH_JOB_PREFIX));
  if (collect.conclusion === 'success' && publish && publish.conclusion === 'success') return 'published';
  return 'collected-not-published';
}

/** The failing step of a run's collect job, for the record. */
function failedStep(jobs) {
  const collect = (jobs ?? []).find((j) => j.name === COLLECT_JOB);
  return (collect?.steps ?? []).find((s) => s.conclusion === 'failure')?.name ?? null;
}

/**
 * Explain one missing day.
 *
 * @param date     YYYY-MM-DD (UTC)
 * @param runs     build-samples.yml runs on main, each { id, run_started_at|created_at, status, conclusion, event }
 * @param jobsFor  (runId) => the run's jobs, each { name, conclusion, steps: [{ name, conclusion }] }
 * @returns {{ cause, detail, runs: number[] } | null}  null while a run that day is still going
 */
export function explainGap(date, runs, jobsFor) {
  const that = (runs ?? []).filter((r) => dayOf(r.run_started_at ?? r.created_at) === date);
  if (!that.length) {
    return { cause: 'no-run', detail: `GitHub started no run of Collect and build on ${date} (UTC)`, runs: [] };
  }
  const outcomes = that.map((r) => ({ id: r.id, outcome: runOutcome(r, jobsFor(r.id)), step: failedStep(jobsFor(r.id)), at: r.run_started_at ?? r.created_at }));
  if (outcomes.some((o) => o.outcome === 'in-progress')) return null;
  const ids = outcomes.map((o) => o.id);
  const describe = (o) => `run ${o.id} (${String(o.at).slice(11, 16)}Z)${o.step ? ` failed at "${o.step}"` : ''}`;
  if (outcomes.every((o) => o.outcome === 'failed-before-collection' || o.outcome === 'not-collecting')) {
    if (outcomes.every((o) => o.outcome === 'not-collecting')) {
      return { cause: 'unexplained', detail: `every run on ${date} decided the day was already collected (${outcomes.map(describe).join('; ')}), yet there is no file`, runs: ids };
    }
    return { cause: 'failed-before-collection', detail: `every run on ${date} failed before the sync began: ${outcomes.map(describe).join('; ')}`, runs: ids };
  }
  if (outcomes.some((o) => o.outcome === 'collected-not-published') && !outcomes.some((o) => o.outcome === 'published')) {
    return { cause: 'collected-not-published', detail: `a run on ${date} collected and did not publish: ${outcomes.map(describe).join('; ')}`, runs: ids };
  }
  return { cause: 'unexplained', detail: `a run on ${date} collected and published (${outcomes.map(describe).join('; ')}), yet there is no file`, runs: ids };
}

/** Dates from `from` through `to` (inclusive) with no board-check file. */
export function missingDays(have, from, to) {
  const out = [];
  const set = new Set(have);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (!set.has(d)) out.push(d);
  }
  return out;
}

/**
 * The record after this run: existing entries kept as they were, new
 * explanations added. A day still in progress is left for a later run.
 */
export function mergeGaps(previous, found, now) {
  const gaps = { ...(previous?.v === GAPS_VERSION ? previous.gaps ?? {} : {}) };
  let added = 0;
  for (const [date, entry] of Object.entries(found)) {
    if (!entry || gaps[date]) continue;
    gaps[date] = { ...entry, recorded: now.toISOString() };
    added += 1;
  }
  return {
    record: { v: GAPS_VERSION, updatedAt: now.toISOString(), gaps: Object.fromEntries(Object.entries(gaps).sort(([a], [b]) => a.localeCompare(b))) },
    added,
  };
}
