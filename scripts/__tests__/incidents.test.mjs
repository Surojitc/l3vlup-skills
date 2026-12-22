/**
 * The data-health incident: when the one issue is opened, quietly updated,
 * commented on and closed, and what the Actions API's runs turn into.
 *
 *   node scripts/__tests__/incidents.test.mjs
 *
 * Pure first (lib/incidents.mjs), then scripts/data-incident.mjs end to end
 * against a fake GitHub on 127.0.0.1, so the calls the workflow will make are
 * read off the wire. The cases are December 2026's: a known IEX block beside
 * a new open-data outage, a day nothing changed, a collector that recovered,
 * an Actions API that did not answer.
 */
import http from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  ACKS_PATH,
  FAILING_HOURS,
  HELD_BACK_STEP,
  LABEL,
  MARKER,
  WATCHED,
  ackMatches,
  applyAcknowledgements,
  decideIncident,
  heldBackDatasets,
  heldBackFromJobs,
  readState,
  workflowProblems,
} from '../../lib/incidents.mjs';
import { allowed, main } from '../data-incident.mjs';

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — ${JSON.stringify(detail)}`}`);
  ok ? (pass += 1) : (fail += 1);
};
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });

const day1 = new Date('2026-12-22T17:45:00Z');
const day2 = new Date('2026-12-23T17:45:00Z');
const day3 = new Date('2026-12-24T17:45:00Z');

const IEX = { key: 'stale:market-reference:data/market-reference.auto.json', message: 'market-reference: the IEX reference prices is stale (917h, past its 130h horizon)', since: '2026-11-13T18:47:23Z' };
const CAL = { key: 'stale:open-data:data/calendar.auto.json', message: 'open-data: the economic calendar is stale (84h, past its 36h horizon)', since: '2026-12-18T11:42:17Z' };
const DEALS = { key: 'stale:open-data:data/deals.auto.json', message: 'open-data: the deal tape is stale (84h, past its 36h horizon)', since: '2026-12-18T11:42:19Z' };
const ACKS = [{ key: IEX.key, reason: 'IEX HIST answers 403; the site falls back to consolidated closes (L3vlup PR #1278)', until: '2027-01-31', owner: 'Suro' }];

// ── the state in the body ────────────────────────────────────────────────
{
  const d = decideIncident({ problems: [{ key: 'k1', message: 'a message with --> and <b> in it', since: '2026-12-01T00:00:00Z' }], now: day1 });
  const state = readState(d.body);
  eq('the body carries its state, and a message cannot end the comment early', state?.active.map((a) => [a.key, a.message]), [['k1', 'a message with --> and <b> in it']]);
  check('...the state is one HTML comment on the first line, invisible on the page', d.body.startsWith(`<!-- ${MARKER} `) && d.body.split('\n')[0].endsWith(' -->') && d.body.split('\n')[0].indexOf('-->') === d.body.split('\n')[0].length - 3, d.body.slice(0, 200));
  eq('a hand-written issue carries no state', readState('Something is broken, please look'), null);
  eq('a mangled state reads as none rather than throwing', readState(`<!-- ${MARKER} {not json} -->`), null);
}

// ── acknowledgements ─────────────────────────────────────────────────────
{
  check('an exact key acknowledges only itself', ackMatches('a:b', 'a:b') && !ackMatches('a:b', 'a:bc'));
  check('a key ending in * acknowledges a prefix', ackMatches('stale:market-reference:*', IEX.key) && !ackMatches('stale:market-reference:*', CAL.key));
  const r = applyAcknowledgements([IEX, CAL], ACKS, '2026-12-22');
  eq('an acknowledged problem is known; the rest are active', [r.known.map((p) => p.key), r.active.map((p) => p.key)], [[IEX.key], [CAL.key]]);
  const last = applyAcknowledgements([IEX], ACKS, '2027-01-31');
  eq('an acknowledgement holds through the whole of its until day', last.known.length, 1);
  const after = applyAcknowledgements([IEX], ACKS, '2027-02-01');
  check('once it expires the problem is active again and says it was acknowledged', after.active.length === 1 && after.active[0].expiredAck?.owner === 'Suro', after);
  const bad = applyAcknowledgements([IEX], [{ key: IEX.key, reason: 'x', until: 'soon' }], '2026-12-22');
  check('an acknowledgement without an owner or a real date acknowledges nothing', bad.active.length === 1 && bad.invalid.length === 1, bad);
  const unused = applyAcknowledgements([CAL], ACKS, '2026-12-22');
  eq('an acknowledgement that matches nothing is listed for tidying', unused.unused.map((a) => a.key), [IEX.key]);
}

// ── the decision ─────────────────────────────────────────────────────────
// Day 1: the known IEX block and a new open-data outage, no issue open yet.
const d1 = decideIncident({ problems: [IEX, CAL, DEALS], acks: ACKS, now: day1, runUrl: 'https://github.com/o/r/actions/runs/1' });
eq('day 1: a new outage beside a known block opens an issue', d1.action, 'open');
eq('...listing the outage as active and the block as known', [d1.active.map((p) => p.key), d1.known.map((p) => p.key)], [[CAL.key, DEALS.key], [IEX.key]]);
eq('...and the job stays red', d1.exitCode, 1);
check('...the known block is drawn in amber with its owner, expiry and reason', /## 🟡 Known and acknowledged \(1\)[\s\S]*Acknowledged by Suro until 2027-01-31: IEX HIST/.test(d1.body), d1.body);

// Day 2: the same two keys, ages a day older. Not a word to anyone.
const issue1 = { number: 7, body: d1.body };
const CAL2 = { ...CAL, message: CAL.message.replace('84h', '108h') };
const DEALS2 = { ...DEALS, message: DEALS.message.replace('84h', '108h') };
const d2 = decideIncident({ problems: [IEX, CAL2, DEALS2], acks: ACKS, issue: issue1, now: day2 });
eq('day 2, nothing changed but the ages: the body is updated and nothing is posted', [d2.action, d2.comment], ['update', null]);
check('...the body shows the new ages and the new check time', d2.body.includes('108h') && d2.body.includes(day2.toISOString()));
eq('...and remembers when each problem was first alerted', readState(d2.body).active.map((a) => a.firstSeen), [day1.toISOString(), day1.toISOString()]);
eq('...still red', d2.exitCode, 1);

// Day 2 instead: the deal tape recovers and the news map goes stale.
const NEWS = { key: 'stale:open-data:data/newsflow.auto.json', message: 'open-data: the news map is stale (40h, past its 36h horizon)' };
const d2b = decideIncident({ problems: [IEX, CAL2, NEWS], acks: ACKS, issue: issue1, now: day2 });
eq('a new problem and a resolved one: one comment', d2b.action, 'comment');
check('...naming what is new and what recovered', /New:[\s\S]*newsflow[\s\S]*Resolved, verified by this check:[\s\S]*deals\.auto\.json/.test(d2b.comment ?? ''), d2b.comment);
eq('...and the resolved key leaves the state', readState(d2b.body).active.map((a) => a.key), [CAL.key, NEWS.key]);

// Day 3: everything unacknowledged is fresh on main again.
const d3 = decideIncident({ problems: [IEX], acks: ACKS, issue: { number: 7, body: d2.body }, now: day3 });
eq('day 3, nothing active: the issue closes', d3.action, 'close');
check('...with a comment naming what recovered and what stays known', /Resolved[\s\S]*calendar\.auto\.json[\s\S]*deals\.auto\.json[\s\S]*1 acknowledged problem\(s\) remain known/.test(d3.comment ?? ''), d3.comment);
eq('...and the job is green again, the IEX block notwithstanding', d3.exitCode, 0);

eq('a known problem alone never opens an issue, and never fails the job', [decideIncident({ problems: [IEX], acks: ACKS, now: day1 }).action, decideIncident({ problems: [IEX], acks: ACKS, now: day1 }).exitCode], ['none', 0]);
eq('nothing wrong and nothing open: nothing to do', decideIncident({ problems: [], now: day1 }).action, 'none');
{
  const expired = decideIncident({ problems: [IEX], acks: ACKS, now: new Date('2027-02-01T17:45:00Z') });
  check('an expired acknowledgement opens an incident, saying it was acknowledged and is still not fixed', expired.action === 'open' && /That has expired and this is still not fixed/.test(expired.body), expired.body);
}
{
  const both = decideIncident({ problems: [{ key: 'board-checks:stale', message: 'one' }, { key: 'board-checks:stale', message: 'two' }], now: day1 });
  eq('two findings under one key are one problem, both said', both.active.map((p) => p.message), ['one; two']);
}

// ── verified recovery: what could not be looked at is not fixed ─────────
{
  const wf = { key: 'workflow:collect.yml', message: 'collect.yml has failed its last 8 run(s) on main', since: '2026-12-16T16:24:08Z' };
  const open = decideIncident({ problems: [CAL, wf], now: day1 });
  const quiet = decideIncident({ problems: [CAL], issue: { number: 7, body: open.body }, now: day2, unverified: ['workflow:collect.yml'], unverifiedReason: 'the Actions API did not answer' });
  eq('the Actions API silent: the workflow problem is carried, not resolved, and nothing is posted', [quiet.action, quiet.active.map((p) => p.key)], ['update', [CAL.key, wf.key]]);
  check('...and the body says it was not re-checked', /Not re-checked this time \(the Actions API did not answer\)/.test(quiet.body), quiet.body);
  const none = decideIncident({ problems: [], issue: { number: 7, body: open.body }, now: day2, unverified: [''], unverifiedReason: 'the freshness check did not finish' });
  eq('a check that did not finish closes nothing: every open problem is carried', [none.action, none.active.length], ['update', 2]);
}

// ── the scheduled workflows ──────────────────────────────────────────────
{
  const h = (n) => new Date(day1.getTime() - n * 3_600_000).toISOString();
  const run = (id, hoursAgo, conclusion, o = {}) => ({ id, status: 'completed', conclusion, event: 'schedule', head_branch: 'main', created_at: h(hoursAgo), html_url: `https://github.com/o/r/actions/runs/${id}`, ...o });
  const collect = WATCHED.find((w) => w.file === 'collect.yml');
  const market = WATCHED.find((w) => w.file === 'market-reference.yml');

  eq('a collector that succeeded on its last run: nothing', workflowProblems(collect, [run(2, 4, 'success'), run(1, 28, 'failure')], { now: day1 }), []);
  eq(`one failed morning after a success inside ${FAILING_HOURS}h: not an incident (market-reference fails its first run of most days)`, workflowProblems(market, [run(2, 2, 'failure'), run(1, 20, 'success')], { now: day1 }), []);
  const failing = workflowProblems(collect, [run(5, 4, 'failure'), run(4, 8, 'failure'), run(3, 28, 'failure'), run(2, 52, 'failure'), run(1, 76, 'success')], { now: day1 });
  eq(`no success for more than ${FAILING_HOURS}h: an incident keyed to the workflow`, failing.map((p) => p.key), ['workflow:collect.yml']);
  check('...saying how many runs failed, since when, and which run to read', /failed its last 4 run\(s\)/.test(failing[0].message) && failing[0].since === h(52) && failing[0].message.includes('/runs/5'), failing);
  eq('cancelled runs, other branches and push events do not count', workflowProblems(collect, [run(9, 1, 'cancelled'), run(8, 2, 'failure', { head_branch: 'claude/x' }), run(7, 3, 'failure', { event: 'push' }), run(6, 5, 'success')], { now: day1 }), []);
  eq('a schedule GitHub stopped starting is its own problem', workflowProblems(collect, [run(1, 50, 'success')], { now: day1 }).map((p) => p.key), ['workflow-silent:collect.yml']);
  eq('no counted run at all is silent too', workflowProblems(collect, [], { now: day1 }).map((p) => p.key), ['workflow-silent:collect.yml']);
  const held = workflowProblems(collect, [run(3, 4, 'failure'), run(2, 28, 'success')], { now: day1, heldBack: { failed: true, datasets: 'the economic calendar (data/calendar.auto.json)' } });
  eq('a dataset held back from an otherwise published run is a partial publication failure', held.map((p) => p.key), ['held-back:collect.yml']);
  check('...naming the dataset when the annotation could be read', /held back the economic calendar/.test(held[0].message), held);
  eq('held back is asked only of the two producers that hold back', workflowProblems(market, [run(1, 4, 'success')], { now: day1, heldBack: { failed: true } }), []);

  const jobs = [{ id: 11, name: 'Collect and validate', steps: [] }, { id: 12, name: 'Source health', steps: [{ name: HELD_BACK_STEP, conclusion: 'failure' }] }];
  eq('the held-back step is found in the health job', heldBackFromJobs(jobs), { failed: true, jobId: 12 });
  eq('a run whose step passed held nothing back', heldBackFromJobs([{ id: 3, steps: [{ name: HELD_BACK_STEP, conclusion: 'success' }] }]), { failed: false, jobId: 3 });
  eq('a run that never reached it says nothing either way', heldBackFromJobs([{ id: 3, steps: [] }]), null);
  eq('the datasets are read from the annotation, word for word as collect.yml writes it', heldBackDatasets([{ message: "held back, not published: the deal tape (data/deals.auto.json); the collect job's annotations name what failed" }]), 'the deal tape (data/deals.auto.json)');
  eq('every watched workflow exists, and data-health.yml does not watch itself', WATCHED.map((w) => { try { readFileSync(`.github/workflows/${w.file}`); return true; } catch { return w.file; } }).concat(WATCHED.some((w) => w.file === 'data-health.yml')), [...WATCHED.map(() => true), false]);
  for (const f of ['collect.yml', 'build-samples.yml']) {
    check(`${f} still names its held-back step word for word`, readFileSync(`.github/workflows/${f}`, 'utf8').includes(`- name: ${HELD_BACK_STEP}`));
  }
}

// ── the seeded acknowledgements ──────────────────────────────────────────
{
  const acks = JSON.parse(readFileSync(ACKS_PATH, 'utf8'));
  const iex = acks.find((a) => a.key === IEX.key);
  check('the IEX block is acknowledged, to 31 January 2027, naming the fallback', iex?.until === '2027-01-31' && /#1278/.test(iex.reason) && Boolean(iex.owner), iex);
  check('every acknowledgement is whole', applyAcknowledgements([], acks, '2026-12-22').invalid.length === 0);
}

// ── the API calls the script may make ────────────────────────────────────
{
  check('it may read runs, jobs and annotations, and keep its issue', [
    ['GET', 'actions/workflows/collect.yml/runs?branch=main&per_page=30'],
    ['GET', 'actions/runs/123/jobs'],
    ['GET', 'check-runs/9/annotations'],
    ['GET', `issues?labels=${LABEL}&state=open&per_page=50`],
    ['POST', 'issues'],
    ['PATCH', 'issues/7'],
    ['POST', 'issues/7/comments'],
    ['POST', 'labels'],
  ].every(([m, p]) => allowed(m, p)));
  for (const [m, p] of [
    ['PUT', 'contents/data/x.json'],
    ['POST', 'pulls'],
    ['PUT', 'pulls/1/merge'],
    ['POST', 'actions/workflows/build-samples.yml/dispatches'],
    ['DELETE', 'issues/7'],
    ['POST', 'issues/7/labels'],
    ['GET', 'issues?labels=other&state=open&per_page=50'],
    ['PATCH', 'issues/7/../../pulls/1'],
  ]) check(`it refuses ${m} ${p}`, !allowed(m, p));
}

// ── end to end, against a fake GitHub ────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'incidents-'));
const iso = (d, h) => new Date(d.getTime() - h * 3_600_000).toISOString();
function fakeGitHub() {
  const state = { issues: [], comments: [], labels: [], calls: [], runs: {} };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : null;
    const path = req.url.replace(/^\/repos\/o\/r\//, '');
    state.calls.push(`${req.method} ${path}`);
    const send = (code, json) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    let m;
    if (req.method === 'GET' && (m = /^actions\/workflows\/([a-z0-9-]+\.yml)\/runs/.exec(path))) return send(200, { workflow_runs: state.runs[m[1]] ?? [] });
    if (req.method === 'GET' && /^actions\/runs\/\d+\/jobs$/.test(path)) return send(200, { jobs: [{ id: 1, steps: [{ name: HELD_BACK_STEP, conclusion: 'success' }] }] });
    if (req.method === 'GET' && path.startsWith('issues?')) return send(200, state.issues.filter((i) => i.state === 'open'));
    if (req.method === 'GET' && path === `labels/${LABEL}`) return state.labels.includes(LABEL) ? send(200, { name: LABEL }) : send(404, { message: 'Not Found' });
    if (req.method === 'POST' && path === 'labels') { state.labels.push(body.name); return send(201, body); }
    if (req.method === 'POST' && path === 'issues') { const i = { number: state.issues.length + 1, state: 'open', html_url: `https://github.com/o/r/issues/${state.issues.length + 1}`, ...body }; state.issues.push(i); return send(201, i); }
    if (req.method === 'PATCH' && (m = /^issues\/(\d+)$/.exec(path))) { const i = state.issues.find((x) => x.number === Number(m[1])); Object.assign(i, body); return send(200, i); }
    if (req.method === 'POST' && (m = /^issues\/(\d+)\/comments$/.exec(path))) { state.comments.push({ issue: Number(m[1]), body: body.body }); return send(201, {}); }
    return send(404, { message: `no fake for ${req.method} ${path}` });
  });
  return { state, server };
}
{
  const { state, server } = fakeGitHub();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const healthy = (d) => Object.fromEntries(WATCHED.map((w) => [w.file, [{ id: 100, status: 'completed', conclusion: 'success', event: 'schedule', head_branch: 'main', created_at: iso(d, 2) }]]));
  const run = async (d, problems, { complete = true } = {}) => {
    const file = join(dir, `problems-${d.getTime()}-${Math.random()}.json`);
    if (complete !== null) writeFileSync(file, JSON.stringify({ complete, checkedAt: d.toISOString(), problems, warnings: 3 }));
    const before = state.calls.length;
    const code = await main(['--problems', file], { GITHUB_TOKEN: 'fake', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '42', INCIDENT_API_BASE: base, INCIDENT_NOW: d.toISOString() });
    return { code, writes: state.calls.slice(before).filter((c) => !c.startsWith('GET')) };
  };
  const log = console.log;
  console.log = () => {};
  let r1, r2, r3, r4, r5, body1, body3;
  try {
    state.runs = healthy(day1);
    r1 = await run(day1, [IEX, CAL]);
    body1 = state.issues[0]?.body ?? '';
    state.runs = healthy(day2);
    r2 = await run(day2, [IEX, { ...CAL, message: CAL.message.replace('84h', '108h') }]);
    r3 = await run(day2, [IEX, CAL], { complete: null });
    body3 = state.issues[0]?.body ?? '';
    state.runs = healthy(day3);
    r4 = await run(day3, [IEX]);
    r5 = await run(day3, [IEX]);
  } finally {
    console.log = log;
    server.close();
  }
  eq('first check: the label is made, one issue is opened, the run is red', [r1.code, r1.writes], [1, ['POST labels', 'POST issues']]);
  check('...under the label, with the outage active and the IEX block known', state.issues[0]?.labels?.[0] === LABEL && /## 🔴 Active \(1\)[\s\S]*calendar[\s\S]*## 🟡 Known and acknowledged \(1\)[\s\S]*IEX/.test(body1), body1);
  check('...linking the run that found it', body1.includes('/o/r/actions/runs/42'));
  eq('second check, same problem a day older: one silent edit, no comment, still red', [r2.code, r2.writes], [1, ['PATCH issues/1']]);
  eq('a check that died: no file, nothing closed, the open problem carried, and that it died is news', [r3.code, r3.writes, readState(body3).active.map((a) => a.key).sort()], [1, ['PATCH issues/1', 'POST issues/1/comments'], ['check:incomplete', CAL.key]]);
  eq('recovery verified on main: edit, one comment, close, green', [r4.code, r4.writes], [0, ['PATCH issues/1', 'POST issues/1/comments', 'PATCH issues/1']]);
  eq('...closed as completed', [state.issues[0].state, state.issues[0].state_reason], ['closed', 'completed']);
  eq('the day after, with only the known block: nothing written at all', [r5.code, r5.writes], [0, []]);
  eq('two comments in the whole story: the change when the dead check was carried, and the recovery', state.comments.length, 2);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
