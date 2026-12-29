/**
 * Which job in this repository may write, and which may open or merge a pull
 * request.
 *
 *   node scripts/__tests__/workflow-permissions.test.mjs
 *
 * WHY THIS EXISTS
 * ---------------
 * A ruleset closed direct pushes to `main` on 18 September, and the answer
 * was to let the daily collection open a pull request like everyone else.
 * That answer is only safe while the token that can open and merge one is
 * held by a job that reads nothing from the outside world. The collection
 * fetches ninety-odd careers boards and parses whatever comes back; the
 * letters and thesis workflows fetch documents and call a model. None of
 * those jobs may hold a token that can write to `main` by any route.
 *
 * That separation lives in five YAML files, and nothing in YAML enforces it.
 * A job added next year with no `permissions:` block inherits the repository
 * default, which is a setting in a web form that nobody reviewing a diff will
 * see. So the split is asserted here instead, as a list: these three jobs may
 * open a pull request, this one may merge one, and every other job in the
 * repository may not. Adding a job to either list is then a visible, arguable
 * line in a diff rather than a silence.
 *
 * The parser below understands the subset of YAML these files are written in
 * and nothing more. It is checked against a list of jobs it must find, so a
 * reformatting that defeats it fails the suite rather than passing it vacuously.
 */

import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

const DIR = '.github/workflows';

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass += 1;
    console.log(`PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
};
const eq = (name, got, want) =>
  check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ── the subset of YAML these files are written in ────────────────────────

const indentOf = (line) => line.length - line.trimStart().length;
const isSkippable = (line) => line.trim() === '' || line.trimStart().startsWith('#');

/** The lines under `key:` at column 0, up to the next key at column 0. */
function topBlock(lines, key) {
  const start = lines.findIndex((l) => l === `${key}:` || l.startsWith(`${key}:`));
  if (start === -1) return null;
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (isSkippable(line)) continue;
    if (indentOf(line) === 0) break;
    body.push(line);
  }
  return body;
}

/** `{ contents: 'write', ... }` from the lines under a `permissions:` key. */
function permissionsUnder(body, keyIndent) {
  // `permissions: {}` grants nothing and is the right thing for a job that
  // only reads a step output. It is a block, not an absence.
  if (body.some((l) => indentOf(l) === keyIndent && l.trim() === 'permissions: {}')) return {};
  const at = body.findIndex((l) => indentOf(l) === keyIndent && l.trim() === 'permissions:');
  if (at === -1) return null;
  const out = {};
  for (let i = at + 1; i < body.length; i += 1) {
    if (isSkippable(body[i])) continue;
    if (indentOf(body[i]) <= keyIndent) break;
    const m = body[i].trim().match(/^([a-z-]+):\s*(read|write|none)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Every `run: |` script in a block, as text. */
function runScripts(body) {
  const out = [];
  for (let i = 0; i < body.length; i += 1) {
    const m = body[i].match(/^(\s*)run:\s*\|/);
    if (!m) continue;
    const indent = m[1].length;
    const script = [];
    for (let j = i + 1; j < body.length; j += 1) {
      if (body[j].trim() === '') { script.push(''); continue; }
      if (indentOf(body[j]) <= indent) break;
      script.push(body[j]);
    }
    out.push(script.join('\n'));
  }
  return out;
}

function readWorkflow(file) {
  const text = readFileSync(join(DIR, file), 'utf8');
  const lines = text.split('\n');
  const jobsBody = topBlock(lines, 'jobs') ?? [];
  const jobs = [];
  for (let i = 0; i < jobsBody.length; i += 1) {
    const m = jobsBody[i].match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (!m) continue;
    const body = [];
    for (let j = i + 1; j < jobsBody.length; j += 1) {
      if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(jobsBody[j])) break;
      body.push(jobsBody[j]);
    }
    const uses = body.find((l) => /^ {4}uses:/.test(l));
    jobs.push({
      name: m[1],
      body,
      permissions: permissionsUnder(body, 4),
      scripts: runScripts(body),
      uses: uses ? uses.split('uses:')[1].trim() : null,
    });
  }
  return {
    file,
    text,
    lines,
    top: permissionsUnder(lines.filter((l) => indentOf(l) === 0 || indentOf(l) === 2), 0),
    jobs,
  };
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort();
const workflows = files.map(readWorkflow);

// The parser is only worth anything if it sees what is actually there.
eq('every workflow in the directory is read', files, [
  'build-samples.yml',
  'collect.yml',
  'collection-watchdog.yml',
  'data-health.yml',
  'discover-ats.yml',
  'fx-rates.yml',
  'letters-discover.yml',
  'letters-parse.yml',
  'market-reference.yml',
  'printed-d-and-a.yml',
  'publish-data.yml',
  'tests.yml',
  'thesis-pilot.yml',
  'this-week-draft.yml',
]);
const allJobs = workflows.flatMap((w) => w.jobs.map((j) => `${w.file}:${j.name}`));
eq('every job is found, and none has been renamed out from under this test', allJobs.sort(), [
  'build-samples.yml:board-checks',
  'build-samples.yml:collect',
  'build-samples.yml:due',
  'build-samples.yml:health',
  'build-samples.yml:notify',
  'build-samples.yml:publish',
  'build-samples.yml:workbooks',
  'collect.yml:collect',
  'collect.yml:health',
  'collect.yml:notify',
  'collect.yml:publish',
  'collect.yml:revalidate-13f',
  'collection-watchdog.yml:watch',
  'data-health.yml:check',
  'discover-ats.yml:discover',
  'discover-ats.yml:publish',
  'fx-rates.yml:collect',
  'fx-rates.yml:publish',
  'letters-discover.yml:discover',
  'letters-parse.yml:open-pull-request',
  'letters-parse.yml:parse',
  'market-reference.yml:collect',
  'market-reference.yml:publish',
  'printed-d-and-a.yml:collect',
  'printed-d-and-a.yml:monthly',
  'printed-d-and-a.yml:publish',
  'printed-d-and-a.yml:waiting',
  'publish-data.yml:publish',
  'tests.yml:test',
  'thesis-pilot.yml:extract',
  'thesis-pilot.yml:open-pull-request',
  'this-week-draft.yml:draft',
  'this-week-draft.yml:prepare',
  'this-week-draft.yml:publish',
]);

// ── 1. no workflow leaves its floor to a repository setting ──────────────
// The setting is a web form. A job with no `permissions:` of its own inherits
// whatever it says, which is invisible in a diff and invisible in review.
// publish-data.yml is the one exception, and it is an exception on purpose: a
// called workflow may only narrow what its caller granted, so a block there
// would read as a self-granted right to write and act as a floor. Its
// permissions come from the three calling jobs, asserted below. Everything
// else in the directory states its own floor rather than inheriting a
// repository setting that appears in no diff.
const REUSABLE = 'publish-data.yml';
for (const w of workflows) {
  if (w.file === REUSABLE) {
    check(`${w.file} is called, never triggered`, /^on:\n {2}workflow_call:/m.test(w.text));
    check(`${w.file} declares no permissions of its own`, w.top === null && w.jobs.every((j) => j.permissions === null));
    continue;
  }
  check(`${w.file} states a top-level permissions block`, w.top !== null && Object.keys(w.top).length > 0);
  check(
    `${w.file}'s top-level block grants no write`,
    w.top !== null && Object.values(w.top).every((v) => v !== 'write'),
    JSON.stringify(w.top),
  );
}

// ── 2. the two lists ─────────────────────────────────────────────────────
const holding = (scope) =>
  workflows
    .flatMap((w) => w.jobs.map((j) => ({ id: `${w.file}:${j.name}`, p: j.permissions ?? w.top ?? {} })))
    .filter((j) => j.p[scope] === 'write')
    .map((j) => j.id)
    .sort();

eq('exactly nine jobs in this repository may open a pull request', holding('pull-requests'), [
  'build-samples.yml:publish',
  'collect.yml:publish',
  'discover-ats.yml:publish',
  'fx-rates.yml:publish',
  'letters-parse.yml:open-pull-request',
  'market-reference.yml:publish',
  'printed-d-and-a.yml:publish',
  'thesis-pilot.yml:open-pull-request',
  'this-week-draft.yml:publish',
]);
eq('exactly the same nine may write to the repository at all', holding('contents'), [
  'build-samples.yml:publish',
  'collect.yml:publish',
  'discover-ats.yml:publish',
  'fx-rates.yml:publish',
  'letters-parse.yml:open-pull-request',
  'market-reference.yml:publish',
  'printed-d-and-a.yml:publish',
  'thesis-pilot.yml:open-pull-request',
  'this-week-draft.yml:publish',
]);
// The three that publish data do nothing themselves: they are a `uses:` and a
// grant. A step added to one of them would be a step running with the only
// token in the repository that can merge.
for (const id of ['build-samples.yml:publish', 'collect.yml:publish', 'discover-ats.yml:publish', 'fx-rates.yml:publish', 'market-reference.yml:publish', 'printed-d-and-a.yml:publish', 'this-week-draft.yml:publish']) {
  const [file, name] = id.split(':');
  const job = workflows.find((w) => w.file === file).jobs.find((j) => j.name === name);
  eq(`${id} calls the shared publisher and nothing else`, job.uses, `./.github/workflows/${REUSABLE}`);
  eq(`${id} runs no steps of its own`, job.scripts, []);
  eq(`${id} grants exactly what publication needs`, job.permissions, { contents: 'write', 'pull-requests': 'write' });
}
// The two jobs that call a model on a federated identity: the thesis
// extractor and the weekly draft (docs/this-week-draft-2026-10.md). Neither
// can write to the repository; each has its own federation rule.
eq('only the thesis extractor and the weekly draft may ask GitHub who it is', holding('id-token'), ['thesis-pilot.yml:extract', 'this-week-draft.yml:draft']);

// The tracker watchdog (collection-watchdog.yml) is the one job that may
// start a workflow. It reads nothing from the outside world, can write no code
// or data, and starts exactly one thing: build-samples.yml, from main.
eq('only the tracker watchdog may start a workflow', holding('actions'), ['collection-watchdog.yml:watch']);
{
  const job = workflows.find((w) => w.file === 'collection-watchdog.yml').jobs.find((j) => j.name === 'watch');
  eq('...and it holds exactly that and a read-only token', job.permissions, { contents: 'read', actions: 'write' });
  const dispatches = job.scripts.join('\n').split('\n').filter((l) => /dispatches/.test(l)).map((l) => l.trim());
  eq('...and dispatches build-samples.yml on main and nothing else', dispatches, ['gh api -X POST "repos/$REPO/actions/workflows/build-samples.yml/dispatches" -f ref=main']);
}
// The data-health check is the one job that may write issues, approved by the
// owner on 22 December 2026 for data-health incident management and nothing
// else: one issue under one label (lib/incidents.mjs). It reads main and the
// Actions record, can write no code or data, open no pull request and start
// no workflow, and the script it runs refuses any API call outside its own
// list (ALLOWED in scripts/data-incident.mjs, pinned in incidents.test.mjs).
eq('only the data-health check may write issues', holding('issues'), ['data-health.yml:check']);
{
  const w = workflows.find((x) => x.file === 'data-health.yml');
  const job = w.jobs.find((j) => j.name === 'check');
  eq('...and it holds exactly that, a read of the Actions record and a read-only token', job.permissions, { contents: 'read', actions: 'read', issues: 'write' });
  eq('...the grant is the job\'s, never the workflow\'s', w.top, { contents: 'read' });
  const steps = job.body.filter((l) => /^ {6}- name: /.test(l)).map((l) => l.trim());
  eq('...the token reaches one step, the incident step, and the check itself runs without it', [job.body.filter((l) => /GITHUB_TOKEN|GH_TOKEN/.test(l)).length, steps], [1, ['- name: Check', '- name: Open, update or close the incident']]);
  eq('...and the job runs the check and the incident script, nothing else', job.body.filter((l) => /^\s+run:/.test(l)).map((l) => l.trim()), [
    'run: node scripts/data-health.mjs --summary "$GITHUB_STEP_SUMMARY" --problems "$RUNNER_TEMP/problems.json"',
    'run: node scripts/data-incident.mjs --problems "$RUNNER_TEMP/problems.json" --summary "$GITHUB_STEP_SUMMARY"',
  ]);
  check('...the checkout keeps no credential for git', /persist-credentials: false/.test(job.body.join('\n')));
}
{
  const job = workflows.find((w) => w.file === 'build-samples.yml').jobs.find((j) => j.name === 'workbooks');
  eq('build-samples.yml:workbooks holds no token at all', job.permissions, {});
  check('build-samples.yml:workbooks runs after publication', /needs: \[due, collect, publish\]/.test(job.body.join('\n')));
}

// ── 3. nothing that reads the outside world may open a pull request ──────
// The jobs that fetch a careers board, a filing or a letter, and the one that
// calls a model. Whatever any of them reads, none can act on `main`.
const READS_THE_WORLD = [/sync-ats\.mjs/, /discover-ats\.mjs/, /sync-calendar\.mjs/, /firecrawl/i, /anthropic/i, /thesis-extract\.mjs/, /retrieve-letters\.mjs/, /company-profile/, /sync_econ\.py/, /sync-market-reference\.mjs/, /fx-rates\.mjs/, /sync-printed-d-and-a\.mjs/];
for (const w of workflows) {
  for (const job of w.jobs) {
    const body = job.body.join('\n');
    if (!READS_THE_WORLD.some((r) => r.test(body))) continue;
    const p = job.permissions ?? w.top ?? {};
    check(`${w.file}:${job.name} reads the outside world and cannot open a pull request`, p['pull-requests'] !== 'write');
  }
}

// ── 4. merging ───────────────────────────────────────────────────────────
const merges = workflows
  .flatMap((w) => w.jobs.map((j) => ({ id: `${w.file}:${j.name}`, text: j.scripts.join('\n') })))
  .filter((j) => /gh pr merge/.test(j.text))
  .map((j) => j.id);
// TWO, for the length of the migration and no longer. build-samples keeps
// its proven inline publisher until PR D, which is the deliberate cost of
// not switching every producer at once. PR D deletes the inline one and this
// list goes back to a single entry.
// One job in the repository can merge, and the migration that made it two is
// over. `build-samples` kept its own publisher through the rollout because it
// was the one path to `main` with a proven run behind it; that argument
// expired the moment it moved.
eq('exactly one job in this repository can merge, and it is the shared publisher', merges, ['publish-data.yml:publish']);
// Against what the runner executes, not against the prose: these files
// explain the ruleset at length in comments, and a comment cannot call an API.
const executable = (w) =>
  w.jobs
    .flatMap((j) => j.scripts)
    .join('\n')
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');

for (const w of workflows) {
  const runs = executable(w);
  for (const [what, forbidden] of [
    ['approve a review', /gh pr review|--approve\b/],
    ['reach the review API', /pull_request_review|\/reviews\b/],
    ['touch a ruleset or a branch protection', /rulesets?\b|branch-protection|\/protection\b/],
    ['grant itself a bypass', /bypass/i],
  ]) {
    check(`nothing in ${w.file} tries to ${what}`, !forbidden.test(runs), runs.match(forbidden)?.[0]);
  }
  // The only credential any of this may use is the one GitHub mints for the
  // run. A PAT or an app installation token would carry a person's rights
  // into a machine's hands, and a ruleset cannot tell the difference.
  const tokens = Array.from(w.text.matchAll(/^\s*(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN):\s*(.+)$/gm)).map((m) => m[1].trim());
  check(
    `${w.file} authenticates as the run and nothing else`,
    tokens.every((t) => t === '${{ secrets.GITHUB_TOKEN }}' || t === '${{ github.token }}'),
    tokens.join(' | '),
  );
  check(`${w.file} runs on no trigger that carries a stranger's code`, !/pull_request_target:|issue_comment:|^\s*pull_request:/m.test(w.text));
}

// ── 4b. the run's conclusion, and the sweep behind it ───────────────────
// A stale required source must not stop a healthy one publishing, and must
// not let the morning report success either, so this runs after publication
// and fails the run rather than gating it.
for (const file of ['build-samples.yml', 'collect.yml']) {
  const w = workflows.find((x) => x.file === file);
  const health = w.jobs.find((j) => j.name === 'health');
  if (!health) {
    check(`${file} has a health job`, false, 'the run has no way to report a stale source');
    continue;
  }
  eq(`${file}:health holds no token at all`, health.permissions, {});
  check(`${file}:health runs even when publication did not`, /if: always\(\)/.test(health.body.join('\n')));
  check(`${file}:health fails the run on a stale required source`, /BLOCKING[\s\S]*?= "true"[\s\S]*?exit 1/.test(health.scripts.join('\n')));
  check(`${file}:health publishes nothing and merges nothing`, !/gh pr |git push/.test(health.scripts.join('\n')));

  const collect = w.jobs.find((j) => j.name === 'collect');
  const cb = collect.body.join('\n');
  check(`${file} sweeps every source it owns`, /check-freshness\.mjs/.test(cb));
  check(`${file} writes the freshness table where an operator will see it`, /--summary "\$GITHUB_STEP_SUMMARY"/.test(cb));
  check(`${file} never lets the sweep itself fail the collection`, !/check-freshness[\s\S]{0,240}?exit 1/.test(cb));
  check(`${file} publishes the verdict for the health job to read`, /blocking: \$\{\{ steps\.freshness\.outputs\.blocking \}\}/.test(cb) || /blocking: \$\{\{ steps\.freshness\.outputs\.blocking \}\}/.test(w.text));
}

// ── 5. the publication path itself ───────────────────────────────────────
const reusable = workflows.find((w) => w.file === REUSABLE);
const publish = reusable.jobs.find((j) => j.name === 'publish');
const publishText = publish.body.join('\n');
const publishScripts = publish.scripts.join('\n');

check('the publisher starts from main, not from the ref the run was dispatched on', /ref: main/.test(publishText));
// A queued open-data run must collect against the main its predecessor just
// published to, not the commit it was dispatched on (11 October 2026, run #69).
{
  const collectJob = workflows.find((w) => w.file === 'collect.yml').jobs.find((j) => j.name === 'collect');
  check('the open-data collection checks out main when it starts, not the dispatch commit', /actions\/checkout@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+ref: main/.test(collectJob.body.join('\n')), collectJob.body.slice(0, 20).join('\n'));
}
check('the handoff is unpacked outside the working tree', /path: \$\{\{ runner\.temp \}\}\/handoff/.test(publishText));
check(
  'the publisher re-runs the gate on what it is about to commit',
  /validate-data-publication\.mjs[\s\\]*--producer "\$PRODUCER"[\s\\]*--staged/.test(publishScripts),
);
check('nothing is interpolated into the publisher s shell', !publishScripts.includes('${{'), publishScripts.match(/.*\$\{\{.*/)?.[0]);
check('the pull request body is a file, never an argument', /--body-file/.test(publishScripts) && !/--body\s+["']/.test(publishScripts));
// The branch and the title are looked up from the contract by producer id, so
// a caller cannot name them and nothing a collector read can either.
// Where the data lands is the producer's own business, looked up by an id
// that must already be in the contract table. If a caller could name the
// branch, a caller could publish anywhere.
check('the branch is looked up from the contract', /publication-target\.mjs "\$PRODUCER"/.test(publishScripts));
// Every line, in every step: the PR step, the notice and the merge all read
// the branch, and each must read the contract's.
for (const key of ['BRANCH', 'TITLE', 'REVIEW', 'KIND', 'COLLECTED_BY', 'RUN_ID']) {
  const lines = reusable.lines.filter((l) => l.trim().startsWith(`${key}:`));
  // The contract step itself is the one place REVIEW and RUN_ID come from
  // GitHub and the caller's boolean; every later step reads its verdict.
  const later = lines.filter((l) => !/\$\{\{ (inputs\.review|github\.run_id) \}\}/.test(l));
  check(`the publisher's ${key} comes from the contract, not from its caller`, later.length > 0 && later.every((l) => /\$\{\{ steps\.contract\.outputs\.[a-z_]+ \}\}$/.test(l.trim())), later.join(' | '));
}
// Every reference, not only the interpolated ones: `inputs.merge` is read in
// an `if:` without braces, and a smuggled `inputs.branch` would be too.
// `review` is the fourth, and it is a boolean that names no place: it can
// only move a run from the scheduled branch to its own review branch.
const inputsUsed = Array.from(new Set(Array.from(reusable.text.matchAll(/\binputs\.([a-z_]+)/g)).map((m) => m[1]))).sort();
eq('the publisher reads four inputs and no others', inputsUsed, ['artifact', 'merge', 'producer', 'review']);
const inputsStart = reusable.lines.findIndex((l) => l.trim() === 'inputs:');
const inputsBlock = [];
for (let i = inputsStart + 1; i < reusable.lines.length; i += 1) {
  const line = reusable.lines[i];
  if (line.trim() === '') continue;
  if (indentOf(line) <= 4) break;
  if (/^ {6}[a-z_]+:$/.test(line)) inputsBlock.push(line.trim().slice(0, -1));
}
const inputsDeclared = inputsBlock.sort();
eq('and declares exactly those four', inputsDeclared, ['artifact', 'merge', 'producer', 'review']);
{
  const at = reusable.lines.findIndex((l) => l === '      review:');
  const block = reusable.lines.slice(at, at + 5).join('\n');
  check('review is a boolean, false unless a caller says otherwise', /type: boolean/.test(block) && /default: false/.test(block), block);
}
check('an existing pull request is found before a new one is opened', publishScripts.indexOf('gh pr list') < publishScripts.indexOf('gh pr create'));
check('a pull request that could not be opened stops the run rather than being merged', /if: steps\.pr\.outputs\.number != '' && inputs\.merge/.test(publishText));
check('a merge that fails leaves the pull request open and fails the run', /could not be merged[\s\S]*?exit 1/.test(publishScripts));
check('a publication that changes nothing opens no pull request', /nothing to publish[\s\S]*?number=/.test(publishScripts));

// The archive arrives from a job this one did not watch, and tar will write
// through `../` or a symlink before any gate has run. So it is read first.
check('the archive is inspected before it is unpacked', publishScripts.indexOf('tar -tf') < publishScripts.indexOf('tar -xf'));
// These two used to be shell greps written out here, which meant the policy
// lived in the workflow and could only be read, never exercised. It is now a
// function in the contract module with its own suite, and what this file has
// to pin is that the publisher actually calls it, on both lists tar can give
// it, before extraction. The refusals themselves are proved against archives
// tar really wrote, in publication-contracts.test.mjs.
check('the member names are read from the archive and judged', /tar -tf\s+"\$archive"[\s\S]*?members\.txt/.test(publishScripts));
check('so are the member types, which is how a symlink announces itself', /tar -tvf\s+"\$archive" \| cut -c1[\s\S]*?types\.txt/.test(publishScripts));
check(
  'and both go to the validator, from the checkout, before anything is unpacked',
  /validate-archive-members\.mjs[\s\S]*?--members[\s\S]*?--types/.test(publishScripts) &&
    publishScripts.indexOf('validate-archive-members.mjs') < publishScripts.indexOf('tar -xf'),
);
check('extraction claims no ownership or permissions from the archive', /--no-same-owner --no-same-permissions/.test(publishScripts));

// Everything the privileged job reaches for is GitHub's, and both actions are
// held at a digest. No toolchain download, no third-party action, no wildcard.
const publishUses = publish.body.filter((l) => /^\s+- uses:/.test(l)).map((l) => l.split('uses:')[1].trim());
eq('the publisher runs two actions, both pinned by digest', publishUses, [
  'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0',
  'actions/download-artifact@634f93cb2916e3fdff6788551b99b062d0335ce0 # v5.0.0',
]);
check('the publisher installs no toolchain', !/setup-node|setup-python|npm (ci|install)|pip install/.test(publishText));
check('the publisher reaches nothing but GitHub', !/curl|wget|fetch\(/.test(publishScripts));
// One group across every caller: two producers committing into the same
// branch history at once is how one of them publishes over the other. A
// review publication queues alone, one group per run, so it can never
// displace a scheduled publication waiting in the shared one. The condition
// is publicationTarget()'s, written out; the scheduled value is the literal.
check(
  'scheduled publishers are serialised repository-wide, and each review run queues alone',
  /^concurrency:\n {2}group: \$\{\{ \(github\.ref == 'refs\/heads\/main' && !inputs\.review\) && 'publish-data' \|\| format\('publish-data-review-\{0\}', github\.run_id\) \}\}\n {2}cancel-in-progress: false$/m.test(reusable.text),
  reusable.text.match(/^concurrency:\n.*\n.*/m)?.[0],
);

// ── 5b. scheduled and review publications never share a branch ──────────
// 20 October 2026: a controlled run's pull request (#192) sat on the
// scheduled branch, and the scheduled run two minutes later force-pushed it
// and merged it with its own contents. These pin the separation in the
// workflow; publication-contracts.test.mjs pins the rule, and
// publication-review.test.mjs runs these very scripts against real git.
{
  const steps = publishText.split('      - name: ');
  const step = (prefix) => steps.find((x) => x.startsWith(prefix)) ?? '';
  const contract = step("Read the producer's contract");
  check('the target is decided from the run\'s own ref and id, by main\'s script', /node scripts\/publication-target\.mjs "\$PRODUCER" --ref "\$REF" --run-id "\$RUN_ID" --review "\$REVIEW"/.test(contract), contract);
  eq(
    'and those arrive from GitHub and the caller\'s boolean, and from nothing else',
    contract.split('\n').filter((l) => /^ {10}[A-Z_]+:/.test(l)).map((l) => l.trim()),
    ['PRODUCER: ${{ inputs.producer }}', 'REF: ${{ github.ref }}', 'RUN_ID: ${{ github.run_id }}', 'REVIEW: ${{ inputs.review }}'],
  );
  const pr = step('Open or update the data pull request');
  const prRun = pr.slice(pr.indexOf('run: |'));
  check('the scheduled path refuses to write a review branch', /\*-review-\*\) echo "::error::the scheduled publication never writes a review branch/.test(prRun));
  check('a review run writes only the branch named for its own run', /\*-review-"\$RUN_ID"\) ;;/.test(prRun));
  check(
    'before the scheduled path force-pushes, it reads the commits on any open pull request there and lets main\'s check decide',
    /gh pr view "\$open" --json commits > "\$RUNNER_TEMP\/open-commits\.json"/.test(prRun) &&
      /node scripts\/check-publication-branch\.mjs[\s\\]*--producer "\$PRODUCER"[\s\\]*--pr "\$open"[\s\\]*--commits "\$RUNNER_TEMP\/open-commits\.json"/.test(prRun) &&
      prRun.indexOf('check-publication-branch.mjs') < prRun.indexOf('git push'),
  );
  check('every commit says which path made it', /--trailer "Publication: \$KIND"[\s\\]*--trailer "Collected-by: \$COLLECTED_BY"[\s\\]*--trailer "Publication-run: \$RUN_ID"/.test(prRun));
  check('a review pull request is opened as a draft', /if \[ "\$REVIEW" = "true" \]; then draft=\(--draft\); fi/.test(prRun) && /gh pr create --base main --head "\$BRANCH" "\$\{draft\[@\]\}"/.test(prRun));
  check('and its body is written by main\'s gate, saying it is for review', /report=\(--ref "\$COLLECTED_BY" --review "\$COLLECTED_BY" --base "\$base"\)/.test(prRun) && /"\$\{report\[@\]\}"/.test(prRun));
  check('the scheduled body still says it was collected by main', /report=\(--ref main\)/.test(prRun));

  const merge = step('Merge the data pull request');
  const cond = merge.split('\n').find((l) => l.trim().startsWith('if:'))?.trim();
  eq('merging needs the caller\'s ref to be main and the contract to say scheduled', cond, "if: steps.pr.outputs.number != '' && inputs.merge && github.ref == 'refs/heads/main' && steps.contract.outputs.review == 'false'");
  check('and the merge step itself refuses a review branch', /\*-review-\*\) echo "::error::\$BRANCH is a review branch/.test(merge));
  check('and a pull request whose head is not the scheduled branch', /headRefName[\s\S]*?if \[ "\$head" != "\$BRANCH" \]/.test(merge) && merge.indexOf('headRefName') < merge.indexOf('gh pr merge'));
  const notice = step('Leave a collection from another branch');
  eq('a review publication is announced whatever merge says', notice.split('\n').find((l) => l.trim().startsWith('if:'))?.trim(), "if: steps.pr.outputs.number != '' && (github.ref != 'refs/heads/main' || steps.contract.outputs.review == 'true')");

  // The one caller that offers review-only, and what it may pass. Every
  // other caller passes nothing, so on main it is scheduled and on any other
  // ref it is review-only regardless.
  const col = workflows.find((w) => w.file === 'collect.yml').text;
  eq('collect.yml marks a run review-only only from its own boolean dispatch input', [...col.matchAll(/^\s+review:\s*(.+)$/gm)].map((m) => m[1]), ['${{ inputs.review_only == true }}']);
  for (const f of ['build-samples.yml', 'discover-ats.yml', 'market-reference.yml']) {
    eq(`${f} passes no review flag, so only its ref decides`, /^\s+review:/m.test(workflows.find((w) => w.file === f).text), false);
  }
}

// A downstream announcement waits for the merge. The daily social post reads
// the calendar, the deal tape and the chartbook, so announcing a collection
// that failed to publish is announcing yesterday's data.
{
  const job = workflows.find((w) => w.file === 'collect.yml').jobs.find((j) => j.name === 'notify');
  check("collect.yml:notify runs only after a successful merge", /needs\.publish\.outputs\.merged == 'true'/.test(job.body.join('\n')));
  // And not at all, for now: public posting is switched off independently of
  // publication, by a literal, so that merging data never starts posting and
  // turning posting on is its own reviewed change.
  const cond = job.body.find((l) => /^ {4}if:/.test(l))?.trim();
  eq('collect.yml:notify is disabled by a literal false, whatever publication does', cond, "if: false && needs.publish.outputs.merged == 'true'");
  eq('collect.yml:notify holds a read-only token', job.permissions, { contents: 'read' });
}

// The 13F hook tells the site which pages a merged publication changed. It
// waits for the merge, reads only (the pull request, to find the merge
// commit), and can never fail the run.
{
  const job = workflows.find((w) => w.file === 'collect.yml').jobs.find((j) => j.name === 'revalidate-13f');
  const cond = job.body.find((l) => /^ {4}if:/.test(l))?.trim();
  eq('collect.yml:revalidate-13f runs only after a successful merge', cond, "if: needs.publish.outputs.merged == 'true'");
  eq('collect.yml:revalidate-13f holds a read-only token', job.permissions, { contents: 'read', 'pull-requests': 'read' });
  check('collect.yml:revalidate-13f never fails the run', /continue-on-error: true/.test(job.body.join('\n')));
  check('collect.yml:revalidate-13f reads only its own secret', !/secrets\.(?!THIRTEENF_REVALIDATE_SECRET\b)[A-Z_]+/.test(job.body.join('\n')));
}

// The collecting jobs are the ones with the credentials and the network, so
// the properties that matter there are the negative ones.
for (const [file, name] of [['build-samples.yml', 'collect'], ['collect.yml', 'collect'], ['discover-ats.yml', 'discover']]) {
  const w = workflows.find((x) => x.file === file);
  const job = w.jobs.find((j) => j.name === name);
  const text = job.scripts.join('\n');
  eq(`${file}:${name} holds a read-only token`, job.permissions, { contents: 'read' });
  check(`${file}:${name} pushes nothing`, !/git push/.test(text));
  check(`${file}:${name} opens and merges nothing`, !/gh pr /.test(text));
  // Before the handoff specifically: discover-ats also uploads a dry-run
  // report, which is a deliverable rather than something to publish.
  check(`${file}:${name} runs a gate before the handoff leaves it`, job.body.join('\n').indexOf('validate-') < job.body.join('\n').indexOf('runner.temp }}/handoff'));
  check(`${file}:${name} stages everything, so a stray change fails rather than hides`, /git add -A/.test(text) && !/git add data\//.test(text));
  // The defect this replaced: a push inside a retry loop left the loop's exit
  // status to whatever ran last, so a refused push reported success.
  check(`${file}:${name} has no retry loop that can swallow a failure`, !/for i in [\s\S]{0,200}?git (push|pull)/.test(text));
}

// The run's conclusion. A stale required source must not stop a healthy one
// publishing, and must not let the morning report success either, so this
// runs after publication and fails the run rather than gating it.
for (const file of ['build-samples.yml', 'collect.yml']) {
  const w = workflows.find((x) => x.file === file);
  const health = w.jobs.find((j) => j.name === 'health');
  if (!health) {
    check(`${file} has a health job`, false, 'the run has no way to report a stale source');
    continue;
  }
  const text = health.body.join('\n');
  eq(`${file}:health holds no token at all`, health.permissions, {});
  // build-samples publishes in the same run, so its health job waits for
  // that job too. collect.yml does not publish yet; it gains the second
  // dependency in PR C, when it has something to wait for.
  check(`${file}:health runs after everything else in its workflow`, /needs: \[(due, )?collect(, publish)?\]/.test(text));
  check(`${file}:health runs even when publication did not`, /if: always\(\)/.test(text));
  check(`${file}:health fails the run on a stale required source`, /BLOCKING[\s\S]*?= "true"[\s\S]*?exit 1/.test(health.scripts.join('\n')));
  check(`${file}:health publishes nothing and merges nothing`, !/gh pr |git push/.test(health.scripts.join('\n')));
  // The sweep reads the working tree after collection and before the gate.
  const collect = w.jobs.find((j) => j.name === 'collect');
  const cb = collect.body.join('\n');
  const staged = cb.indexOf('Stage the collection');
  check(
    `${file} sweeps every source before it stages anything`,
    staged === -1 ? /check-freshness\.mjs/.test(cb) : cb.indexOf('check-freshness.mjs') < staged,
  );
  check(`${file} writes the freshness table to the job summary`, /--summary "\$GITHUB_STEP_SUMMARY"/.test(cb));
  check(`${file} never lets the sweep itself fail the collection`, !/check-freshness[\s\S]{0,200}?exit 1/.test(cb));
}


// ── who decides whether the proposed bytes may be published ─────────────
// The invariant: unprivileged collection may propose bytes, and only code
// and policy already on `main` may decide whether those bytes are safe.
//
// An earlier draft of the publisher ran `node "$RUNNER_TEMP/handoff/gate.mjs"`
// — a gate the producer had copied into the artifact. Every other control in
// that job sits downstream of the gate, so a producer able to supply its own
// judge could approve of whatever else it supplied. These checks exist so
// that cannot come back quietly.
// Every job that unpacks a handoff, not only the shared one. The inline
// publisher in `build-samples` has the same power and had the same defect.
// One entry, and a check below that there can only be one: a second workflow
// growing its own `tar -xf` is a second publisher, whatever the job is called.
const PUBLISHERS = [
  ['publish-data.yml', 'publish'],
];
for (const [file, name] of PUBLISHERS) {
  const w = workflows.find((x) => x.file === file);
  const job = w.jobs.find((j) => j.name === name);
  const script = job.scripts.join('\n');
  const where = `${file}:${name}`;

  check(`${where} executes nothing out of the handoff`, !/\b(node|bash|sh|python3?)\s+["'$]*\{?\{?\s*(\$RUNNER_TEMP|\$\{\{ runner\.temp \}\})/.test(script), script.match(/\b(node|bash|sh|python3?)\s+\S*(RUNNER_TEMP|runner\.temp)\S*/g)?.join(' ; '));
  check(`${where} names no gate.mjs at all`, !/gate\.mjs/.test(w.text));
  check(`${where} runs every script from its own checkout`, (script.match(/\bnode\s+(\S+)/g) ?? []).every((m) => m.replace(/^node\s+/, '').startsWith('scripts/')), (script.match(/\bnode\s+(\S+)/g) ?? []).join(' ; '));
  check(`${where} judges the archive members before unpacking`, /validate-archive-members\.mjs/.test(script));
  check(`${where} reads both the names and the types from the archive`, /tar -tf\s+"\$archive"/.test(script) && /tar -tvf\s+"\$archive" \| cut -c1/.test(script));
  check(`${where} judges them before tar writes anything`, script.indexOf('validate-archive-members.mjs') < script.indexOf('tar -xf'));
  check(`${where} claims no ownership or permissions from the archive`, /--no-same-owner --no-same-permissions/.test(script));
  check(`${where} gates the staged diff, not the archive's own claim`, /--staged "\$RUNNER_TEMP\/publishing\.txt"/.test(script) && /git diff --cached --name-only > "\$RUNNER_TEMP\/publishing\.txt"/.test(script));
  check(`${where} gates it before committing`, Math.max(script.indexOf('validate-publication.mjs'), script.indexOf('validate-data-publication.mjs')) < script.indexOf('git commit'));
  check(`${where} gates it before opening a pull request`, Math.max(script.indexOf('validate-publication.mjs'), script.indexOf('validate-data-publication.mjs')) < script.indexOf('gh pr create'));
  check(`${where} writes the pull request body itself`, /--report "\$RUNNER_TEMP\/pr-body\.md"/.test(script) && !/handoff\/pr-body/.test(w.text));
  check(`${where} checks out main and nothing else`, /ref: main/.test(w.text));
  // Nothing a careers board returned may reach the pull request unchecked,
  // and nothing it returned may decide anything at all. The board count is
  // the only value the publisher cannot work out for itself, so it is the
  // only one these rules have to hold.
  const boardLines = script.split('\n').filter((l) => l.includes('BOARDS'));
  check(`${where} re-checks the shape of anything the collector passed it`, !boardLines.length || boardLines.some((l) => /grep -qE '\^\[0-9\]\+\/\[0-9\]\+ boards/.test(l)));
  check(`${where} falls back rather than failing on a malformed one`, !boardLines.length || boardLines.some((l) => /BOARDS=unknown/.test(l)));
  check(`${where} never lets it end the run`, !boardLines.some((l) => /exit\s+\d/.test(l)));
  // It may reach the report and nothing else: not the branch, not the title,
  // not the commit, not the merge, not either validator's arguments.
  eq(
    `${where} lets it reach the pull request body and nothing else`,
    boardLines.filter((l) => /(branch=|git commit|git push|gh pr|validate-archive-members|--staged|--producer|--next)/.test(l)),
    [],
  );
  check(`${where} passes it only as --boards`, !boardLines.some((l) => /\$BOARDS/.test(l) && !/--boards "\$BOARDS"/.test(l) && !/printf '%s' "\$\{BOARDS:-\}"/.test(l)), boardLines.join(' ; '));
}

const publisher = workflows.find((w) => w.file === 'publish-data.yml');
const pub = publisher.jobs.find((j) => j.name === 'publish');
const pubScript = pub.scripts.join('\n');
const pubText = publisher.text;

check(
  'the publisher never executes anything out of the handoff',
  !/\b(node|bash|sh|python3?)\s+["'$]*\{?\{?\s*(\$RUNNER_TEMP|\$\{\{ runner\.temp \}\})/.test(pubScript),
  pubScript.match(/\b(node|bash|sh|python3?)\s+\S*(RUNNER_TEMP|runner\.temp)\S*/g)?.join(' ; '),
);
check('the publisher names no gate.mjs at all', !/gate\.mjs/.test(pubText));
check(
  'every script the publisher runs comes from its own checkout',
  (pubScript.match(/\bnode\s+(\S+)/g) ?? []).every((m) => m.replace(/^node\s+/, '').startsWith('scripts/')),
  (pubScript.match(/\bnode\s+(\S+)/g) ?? []).join(' ; '),
);
check('the publisher checks the archive members before unpacking', /validate-archive-members\.mjs/.test(pubScript));
check('the publisher gates the staged diff before committing', /validate-data-publication\.mjs/.test(pubScript));
check(
  'the member check runs before tar writes anything',
  pubScript.indexOf('validate-archive-members.mjs') < pubScript.indexOf('tar -xf'),
);
check(
  'the gate runs before the commit',
  pubScript.indexOf('validate-data-publication.mjs') < pubScript.indexOf('git commit'),
);
check(
  'the pull request body is written by the publisher, not carried in the handoff',
  /--report "\$RUNNER_TEMP\/pr-body\.md"/.test(pubScript) && !/handoff\/pr-body/.test(pubText),
);
check('the publisher checks out main and nothing else', /ref: main/.test(pubText));

// The other half of the same invariant: a producer may hand over generated
// data, and nothing else. A `cp` of anything into the handoff is how the
// gate got there the first time.
for (const w of workflows) {
  for (const j of w.jobs) {
    const body = j.body.join('\n');
    if (!/handoff/.test(body)) continue;
    // No exemptions. `build-samples` held one until its inline publisher
    // was fixed: it copied its gate in beside the archive and ran that copy,
    // which is the same defect the shared publisher was corrected for and
    // sat in the producer that actually feeds the site.
    check(
      `${w.file}:${j.name} puts only the archive in the handoff`,
      !/\bcp\s+\S*scripts\//.test(body) && !/\bcp\s+\S+\s+"?\$RUNNER_TEMP\/handoff/.test(body),
      body.match(/\bcp\s+.*/g)?.join(' ; '),
    );
    check(
      `${w.file}:${j.name} builds that archive from the staged list`,
      !/tar -cf/.test(body) || /tar -cf "\$RUNNER_TEMP\/handoff\/publishable\.tar" -T "\$RUNNER_TEMP\/staged\.txt"/.test(body),
    );
  }
}

// The first producer on the shared publisher opens a pull request and stops.
// Opening one is reversible by closing it; merging one is not, and a merge in
// the same minute as the dispatch leaves nothing to inspect in between.
const ats = workflows.find((w) => w.file === 'discover-ats.yml');
check('discover-ats delegates publication rather than merging inline', /uses: \.\/\.github\/workflows\/publish-data\.yml/.test(ats.text));
check('discover-ats does not merge its own data pull request', /merge: false/.test(ats.text));
check('and the publisher honours that', /if: steps\.pr\.outputs\.number != '' && inputs\.merge/.test(pubText));
check('the conditions for changing it to true are written down beside it', /WHAT WOULD JUSTIFY `true`/.test(ats.text));

// Pinned by digest, on both halves of the first migrated producer. A moved
// tag on the privileged half would be a moved tag on every producer at once;
// on the collecting half it is a moved tag in front of 160 careers sites.
// The rule that matters, applied everywhere: a job that can write must not
// run an action whose tag could move under it. A moved tag in front of a
// token that can merge is a different thing from a moved tag in front of a
// crawler.
const floating = (lines) =>
  lines
    .filter((l) => /^\s*(- )?uses:/.test(l))
    .map((l) => l.split('uses:')[1].trim())
    .filter((u) => !u.startsWith('./') && !/@[0-9a-f]{40}\b/.test(u));

const writeJobs = [];
const stillFloating = [];
for (const w of workflows) {
  for (const j of w.jobs) {
    const perms = j.permissions ?? {};
    if (perms.contents !== 'write' && perms['pull-requests'] !== 'write') continue;
    writeJobs.push(`${w.file}:${j.name}`);
    if (floating(j.body).length) stillFloating.push(`${w.file}:${j.name}`);
  }
}
check('there is more than one job that can write, so this rule has work to do', writeJobs.length >= 2, writeJobs.join(', '));
// The list PR B opened and #65 left for this stage to close. `collect.yml`
// was the last producer pushing to `main` itself; it now delegates, its
// collecting job is read-only, and nothing that can write runs an action
// whose tag could move under it.
eq('every job that can write pins every action it runs', stillFloating, []);

// Two workflows pin everything, collecting half included, and are held to it
// so the discipline cannot quietly retreat to the privileged job alone.
for (const file of ['discover-ats.yml', 'publish-data.yml']) {
  const w = workflows.find((x) => x.file === file);
  eq(`${file} pins every action it runs to a commit`, floating(w.text.split('\n')), []);
  check(`${file} runs at least one action`, /uses:/.test(w.text));
}


// ── who may merge: a literal in each caller, never an expression ─────────
// `collect.yml` showed both halves of the road work (runs 36235700643 and
// 36314107305, #81) and passes `merge: true`, as does `build-samples.yml`
// (runs 36239658094, 36318725360 and 36345074870, #82). The ATS registry must
// stay structurally incapable of merging, on every trigger, with no input
// anybody could set wrong at four in the morning.
{
  const ats = workflows.find((w) => w.file === 'discover-ats.yml').text;
  const col = workflows.find((w) => w.file === 'collect.yml').text;
  const bs = workflows.find((w) => w.file === 'build-samples.yml').text;
  for (const [file, text] of [['build-samples.yml', bs], ['collect.yml', col], ['discover-ats.yml', ats]]) {
    const passed = [...text.matchAll(/^\s+merge:\s*(\S+)\s*$/gm)].map((m) => m[1]);
    const want = file === 'collect.yml' || file === 'build-samples.yml' ? 'true' : 'false';
    eq(`${file} passes merge, and passes it as a literal ${want}`, passed, [want]);
    check(`${file} does not decide it from an input, a secret or an expression`, !/merge:\s*\$\{\{/.test(text));
  }
  // Nor by the back door: a workflow-level input called `merge` or `publish`
  // that a dispatch could set and something downstream could read.
  for (const [file, text] of [['build-samples.yml', bs], ['collect.yml', col]]) {
    const inputs = [...text.matchAll(/^ {6}(\w[\w-]*):\s*$/gm)].map((m) => m[1]);
    eq(`${file} offers no dispatch input that could turn merging on`, inputs.filter((i) => /^(merge|publish)$/.test(i)), []);
  }
  check('and the conditions for changing it are written down beside it', /WHAT WOULD JUSTIFY `true`/.test(col));
}

// ── an absent answer is not an all-clear ────────────────────────────────
// `blocking` and `degraded` come from a step inside the collecting job. If
// that job dies before reaching it, both arrive as empty strings, and empty
// is not false. The health job used to read that as an all-clear and print
// "every required source is within its horizon" over a collection that never
// happened. The run was red either way, but the operator was told the
// opposite of the truth.
//
// Run the real script, out of the real workflow, under the situations it has
// to tell apart.
{
  for (const file of ['collect.yml', 'build-samples.yml']) {
  const health = workflows.find((w) => w.file === file).jobs.find((j) => j.name === 'health');
  const script = join(mkdtempSync(join(tmpdir(), 'health-')), 'health.sh');
  writeFileSync(script, health.scripts.join('\n'));

  const run = (env) => {
    try {
      return { code: 0, out: execFileSync('bash', [script], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', stdio: 'pipe' }) };
    } catch (err) {
      return { code: err.status ?? -1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
    }
  };
  const ALL_CLEAR = /every required source is within its horizon/;

  for (const [name, env, wantCode, wantSays] of [
    ['the collecting job failed', { COLLECT: 'failure', PUBLISH: 'skipped' }, 1, /could not establish an all-clear/],
    // The realistic one, and the one an all-clear would be most misleading
    // over: the sweep ran and wrote its verdict, and a later step — staging,
    // the gate, the upload — failed. Both outputs are present and both say
    // everything is fine, because on the morning's data it was; nothing was
    // published all the same.
    ['the sweep ran and a later step failed', { COLLECT: 'failure', PUBLISH: 'skipped', BLOCKING: 'false', DEGRADED: 'false' }, 1, /the collection did not finish/],
    ['the collecting job was cancelled', { COLLECT: 'cancelled', PUBLISH: 'skipped' }, 1, /could not establish an all-clear/],
    ['the collection finished but publication failed', { COLLECT: 'success', PUBLISH: 'failure', BLOCKING: 'false', DEGRADED: 'false' }, 1, /publication did not/],
    ['the collection reported success but wrote no verdict', { COLLECT: 'success', PUBLISH: 'success', BLOCKING: '', DEGRADED: '' }, 1, /wrote no freshness verdict/],
    ['the collection finished and a required source is stale', { COLLECT: 'success', PUBLISH: 'success', BLOCKING: 'true', DEGRADED: 'false' }, 1, /not been collected inside its horizon/],
  ]) {
    const r = run(env);
    eq(`${name}: the run fails`, r.code, wantCode);
    check(`${name}: and says why`, wantSays.test(r.out), r.out.trim());
    check(`${name}: and never claims an all-clear`, !ALL_CLEAR.test(r.out), r.out.trim());
  }

  for (const [name, env] of [
    ['everything worked', { COLLECT: 'success', PUBLISH: 'success', BLOCKING: 'false', DEGRADED: 'false' }],
    ['everything worked and there was nothing to publish', { COLLECT: 'success', PUBLISH: 'skipped', BLOCKING: 'false', DEGRADED: 'false' }],
    ['everything worked and an optional source is degraded', { COLLECT: 'success', PUBLISH: 'success', BLOCKING: 'false', DEGRADED: 'true' }],
  ]) {
    const r = run(env);
    eq(`${name}: the run passes`, r.code, 0);
    check(`${name}: and the all-clear is stated`, ALL_CLEAR.test(r.out), r.out.trim());
  }
  const degraded = run({ COLLECT: 'success', PUBLISH: 'success', BLOCKING: 'false', DEGRADED: 'true' });
  check(`${file}: a degraded optional source is a warning, not a failure`, /::warning::/.test(degraded.out));
  }
}

// The Hiring Pulse's record. Judged after publication, so a day with a
// problem is still recorded, and red when the record is not whole: an absent
// verdict from a collection that finished is not an all-clear either.
{
  const w = workflows.find((x) => x.file === 'build-samples.yml');
  const job = w.jobs.find((j) => j.name === 'board-checks');
  eq('build-samples.yml:board-checks holds no token at all', job.permissions, {});
  check('build-samples.yml:board-checks runs after publication, whatever happened', /needs: \[(due, )?collect, publish\]/.test(job.body.join('\n')) && /if: always\(\)/.test(job.body.join('\n')));
  check('the collect job checks the record and hands the verdict on', /node scripts\/check-board-checks\.mjs[\s\\]*--running[\s\\]*--through today/.test(w.text) && /board_checks: \$\{\{ steps\.boardchecks\.outputs\.board_checks \}\}/.test(w.text));
  check('the collect job publishes the collection-method registry', /run: node scripts\/collection-method\.mjs --publish/.test(w.text));
  const script = join(mkdtempSync(join(tmpdir(), 'board-checks-')), 'board-checks.sh');
  writeFileSync(script, job.scripts.join('\n'));
  const run = (env) => {
    try {
      return { code: 0, out: execFileSync('bash', [script], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', stdio: 'pipe' }) };
    } catch (err) {
      return { code: err.status ?? -1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
    }
  };
  eq('a whole record passes', run({ COLLECT: 'success', BOARD_CHECKS: 'ok' }).code, 0);
  eq('a record with a problem fails the run', run({ COLLECT: 'success', BOARD_CHECKS: 'problems' }).code, 1);
  eq('a finished collection that wrote no verdict fails the run', run({ COLLECT: 'success', BOARD_CHECKS: '' }).code, 1);
  eq('a collection that did not finish is left to Source health', run({ COLLECT: 'failure', BOARD_CHECKS: '' }).code, 0);
  // December 2026: a collapse that persists, no worse, is reported, not red.
  const known = run({ COLLECT: 'success', PUBLISH: 'success', BLOCKING: 'false', BOARD_CHECKS: 'degraded', COVERAGE: 'degraded' });
  eq('a known degraded coverage, no worse than the day before, passes with a warning', [known.code, /::warning::coverage is degraded/.test(known.out)], [0, true]);
  eq('...and the run says published-degraded-coverage', /tracker status: published-degraded-coverage/.test(known.out), true);
  const dropped = run({ COLLECT: 'success', PUBLISH: 'success', BLOCKING: 'false', BOARD_CHECKS: 'problems', COVERAGE: 'dropped' });
  eq('a new or worsening drop fails the run', [dropped.code, /tracker status: published-degraded-coverage/.test(dropped.out)], [1, true]);
  eq('a healthy morning says published-healthy', /tracker status: published-healthy/.test(run({ COLLECT: 'success', PUBLISH: 'success', BLOCKING: 'false', BOARD_CHECKS: 'ok', COVERAGE: 'ok' }).out), true);
  eq('a stale required source says stale-feed', /tracker status: stale-feed/.test(run({ COLLECT: 'success', PUBLISH: 'success', BLOCKING: 'true', BOARD_CHECKS: 'ok', COVERAGE: 'ok' }).out), true);
  eq('a collection that did not finish says collection-failure', /tracker status: collection-failure/.test(run({ COLLECT: 'failure', PUBLISH: 'skipped', BOARD_CHECKS: '' }).out), true);
  eq('...and so does one whose publication failed', /tracker status: collection-failure/.test(run({ COLLECT: 'success', PUBLISH: 'failure', BLOCKING: 'false', BOARD_CHECKS: 'ok' }).out), true);
}

// The tracker's `due` job (5 December 2026): two daily schedules, and whichever
// GitHub starts first in a UTC day collects. It may stop a run only when main
// already holds that day's board checks, only on those two schedules, and the
// reports that follow stand down only when it said so.
{
  const w = workflows.find((x) => x.file === 'build-samples.yml');
  const due = w.jobs.find((j) => j.name === 'due');
  const body = due ? due.body.join('\n') : '';
  check('build-samples.yml:due exists', !!due);
  // `actions: read` since December 2026: it reads why a day has no board-check
  // file from the run history (scripts/explain-gaps.mjs). Read-only, and in
  // the one job that fetches nothing from the outside world but GitHub.
  eq('build-samples.yml:due can only read', due?.permissions, { contents: 'read', actions: 'read' });
  check('build-samples.yml:due reads nothing from the outside world', !READS_THE_WORLD.some((r) => r.test(body)));
  const dueScripts = due ? due.scripts.join('\n') : '';
  check('build-samples.yml:due runs nothing but its own check and the gap evidence', (dueScripts.match(/\bnode\s+(\S+)/g) ?? []).every((m) => m === 'node scripts/explain-gaps.mjs'));
  {
    // One vocabulary for the tracker's state, in the run and in Data health.
    const { TRACKER_STATUSES } = await import('../../lib/run-status.mjs');
    const said = [...new Set([...w.text.matchAll(/status=([a-z-]+)/g)].map((m) => m[1]))].sort();
    eq('build-samples.yml says the tracker\'s state in lib/run-status.mjs\'s words', said, [...TRACKER_STATUSES].sort());
  }
  check('...it stops a run only when main holds today\'s board-check file', /if \[ -f "data\/board-checks\/\$today\.json" \]/.test(body) && /today=\$\(date -u \+%F\)/.test(body));
  check('...and only on the two daily schedules, never a dispatch or the Saturday run', /case "\$SCHEDULE" in\n\s+'30 6 \* \* \*'\|'15 14 \* \* \*'\)/.test(body) && /SCHEDULE: \$\{\{ github\.event\.schedule \}\}/.test(body));
  check('...and both those schedules exist', /- cron: '30 6 \* \* \*'/.test(readFileSync(join(DIR, 'build-samples.yml'), 'utf8')) && /- cron: '15 14 \* \* \*'/.test(readFileSync(join(DIR, 'build-samples.yml'), 'utf8')));
  const collect = w.jobs.find((j) => j.name === 'collect').body.join('\n');
  check('build-samples.yml:collect waits for due and runs only when it says so', /needs: due\n\s+if: needs\.due\.outputs\.run == 'true'/.test(collect));
  for (const name of ['board-checks', 'health']) {
    const t = w.jobs.find((j) => j.name === name).body.join('\n');
    check(`build-samples.yml:${name} stands down only when due said today is collected`, /if: always\(\) && needs\.due\.outputs\.run != 'false'/.test(t));
  }
  // And the script itself, run: a day already on main stops only the daily schedules.
  const dir = mkdtempSync(join(tmpdir(), 'due-'));
  const dueScript = join(dir, 'due.sh');
  writeFileSync(dueScript, due.scripts.join('\n'));
  const decide = (schedule, haveToday) => {
    const ws = mkdtempSync(join(tmpdir(), 'due-ws-'));
    execFileSync('mkdir', ['-p', join(ws, 'data/board-checks')]);
    if (haveToday) writeFileSync(join(ws, 'data/board-checks', `${new Date().toISOString().slice(0, 10)}.json`), '{}');
    const out = join(ws, 'out');
    writeFileSync(out, '');
    execFileSync('bash', ['-eo', 'pipefail', dueScript], { cwd: ws, env: { PATH: process.env.PATH, SCHEDULE: schedule, GITHUB_OUTPUT: out }, encoding: 'utf8' });
    return readFileSync(out, 'utf8').trim();
  };
  eq('the 06:30 schedule with today on main collects nothing', decide('30 6 * * *', true), 'run=false');
  eq('the 14:15 backstop with today on main collects nothing', decide('15 14 * * *', true), 'run=false');
  eq('the 14:15 backstop with today missing collects', decide('15 14 * * *', false), 'run=true');
  eq('the Saturday evening run always collects', decide('0 17 * * 6', true), 'run=true');
  eq('a dispatch always collects', decide('', true), 'run=true');
}

// And the two say it the same way. An operator reading two morning emails
// should not have to learn two vocabularies.
{
  const script = (f) => workflows.find((w) => w.file === f).jobs.find((j) => j.name === 'health').scripts.join('\n');
  eq('both health jobs run the same script, word for word', script('collect.yml'), script('build-samples.yml'));
}

// Exactly one workflow unpacks a handoff. A second `tar -xf` anywhere is a
// second publisher, whatever the job is called.
{
  const unpackers = workflows.filter((w) => /tar -xf/.test(w.text)).map((w) => w.file).sort();
  eq('exactly one workflow unpacks a producer handoff', unpackers, ['publish-data.yml']);
}

// ── every external action in the migrated workflow is pinned ────────────
// The rule reaches write-capable jobs everywhere. This workflow is being
// rewritten anyway, and the repository has taken digest pinning as the
// invariant rather than the precaution, so its read-only jobs come too.
{
  const col = workflows.find((w) => w.file === 'collect.yml');
  const external = [...col.text.matchAll(/uses:\s+(\S+)/g)].map((m) => m[1]).filter((u) => !u.startsWith('./'));
  eq('collect.yml pins every action it runs to a commit', external.filter((u) => !/@[0-9a-f]{40}$/.test(u)), []);
  check('and it runs several', external.length >= 4);
  // `build-samples.yml`'s collecting job is the last place a tag still
  // floats. Named rather than forgotten: it is read-only, it is not this
  // stage's file, and a sweep of its own closes it.
  const stillLoose = workflows
    .filter((w) => [...w.text.matchAll(/uses:\s+(\S+)/g)].some((m) => !m[1].startsWith('./') && !/@[0-9a-f]{40}$/.test(m[1])))
    .map((w) => w.file)
    .sort();
  eq('and no workflow anywhere still runs an action on a floating tag', stillLoose, []);
}

// ── the handoff, once more, for this producer ───────────────────────────
// Asserted against the file rather than inherited from the loop above, so a
// reader of this stage can see it stated for the workflow it migrates.
{
  const col = workflows.find((w) => w.file === 'collect.yml');
  const pack = col.jobs.find((j) => j.name === 'collect').body.join('\n');
  check('collect.yml packs the archive and copies nothing beside it', !/\bcp\s+/.test(pack), pack.match(/\bcp\s+.*/g)?.join(' ; '));
  check('collect.yml builds that archive from the staged list', /tar -cf "\$RUNNER_TEMP\/handoff\/publishable\.tar" -T "\$RUNNER_TEMP\/staged\.txt"/.test(pack));
  check('collect.yml writes no pull request body', !/--report/.test(pack));
  check('collect.yml still runs the gate before the handoff leaves it', pack.indexOf('validate-data-publication.mjs') < pack.indexOf('handoff'));
}


// ── a review run started from a seed ───────────────────────────────────
// 22 October 2026: review runs dispatched from branches carrying an earlier
// run's precedent file all started from published main, because this job
// checks out main. `seed_ref` replaces main's two precedent files with a
// branch's before any collector runs, and nothing else of the branch. These
// pin how the workflow reaches it; scripts/__tests__/precedent-seed.test.mjs
// runs the script against real git, and publication-review.test.mjs runs the
// publisher over a seeded collection.
{
  const col = workflows.find((w) => w.file === 'collect.yml');
  const job = col.jobs.find((j) => j.name === 'collect');
  const body = job.body.join('\n');
  const steps = body.split('\n      - ');
  const seedStep = steps.find((x) => x.startsWith('name: Start the precedent collector')) ?? '';
  {
    const at = col.lines.findIndex((l) => l === '      seed_ref:');
    const block = at > -1 ? col.lines.slice(at, at + 4).join('\n') : '';
    check('collect.yml offers seed_ref, a string that is empty unless a person types one', /type: string/.test(block) && /default: ''/.test(block), block);
  }
  check('the seed step exists, with an id the precedent steps read', /^name: Start the precedent collector[^\n]*\n\s+id: seed\n/.test(seedStep), seedStep.slice(0, 200));
  eq(
    'it is given the seed, the run\'s own ref and id, and the review flag, through the environment only',
    seedStep.split('\n').filter((l) => /^ {10}[A-Z_]+:/.test(l)).map((l) => l.trim()),
    ['SEED_REF: ${{ inputs.seed_ref }}', 'REF: ${{ github.ref }}', 'RUN_ID: ${{ github.run_id }}', 'REVIEW: ${{ inputs.review_only }}'],
  );
  check(
    'and runs main\'s script, which decides review with publicationTarget, with the record outside the checkout',
    /node scripts\/precedent-seed\.mjs --seed "\$\{SEED_REF:-\}" --ref "\$REF" --run-id "\$RUN_ID" --review "\$\{REVIEW:-\}" --record "\$RUNNER_TEMP\/precedent-start\.json" >> "\$GITHUB_OUTPUT"/.test(seedStep),
    seedStep,
  );
  check('a seed that cannot be applied fails the run: no continue-on-error', !/continue-on-error/.test(seedStep));
  check('nothing is interpolated into its script', !seedStep.slice(seedStep.indexOf('run: |')).includes('${{'));
  check('it runs on every run that runs the precedent collector', /if: github\.event\.schedule == '0 8 1 \* \*' \|\| github\.event_name == 'workflow_dispatch'/.test(seedStep));
  const at = (name) => body.indexOf(`- name: ${name}`);
  const seedAt = at('Start the precedent collector');
  check(
    'it runs before any collector, and before anything else can change the checkout',
    seedAt > -1 && seedAt < at('Test the publication contract') && seedAt < at('Economic calendar') && seedAt < at('Precedent transactions (take-privates)') && seedAt < at('Precedent transactions (public mergers)'),
  );
  for (const name of ['Precedent transactions (take-privates)', 'Precedent transactions (public mergers)']) {
    const st = steps.find((x) => x.startsWith(`name: ${name}`)) ?? '';
    check(`${name} is told where the run started`, /\n {10}PRECEDENTS_STARTED_FROM: \$\{\{ steps\.seed\.outputs\.record \}\}\n/.test(st), st);
  }
  eq('seed_ref is read by the seed step and nowhere else in the workflow', [...col.text.matchAll(/inputs\.seed_ref/g)].length, 1);
  const pub = col.jobs.find((j) => j.name === 'publish').body.join('\n');
  check('the publisher is handed no seed: what it writes about one, it reads from the collected file', !/seed/i.test(pub));
}


console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
