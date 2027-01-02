/**
 * The tracker watchdog: when it starts a collection, when it waits, and when
 * it gives up and turns red.
 *
 *   node scripts/__tests__/collection-watchdog.test.mjs
 *
 * Pure: watchdogDecision over invented runs and feed stamps, then the CLI over
 * a temporary checkout. The cases are the ones December 2026 produced: a day
 * GitHub started no run (1 Dec), a feed that stopped moving (2 to 6 Dec), a
 * collection still running, and recovery.
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { FAILING_FROM, MAX_PER_DAY, SPACING_MINUTES, STALE_HOURS, failuresInARow, watchdogDecision } from '../collection-watchdog.mjs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  ok ? (pass += 1) : (fail += 1);
};

const now = new Date('2026-12-02T12:00:00Z');
const hoursAgo = (h) => new Date(now.getTime() - h * 3_600_000).toISOString();
const run = (id, o = {}) => ({ id, event: 'schedule', status: 'completed', conclusion: 'success', created_at: hoursAgo(30), triggering_actor: { login: 'github-actions[bot]' }, ...o });
const mine = (id, h, o = {}) => run(id, { event: 'workflow_dispatch', created_at: hoursAgo(h), conclusion: 'failure', ...o });
const act = (input) => watchdogDecision({ now, ...input }).action;

eq('a feed collected this morning: nothing to do', act({ feedGeneratedAt: hoursAgo(4), runs: [run(1)] }), 'none');
eq(`a feed ${STALE_HOURS - 1}h old: nothing to do (GitHub starts the schedule late)`, act({ feedGeneratedAt: hoursAgo(STALE_HOURS - 1) }), 'none');
// 1 December 2026: no run that UTC day, so by noon on the 2nd the feed is 41h old.
eq('a missed day: the feed is stale and nothing is running, so a collection is started', act({ feedGeneratedAt: hoursAgo(41), runs: [run(1)] }), 'dispatch');
eq('an unreadable feed counts as stale', act({ feedGeneratedAt: 'not a date', runs: [] }), 'dispatch');
eq('...unless main already holds today\'s board checks: today is collected, never twice', act({ feedGeneratedAt: hoursAgo(41), haveToday: true }), 'none');
for (const status of ['queued', 'in_progress', 'waiting']) {
  eq(`a collection ${status}: wait for it, never start a second`, act({ feedGeneratedAt: hoursAgo(41), runs: [run(2, { status, conclusion: null, created_at: hoursAgo(0.2) })] }), 'wait');
}
eq(`a collection started under ${SPACING_MINUTES} minutes ago and failed: wait before starting another`, act({ feedGeneratedAt: hoursAgo(41), runs: [mine(3, 1)] }), 'wait');
eq('...and once that spacing has passed, start another', act({ feedGeneratedAt: hoursAgo(41), runs: [mine(3, 3)] }), 'dispatch');
// 2 to 6 December: collections that start and fail. Bounded, then red.
const three = Array.from({ length: MAX_PER_DAY }, (_, i) => mine(10 + i, 3 + 3 * i));
eq(`after ${MAX_PER_DAY} starts today that did not refresh the feed: give up and fail`, act({ feedGeneratedAt: hoursAgo(41), runs: three }), 'give-up');
eq('...yesterday\'s starts do not count against today', act({ feedGeneratedAt: hoursAgo(41), runs: three.map((r) => ({ ...r, created_at: '2026-12-01T20:00:00Z' })) }), 'dispatch');
eq('...nor does a dispatch by a person', act({ feedGeneratedAt: hoursAgo(41), runs: three.map((r) => ({ ...r, triggering_actor: { login: 'someone' } })) }), 'dispatch');
// Recovery: the last start collected and published.
eq('recovery: once a start has refreshed the feed, nothing more is started', act({ feedGeneratedAt: hoursAgo(1), runs: [...three.slice(0, 2), mine(20, 2, { conclusion: 'success' })] }), 'none');
eq('the decision says how old the feed is and how many it started today', (({ ageHours, dispatchedToday }) => ({ ageHours, dispatchedToday }))(watchdogDecision({ now, feedGeneratedAt: hoursAgo(41), runs: three.slice(0, 2) })), { ageHours: 41, dispatchedToday: 2 });

// 29 to 31 December 2026: nine failures, green throughout.
const bad = (id, h, o = {}) => run(id, { created_at: hoursAgo(h), conclusion: 'failure', ...o });
const said = (input) => (({ action, failing }) => [action, failing])(watchdogDecision({ now, ...input }));
eq('29 December: two failures running, a start is due, and it turns red as well', said({ feedGeneratedAt: hoursAgo(41), runs: [bad(31, 5), bad(32, 12), run(33)] }), ['dispatch', true]);
eq('one failure is not a pattern', said({ feedGeneratedAt: hoursAgo(41), runs: [bad(31, 5), run(33)] }), ['dispatch', false]);
eq('a fresh feed is never red, whatever failed before it', said({ feedGeneratedAt: hoursAgo(1), runs: [bad(31, 5), bad(32, 12)] }), ['none', false]);
eq('a run in progress does not hide the failures behind it', said({ feedGeneratedAt: hoursAgo(41), runs: [run(30, { status: 'in_progress', conclusion: null, created_at: hoursAgo(0.1) }), bad(31, 5), bad(32, 12)] }), ['wait', true]);
eq('a cancelled run neither counts nor resets, and order does not matter', failuresInARow([run(33), bad(32, 12), bad(31, 5), bad(34, 2, { conclusion: 'cancelled' })]), FAILING_FROM);

// ── the CLI, from a checkout ─────────────────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-'));
  mkdirSync(join(dir, 'data/board-checks'), { recursive: true });
  writeFileSync(join(dir, 'data/opportunities.auto.json'), JSON.stringify({ generatedAt: hoursAgo(41), opportunities: [] }));
  writeFileSync(join(dir, 'runs.json'), JSON.stringify({ total_count: 1, workflow_runs: [run(1)] }));
  const out = join(dir, 'out');
  const cli = (extra = []) => {
    writeFileSync(out, '');
    execFileSync(process.execPath, [join(process.cwd(), 'scripts/collection-watchdog.mjs'), '--runs', 'runs.json', '--now', now.toISOString(), '--output', out, ...extra], { cwd: dir, encoding: 'utf8' });
    return readFileSync(out, 'utf8').trim();
  };
  eq('CLI: a stale feed with nothing running starts a collection', cli(), 'action=dispatch\nfailing=false');
  writeFileSync(join(dir, 'data/board-checks/2026-12-02.json'), '{}');
  eq('CLI: today\'s board checks on main stop it', cli(), 'action=none\nfailing=false');
}

// ── the workflow that runs it ────────────────────────────────────────────
{
  const wf = readFileSync('.github/workflows/collection-watchdog.yml', 'utf8');
  eq('it dispatches only build-samples.yml, only on main', /gh api -X POST "repos\/\$REPO\/actions\/workflows\/build-samples\.yml\/dispatches" -f ref=main/.test(wf), true);
  eq('...only when the decision says dispatch', /if: steps\.decide\.outputs\.action == 'dispatch'/.test(wf), true);
  eq('...and fails the run when it gives up', /if: steps\.decide\.outputs\.action == 'give-up'[\s\S]*?exit 1/.test(wf), true);
  eq('...and when collections keep failing, after the start step', wf.indexOf('- name: Start the collection') < wf.indexOf("if: steps.decide.outputs.failing == 'true'") && /failing == 'true'[\s\S]*?exit 1/.test(wf), true);
  eq('it reads main, not the commit it was started on', /ref: main/.test(wf), true);
  const build = readFileSync('.github/workflows/build-samples.yml', 'utf8');
  eq('build-samples.yml is one concurrency group that never cancels, so a dispatch only queues', /concurrency:\n {2}group: build-samples\n {2}cancel-in-progress: false/.test(build), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
