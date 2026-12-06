/**
 * Missing board-check days explained from the Actions record, and the
 * tracker's state in one word.
 *
 *   node scripts/__tests__/gap-evidence.test.mjs
 *
 * Pure, then the CLI over a temporary checkout with runs and jobs from files.
 * The cases are December 2026's: 1 Dec (no run), 3 to 5 Dec (every run failed
 * in the suites before the sync), a run that collected and did not publish,
 * and a day the record cannot explain. Then the coverage rule: a new collapse
 * is red, the same collapse persisting is reported and not red, and a worse
 * one is red again.
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { COLLECT_JOB, SYNC_STEP, explainGap, mergeGaps, missingDays, runOutcome } from '../../lib/gap-evidence.mjs';
import { boardCheckHealth, coverageState, coverageVerdict, KNOWN_GAPS } from '../../lib/board-check-health.mjs';
import { TRACKER_STATUSES, trackerStatus } from '../../lib/run-status.mjs';
import { validGaps } from '../explain-gaps.mjs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  ok ? (pass += 1) : (fail += 1);
};

const steps = (failedAt) => {
  const names = ['Offline checks', "Test the collector's classifiers and pagination", SYNC_STEP, 'Stage the collection'];
  const i = failedAt ? names.indexOf(failedAt) : -1;
  return names.map((name, k) => ({ name, conclusion: i < 0 ? 'success' : k < i ? 'success' : k === i ? 'failure' : 'skipped' }));
};
const jobsOf = { failedSuites: [{ name: COLLECT_JOB, conclusion: 'failure', steps: steps("Test the collector's classifiers and pagination") }, { name: 'Publish', conclusion: 'skipped' }],
  collectedUnpublished: [{ name: COLLECT_JOB, conclusion: 'success', steps: steps() }, { name: 'Publish / Open and merge the data pull request', conclusion: 'failure' }],
  published: [{ name: COLLECT_JOB, conclusion: 'success', steps: steps() }, { name: 'Publish / Open and merge the data pull request', conclusion: 'success' }],
  syncFailed: [{ name: COLLECT_JOB, conclusion: 'failure', steps: steps(SYNC_STEP) }],
  notDue: [{ name: COLLECT_JOB, conclusion: 'skipped', steps: [] }] };
const run = (id, at, o = {}) => ({ id, run_started_at: at, created_at: at, status: 'completed', conclusion: 'failure', event: 'schedule', ...o });

// ── one run's outcome ───────────────────────────────────────────────────
eq('a run that failed in the suites never began the sync', runOutcome(run(1, 'x'), jobsOf.failedSuites), 'failed-before-collection');
eq('a run whose sync failed did collect (partly) and did not publish', runOutcome(run(1, 'x'), jobsOf.syncFailed), 'collected-not-published');
eq('a run that collected and whose publication failed', runOutcome(run(1, 'x'), jobsOf.collectedUnpublished), 'collected-not-published');
eq('a run that published', runOutcome(run(1, 'x'), jobsOf.published), 'published');
eq('a run whose due job stood it down', runOutcome(run(1, 'x'), jobsOf.notDue), 'not-collecting');
eq('a run still going', runOutcome(run(1, 'x', { status: 'in_progress' }), []), 'in-progress');

// ── one day ─────────────────────────────────────────────────────────────
const RUNS = [
  run(46497622617, '2026-11-30T19:39:29Z', { conclusion: 'success' }),
  run(46802133637, '2026-12-02T03:22:52Z'),
  run(47063344073, '2026-12-03T08:04:58Z'),
  run(47538745996, '2026-12-05T15:52:53Z'),
  run(47579549389, '2026-12-05T22:55:07Z'),
  run(50000000001, '2026-12-08T10:00:00Z'),
  run(50000000002, '2026-12-09T10:00:00Z'),
  run(50000000003, '2026-12-10T10:00:00Z', { status: 'in_progress', conclusion: null }),
];
const JOBS = { 47063344073: jobsOf.failedSuites, 47538745996: jobsOf.failedSuites, 47579549389: jobsOf.failedSuites, 50000000001: jobsOf.collectedUnpublished, 50000000002: jobsOf.published };
const jobsFor = (id) => JOBS[id] ?? [];
eq('1 Dec: no run started that UTC day', explainGap('2026-12-01', RUNS, jobsFor), { cause: 'no-run', detail: 'GitHub started no run of Collect and build on 2026-12-01 (UTC)', runs: [] });
const d5 = explainGap('2026-12-05', RUNS, jobsFor);
eq('5 Dec: both runs failed before the sync', [d5.cause, d5.runs], ['failed-before-collection', [47538745996, 47579549389]]);
eq('...and the detail names each run, its start and the failing step', d5.detail, 'every run on 2026-12-05 failed before the sync began: run 47538745996 (15:52Z) failed at "Test the collector\'s classifiers and pagination"; run 47579549389 (22:55Z) failed at "Test the collector\'s classifiers and pagination"');
eq('a day whose run collected and did not publish', explainGap('2026-12-08', RUNS, jobsFor).cause, 'collected-not-published');
eq('a day whose run published, yet has no file, is unexplained', explainGap('2026-12-09', RUNS, jobsFor).cause, 'unexplained');
eq('a day with a run still going is left for a later run', explainGap('2026-12-10', RUNS, jobsFor), null);
eq('the days missing between two dates', missingDays(['2026-12-02', '2026-12-06'], '2026-12-01', '2026-12-06'), ['2026-12-01', '2026-12-03', '2026-12-04', '2026-12-05']);

// ── the record: kept, never rewritten ───────────────────────────────────
{
  const now = new Date('2026-12-07T06:40:00Z');
  const first = mergeGaps(null, { '2026-12-05': d5 }, now);
  eq('a new explanation is recorded with when', [first.added, first.record.gaps['2026-12-05'].cause, first.record.gaps['2026-12-05'].recorded], [1, 'failed-before-collection', now.toISOString()]);
  const again = mergeGaps(first.record, { '2026-12-05': { cause: 'unexplained', detail: 'later', runs: [] } }, new Date('2026-12-08T06:40:00Z'));
  eq('an entry once written is never rewritten', [again.added, again.record.gaps['2026-12-05'].cause], [0, 'failed-before-collection']);
}
eq('only well-formed entries cross between jobs', validGaps({ '2026-12-05': { cause: 'no-run', detail: 'x', runs: [1, 'two'] }, 'not-a-date': { cause: 'no-run' }, '2026-12-06': { cause: 'made-up' } }), { '2026-12-05': { cause: 'no-run', detail: 'x', runs: [1] } });
eq('5 December is in KNOWN_GAPS with its runs', /47538745996/.test(KNOWN_GAPS['2026-12-05'] ?? '') && /47579549389/.test(KNOWN_GAPS['2026-12-05']), true);

// ── the health check reads the record ───────────────────────────────────
const day = (date, ok) => ({ date, file: { fingerprint: 'fp', checkedAt: `${date}T07:00:00Z`, counts: { ok, partial: 0, failed: 0 } } });
const registry = { fingerprints: { fp: { method: 'm' } } };
{
  const days = [day('2026-12-08', 240), day('2026-12-10', 240)];
  const h = (explained) => boardCheckHealth({ days, registry, through: '2026-12-10', now: new Date('2026-12-10T08:00:00Z'), gaps: {}, explained });
  eq('a gap nothing explains is a problem', h({}).problems.map((p) => p.code), ['missing-day']);
  eq('a gap the Actions record explains is not', [h({ '2026-12-09': { cause: 'no-run', detail: 'none' } }).problems.length, h({ '2026-12-09': { cause: 'no-run', detail: 'none' } }).gapsExplained.map((g) => g.date)], [0, ['2026-12-09']]);
  eq('a gap the record calls unexplained still is a problem, and says what the record found', (() => { const r = h({ '2026-12-09': { cause: 'unexplained', detail: 'published, yet no file' } }); return [r.problems[0]?.code, /published, yet no file/.test(r.problems[0]?.detail)]; })(), ['missing-day', true]);
}

// ── coverage: new is red, persisting is reported, worse is red again ────
{
  const healthy = ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'].map((d) => day(d, 246));
  const h = (extra) => boardCheckHealth({ days: [...healthy, ...extra], registry, through: extra.at(-1).date, now: new Date(`${extra.at(-1).date}T08:00:00Z`), gaps: {}, explained: {} });
  const d2 = h([day('2026-12-01', 246), day('2026-12-02', 150)]);
  eq('a new collapse is a problem (red)', [d2.problems.map((p) => p.code), coverageState(d2), coverageVerdict([...healthy, day('2026-12-01', 246), day('2026-12-02', 150)]).trend], [['coverage-drop'], 'dropped', 'new']);
  const d3 = h([day('2026-12-01', 246), day('2026-12-02', 150), day('2026-12-03', 155)]);
  eq('the same collapse the next day, no worse, is degraded and not red', [d3.problems, d3.degraded.map((d) => d.code), coverageState(d3)], [[], ['coverage-degraded'], 'degraded']);
  const d4 = h([day('2026-12-01', 246), day('2026-12-02', 150), day('2026-12-03', 155), day('2026-12-04', 140)]);
  eq('ten boards worse than the day before is red again', [d4.problems.map((p) => p.code), coverageState(d4)], [['coverage-drop'], 'dropped']);
  // A week and more of the same collapse: still measured against healthy days.
  const long = [day('2026-12-01', 246), ...Array.from({ length: 12 }, (_, i) => day(`2026-12-${String(i + 2).padStart(2, '0')}`, 150))];
  const d13 = h(long);
  eq('a collapse that lasts twelve days is still reported (the baseline is healthy days only)', [coverageVerdict([...healthy, ...long]).median, coverageState(d13), d13.problems.length], [246, 'degraded', 0]);
  const back = h([...long, day('2026-12-14', 240)]);
  eq('recovery: coverage back to normal is ok', [coverageState(back), back.problems.length, back.degraded.length], ['ok', 0, 0]);
}

// ── the tracker's state in one word ─────────────────────────────────────
eq('four states', TRACKER_STATUSES, ['collection-failure', 'stale-feed', 'published-degraded-coverage', 'published-healthy']);
eq('collect failed', trackerStatus({ collect: 'failure', publish: 'skipped' }), 'collection-failure');
eq('publication failed', trackerStatus({ collect: 'success', publish: 'failure' }), 'collection-failure');
eq('a stale feed', trackerStatus({ collect: 'success', publish: 'success', feedStale: true }), 'stale-feed');
eq('degraded, known or new', [trackerStatus({ coverage: 'degraded' }), trackerStatus({ coverage: 'dropped' })], ['published-degraded-coverage', 'published-degraded-coverage']);
eq('healthy, also judged from outside a run', trackerStatus({}), 'published-healthy');

// ── the CLI, offline ────────────────────────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'gaps-'));
  mkdirSync(join(dir, 'data/board-checks'), { recursive: true });
  for (const d of ['2026-12-06', '2026-12-09', '2026-12-11']) writeFileSync(join(dir, `data/board-checks/${d}.json`), '{}');
  writeFileSync(join(dir, 'runs.json'), JSON.stringify({ workflow_runs: RUNS.concat(run(50000000004, '2026-12-10T09:00:00Z')) }));
  writeFileSync(join(dir, 'jobs.json'), JSON.stringify({ ...JOBS, 50000000004: jobsOf.failedSuites }));
  const out = join(dir, 'out');
  writeFileSync(out, '');
  const script = join(process.cwd(), 'scripts/explain-gaps.mjs');
  execFileSync(process.execPath, [script, '--explain', '--runs', 'runs.json', '--jobs', 'jobs.json', '--through', '2026-12-11', '--now', '2026-12-12T06:00:00Z', '--output', out], { cwd: dir, encoding: 'utf8' });
  const handed = JSON.parse(readFileSync(out, 'utf8').trim().replace(/^gaps=/, ''));
  eq('CLI --explain: each finished missing day explained; 10 Dec, a run still going, left for later', Object.fromEntries(Object.entries(handed).map(([d, e]) => [d, e.cause])), { '2026-12-07': 'no-run', '2026-12-08': 'collected-not-published' });
  execFileSync(process.execPath, [script, '--merge', JSON.stringify(handed)], { cwd: dir, encoding: 'utf8' });
  const rec = JSON.parse(readFileSync(join(dir, 'data/board-check-gaps.json'), 'utf8'));
  eq('CLI --merge: written to data/board-check-gaps.json', Object.keys(rec.gaps), ['2026-12-07', '2026-12-08']);
  writeFileSync(out, '');
  execFileSync(process.execPath, [script, '--explain', '--runs', 'runs.json', '--jobs', 'jobs.json', '--through', '2026-12-11', '--now', '2026-12-12T06:00:00Z', '--output', out], { cwd: dir, encoding: 'utf8' });
  eq('CLI: a day on record is not asked about again; the unfinished one still is', readFileSync(out, 'utf8').trim(), 'gaps={}');
  execFileSync(process.execPath, [script, '--merge', ''], { cwd: dir, encoding: 'utf8' });
  eq('CLI --merge with nothing handed over changes nothing', Object.keys(JSON.parse(readFileSync(join(dir, 'data/board-check-gaps.json'), 'utf8')).gaps).length, 2);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
