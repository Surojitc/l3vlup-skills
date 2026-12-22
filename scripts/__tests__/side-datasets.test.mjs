/**
 * A side dataset that fails its checks is held back; it never stops the
 * tracker publishing.
 *
 *   node scripts/__tests__/side-datasets.test.mjs
 *
 * Pure: sideDatasetHoldBacks over invented files, then the CLI in a temporary
 * git repository. The economic backdrop and the risk premiums ride along with
 * the tracker collection; on 20 and 21 November 2026 the IMF's API failing cost
 * two days of the tracker. A side dataset written badly must go back to main's
 * copy and be named, while the feed publishes; the feed itself is never held
 * back by this, because its own gate is the genuine safeguard.
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { SIDE_DATASETS, sideDatasetHoldBacks } from '../hold-back-side-datasets.mjs';
import { CONTRACTS } from '../publication-contracts.mjs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  ok ? (pass += 1) : (fail += 1);
};

const goodEcon = { generatedAt: '2026-12-06T07:00:00Z', sofr: { rate: 4.3, asOf: '2026-12-05' }, countries: [] };
const goodErp = { generatedAt: '2026-12-06T07:00:00Z', countries: Array.from({ length: 150 }, (_, i) => ({ c: i })) };
const prevEcon = { ...goodEcon, generatedAt: '2026-12-05T07:00:00Z' };
const prevErp = { ...goodErp, generatedAt: '2026-12-05T07:00:00Z' };
const judge = (files, changed = Object.keys(files)) =>
  sideDatasetHoldBacks('tracker', {
    changed,
    read: (p) => files[p],
    readPrev: (p) => ({ 'data/econ.auto.json': prevEcon, 'data/erp.auto.json': prevErp })[p] ?? null,
  }).map((h) => [h.path, h.problems]);

eq('two good side datasets: nothing held back', judge({ 'data/econ.auto.json': goodEcon, 'data/erp.auto.json': goodErp }), []);
eq('one the run did not change is not judged at all', judge({ 'data/econ.auto.json': null }, []), []);
eq('an econ file cut off mid-write is held back', judge({ 'data/econ.auto.json': null }), [['data/econ.auto.json', ['the economic backdrop is not readable JSON']]]);
eq('an econ file without SOFR is held back', judge({ 'data/econ.auto.json': { ...goodEcon, sofr: {} } }), [['data/econ.auto.json', ['SOFR missing']]]);
eq('a truncated country table is held back', judge({ 'data/erp.auto.json': { ...goodErp, countries: [{}] } }), [['data/erp.auto.json', ['country premium table looks truncated']]]);
eq('...each on its own: a good econ beside a bad erp still publishes', judge({ 'data/econ.auto.json': goodEcon, 'data/erp.auto.json': { ...goodErp, countries: [] } }).map(([p]) => p), ['data/erp.auto.json']);
eq('a file older than main\'s copy is held back rather than refusing the run', judge({ 'data/econ.auto.json': { ...goodEcon, generatedAt: '2026-12-01T00:00:00Z' } }).length, 1);
eq('the tracker feed is never a side dataset: its gate stands', SIDE_DATASETS.tracker.map((s) => s.path).includes('data/opportunities.auto.json'), false);
eq('every side dataset is optional in the contract, so holding it back leaves a publishable run', SIDE_DATASETS.tracker.every((s) => CONTRACTS.tracker.files.find((f) => f.path === s.path)?.optional === true), true);

// ── the open-data collection: one dataset's refusal is that dataset's ────
// 21 December 2026: the calendar's ceiling refused the whole run and a fresh
// deal tape, news map, chartbook and board-book index went with it.
{
  const at = '2026-12-21T17:00:00Z';
  const clock = new Date('2026-12-21T17:05:00Z');
  const ev = (i) => ({ date: '2027-01-08', title: `Release ${i}`, country: 'US', source: 'BLS', url: 'https://example.invalid' });
  const item = (i, extra = {}) => ({ date: '2026-12-21', title: `Deal ${i}`, link: `https://example.invalid/${i}`, source: 'Wire', ...extra });
  const cal = (n, gen = at) => ({ generatedAt: gen, events: Array.from({ length: n }, (_, i) => ev(i)) });
  const deals = (n, gen = at) => ({ generatedAt: gen, items: Array.from({ length: n }, (_, i) => item(i)) });
  const prev = {
    'data/calendar.auto.json': cal(16, '2026-12-21T06:00:00Z'),
    'data/deals.auto.json': deals(40, '2026-12-21T06:00:00Z'),
  };
  const judgeOpen = (files) =>
    sideDatasetHoldBacks('open-data', { changed: Object.keys(files), read: (p) => files[p], readPrev: (p) => prev[p] ?? null }, clock).map((h) => [h.path, h.problems]);
  eq('open-data: a good calendar and deal tape hold nothing back', judgeOpen({ 'data/calendar.auto.json': cal(20), 'data/deals.auto.json': deals(42) }), []);
  eq(
    'open-data: a calendar past its ceiling against a fresh copy is held back, and the deal tape beside it is not',
    judgeOpen({ 'data/calendar.auto.json': cal(80), 'data/deals.auto.json': deals(42) }),
    [['data/calendar.auto.json', ['the economic calendar rose from 16 to 80, past its 3x ceiling']]],
  );
  eq('open-data: a deal tape cut off mid-write is held back on its own', judgeOpen({ 'data/calendar.auto.json': cal(20), 'data/deals.auto.json': null }).map(([p]) => p), ['data/deals.auto.json']);
  eq(
    'open-data: the five held-back candidates are single files, each optional in the contract',
    SIDE_DATASETS['open-data'].every((d) => CONTRACTS['open-data'].files.find((f) => f.path === d.path)?.optional === true),
    true,
  );
  eq(
    'open-data: no 13F file and no file family is ever a side dataset (13F has its own hold-back)',
    SIDE_DATASETS['open-data'].some((d) => /funds/.test(d.path) || !CONTRACTS['open-data'].files.some((f) => f.path === d.path)),
    false,
  );
}

// ── the CLI, in a real repository ────────────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'side-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
  git('init', '-q');
  mkdirSync(join(dir, 'data'));
  const feed = { generatedAt: '2026-12-05T07:00:00Z', opportunities: [{ id: 'a' }] };
  writeFileSync(join(dir, 'data/opportunities.auto.json'), JSON.stringify(feed));
  writeFileSync(join(dir, 'data/econ.auto.json'), JSON.stringify(prevEcon));
  writeFileSync(join(dir, 'data/erp.auto.json'), JSON.stringify(prevErp));
  git('add', '-A');
  git('commit', '-qm', 'main');
  // Today's run: a new feed, a good erp, and an econ cut off mid-write.
  const newFeed = { generatedAt: '2026-12-06T07:00:00Z', opportunities: [{ id: 'a' }, { id: 'b' }] };
  writeFileSync(join(dir, 'data/opportunities.auto.json'), JSON.stringify(newFeed));
  writeFileSync(join(dir, 'data/econ.auto.json'), '{"generatedAt": "2026-12-06T07:0');
  writeFileSync(join(dir, 'data/erp.auto.json'), JSON.stringify(goodErp));
  const out = join(dir, 'out');
  writeFileSync(out, '');
  const log = execFileSync(process.execPath, [join(process.cwd(), 'scripts/hold-back-side-datasets.mjs'), '--producer', 'tracker', '--output', out], { cwd: dir, encoding: 'utf8' });
  eq('CLI: the broken econ file is back to main\'s copy', JSON.parse(readFileSync(join(dir, 'data/econ.auto.json'), 'utf8')), prevEcon);
  eq('CLI: the good erp file and the new feed are left to publish', [JSON.parse(readFileSync(join(dir, 'data/erp.auto.json'), 'utf8')).generatedAt, JSON.parse(readFileSync(join(dir, 'data/opportunities.auto.json'), 'utf8')).opportunities.length], ['2026-12-06T07:00:00Z', 2]);
  eq('CLI: held_back names it for the health job', readFileSync(out, 'utf8').trim(), 'held_back=the economic backdrop (data/econ.auto.json)');
  eq('CLI: and the log carries an error annotation', /::error title=Held back, not published: the economic backdrop::/.test(log), true);
}

// ── the workflow ─────────────────────────────────────────────────────────
{
  const wf = readFileSync('.github/workflows/build-samples.yml', 'utf8');
  eq('the collection holds back side datasets before staging', wf.indexOf('node scripts/hold-back-side-datasets.mjs --producer tracker') > -1 && wf.indexOf('hold-back-side-datasets.mjs') < wf.indexOf('- name: Stage the collection'), true);
  eq('...and hands held_back to the health job, which fails the run after publication', /held_back: \$\{\{ steps\.holdback\.outputs\.held_back \}\}/.test(wf), true);
  eq('the econ and premium tables no longer fail the integrity step', /append\('SOFR missing'\)|append\('country premium table looks truncated'\)|econ\['sofr'\]/.test(wf), false);
  eq('the tracker\'s own floor still does', /tracker collapsed to/.test(wf), true);
  eq('no workbooks is reported after publication, never before it', [/if \[ "\$count" -eq 0 \]; then\n\s+echo "::warning::/.test(wf), /WORKBOOKS:-0\}" = "0" \]; then[\s\S]*?exit 1/.test(wf)], [true, true]);
}

{
  const wf = readFileSync('.github/workflows/collect.yml', 'utf8');
  const hold = wf.indexOf('node scripts/hold-back-side-datasets.mjs --producer open-data --output "$GITHUB_OUTPUT"');
  eq('collect.yml holds back a failing dataset before the freshness sweep and before staging', hold > -1 && hold < wf.indexOf('- name: Check how fresh every source is') && hold < wf.indexOf('- name: Stage the collection'), true);
  eq('...and hands both hold-backs to the health job', /held_back: \$\{\{[^\n]*steps\.thirteenf_gate\.outputs\.held_back[^\n]*steps\.holdback\.outputs\.held_back[^\n]*\}\}/.test(wf), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
