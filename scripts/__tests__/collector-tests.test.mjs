/**
 * The suite list in scripts/run-collector-tests.mjs is complete, and the
 * collection and the pull-request check both call it.
 *
 *   node scripts/__tests__/collector-tests.test.mjs
 *
 * A suite added to scripts/__tests__ and to neither list would never run
 * before data is published; one listed here but deleted would fail every
 * run with a missing file. Both are caught here, by name.
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (ok) pass += 1;
  else fail += 1;
};

const src = readFileSync('scripts/run-collector-tests.mjs', 'utf8');
const listed = [...src.matchAll(/^\s+'([a-z0-9-]+)',$/gm)].map((m) => m[1]);
eq('the runner lists suites', listed.length > 20, true);
eq('every listed suite exists', listed.filter((n) => !existsSync(`scripts/__tests__/${n}.test.mjs`) && !existsSync(`scripts/__tests__/${n}.test.py`)), []);
eq('no suite is listed twice', listed.filter((n, i) => listed.indexOf(n) !== i), []);

const build = readFileSync('.github/workflows/build-samples.yml', 'utf8');
const tests = readFileSync('.github/workflows/tests.yml', 'utf8');
eq('the collection runs the shared list', /run: node scripts\/run-collector-tests\.mjs/.test(build), true);
eq('and no longer keeps a copy of its own', /node scripts\/__tests__\/deadline-extract\.test\.mjs/.test(build), false);
eq('every pushed branch runs the same list before it can merge', [/^on:\n {2}push:\n {4}branches-ignore:\n {6}- main/m.test(tests), /run: node scripts\/run-collector-tests\.mjs/.test(tests)], [true, true]);

// Suites in the directory that no workflow runs, by the shared list or by
// name: each is either listed here or named in a workflow that runs it.
// A suite a producer may skip (another producer's committed data) is run by
// the producer that owns that data, before it publishes, and by every branch.
// Without this, --producer would be a way to stop running a check at all.
const owners = Object.fromEntries([...src.matchAll(/^\s+'([a-z0-9-]+)': '([a-z-]+)',$/gm)].map((m) => [m[1], m[2]]));
const OWNER_WORKFLOW = { 'open-data': '.github/workflows/collect.yml', tracker: '.github/workflows/build-samples.yml' };
eq('the 13F data suite is owned by the open-data collection', owners['funds-explorer'], 'open-data');
eq('every owned suite is in the shared list', Object.keys(owners).filter((n) => !listed.includes(n)), []);
eq('every owner is a known producer', Object.values(owners).filter((o) => !OWNER_WORKFLOW[o]), []);
eq('every owned suite gates its owner before publication', Object.entries(owners)
  .filter(([n, o]) => !new RegExp(`scripts/__tests__/${n}\\.test\\.(py|mjs)`).test(readFileSync(OWNER_WORKFLOW[o], 'utf8')))
  .map(([n]) => n), []);
eq('the tracker collection scopes itself to its own data', /run: node scripts\/run-collector-tests\.mjs --producer tracker$/m.test(build), true);
eq('and every pushed branch still runs the whole list, unscoped', /run: node scripts\/run-collector-tests\.mjs$/m.test(tests), true);

// A suite that gates a change but not a collection (BRANCH_ONLY) is skipped
// by the collection only because the collection reports the same condition
// through a script of its own. That script has to be in the collection.
const branchOnly = Object.fromEntries([...src.matchAll(/^\s+'([a-z0-9-]+)': '(scripts\/[a-z0-9./-]+)',$/gm)].map((m) => [m[1], m[2]]));
eq('the unlabelled-method and real-history suites gate every branch and report through the board-check record in the collection', branchOnly, { 'collection-method': 'scripts/check-board-checks.mjs', 'board-check-record': 'scripts/check-board-checks.mjs' });
eq('every branch-only suite is in the shared list', Object.keys(branchOnly).filter((n) => !listed.includes(n)), []);
eq('every branch-only suite\'s stand-in runs in the tracker collection', Object.values(branchOnly).filter((p) => !build.includes(`node ${p}`)), []);

// History is a diagnostic, never an execution gate (2 to 5 December 2026). No
// suite the tracker runs before it collects may read the real board-check
// record: a gap, a collapse or a stale day there must never refuse the next
// collection. The suites that do are branch-only, reported after publication.
// (The runner is a script, not a module, so its tracker list is rebuilt here
// from the same two tables it reads.)
{
  const readsHistory = (n) => {
    const f = `scripts/__tests__/${n}.test.mjs`;
    if (!existsSync(f)) return false;
    const code = readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
    return /readRecord\(\)/.test(code) || /readdirSync\(['"`]data\/board-checks/.test(code);
  };
  const pre = listed.filter((n) => !branchOnly[n] && !(owners[n] && owners[n] !== 'tracker'));
  eq('no suite run before the tracker collects reads the real board-check history', pre.filter(readsHistory), []);
  eq('...and the suites that do are still run on every branch', listed.filter(readsHistory).sort(), ['board-check-record']);
}

const workflows = readdirSync('.github/workflows').map((f) => readFileSync(`.github/workflows/${f}`, 'utf8')).join('\n');
const all = readdirSync('scripts/__tests__').filter((f) => f.endsWith('.test.mjs')).map((f) => f.replace(/\.test\.mjs$/, ''));
const unrun = all.filter((n) => !listed.includes(n) && !workflows.includes(`scripts/__tests__/${n}.test.mjs`));
console.log(`note  suites run by no workflow: ${unrun.length ? unrun.join(', ') : 'none'}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
