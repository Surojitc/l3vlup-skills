/**
 * Whether a source has actually been collected lately, and what the run does
 * about it.
 *
 *   node scripts/__tests__/publication-freshness.test.mjs
 *
 * WHY IT IS A SEPARATE SUITE FROM THE GATE
 * ----------------------------------------
 * The gate answers "may this be published". It is blind to the case that
 * matters most here, which is a collector that publishes nothing at all: a
 * `continue-on-error` step that fails every morning stages no file, so the
 * gate has nothing to object to and the committed copy ages behind a green
 * tick. `collect.yml` reported success for two days that way while the
 * calendar, the deal tape and the news map went stale. Fixing the refused
 * push and leaving that in place would be half a guarantee.
 *
 * The distinction the whole design turns on is one miss against a pattern. A
 * daily source gets thirty-six hours, so a collector that fails this morning
 * and succeeds tomorrow never trips it and one that fails twice running does.
 * That is the first two cases below and everything else follows from them.
 */

import {
  CONTRACTS,
  HORIZON_HOURS,
  FRESHNESS_STATES,
  fileFreshness,
  freshnessReport,
  freshnessSummary,
  allPaths,
} from '../publication-contracts.mjs';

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

const NOW = new Date('2026-09-20T12:00:00Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const spec = (path) => {
  for (const c of Object.values(CONTRACTS)) {
    const f = c.files.find((x) => x.path === path);
    if (f) return f;
  }
  throw new Error(`no spec for ${path}`);
};
const CALENDAR = spec('data/calendar.auto.json');   // daily, required
const QUEUE = spec('data/career-review-queue.json'); // daily, optional
const MACRO = spec('data/macro.auto.json');          // weekly, required
const FUNDS = spec('data/funds.auto.json');          // monthly, optional
const SNAPSHOTS = spec('data/career-snapshots.json');// daily, from a commit date
const UNIVERSE = spec('data/funds.universe.json');   // manual

const state = (s, value, committed = null) => fileFreshness(s, value, committed, NOW).state;

// ── 1. every source declares a cadence, and only the right ones block ────
// One file, one owner: two workflows writing the same path is two workflows
// racing to publish it, and the loser's copy silently wins.
const owners = new Map();
// A family of files (samples/*.xlsx, board-checks/<date>.json) has no single
// path, so it is keyed by its pattern; two families are two owners only if
// they are the same family.
for (const { producer, path, pattern } of allPaths()) {
  const key = path ?? String(pattern);
  owners.set(key, [...(owners.get(key) ?? []), producer]);
}
eq('no file is owned by two producers', [...owners].filter(([, p]) => p.length > 1), []);

for (const [id, c] of Object.entries(CONTRACTS)) {
  for (const f of c.files.filter((x) => x.path)) {
    check(`${id}: ${f.path} declares a cadence`, ['daily', 'weekly', 'monthly', 'manual'].includes(f.freshness?.cadence), JSON.stringify(f.freshness));
  }
}
// A commit date says when the data last CHANGED, not when the collector last
// ran, so a quiet week is indistinguishable from a broken one. Anything read
// that way may degrade a run and must never fail it.
const commitDerived = Object.values(CONTRACTS)
  .flatMap((c) => c.files)
  .filter((f) => f.freshness?.from === 'commit');
check('no file inferred from a commit date is allowed to block', commitDerived.every((f) => !f.freshness.required), commitDerived.map((f) => f.path).join(', '));
check('every state the report can emit is declared', FRESHNESS_STATES.length === 5);

// ── 2. one miss against a pattern ────────────────────────────────────────
// The case the whole horizon exists for.
eq(
  'a collector that failed once this morning: yesterday\'s file is still fresh',
  state(CALENDAR, { generatedAt: hoursAgo(26) }),
  'fresh',
);
eq(
  'the same collector failing a second morning: now stale',
  state(CALENDAR, { generatedAt: hoursAgo(50) }),
  'stale',
);
eq('and a file collected an hour ago is obviously fresh', state(CALENDAR, { generatedAt: hoursAgo(1) }), 'fresh');
check('the daily horizon is the number that draws that line', HORIZON_HOURS.daily === 36);

// ── 3. a slow source is old without being late ───────────────────────────
eq('a 13F file from three weeks ago is not overdue', state(FUNDS, { generatedAt: hoursAgo(500) }), 'not-due');
eq('the same file from seven weeks ago is', state(FUNDS, { generatedAt: hoursAgo(1200) }), 'degraded');
eq('a chartbook from five days ago is not overdue', state(MACRO, { generatedAt: hoursAgo(120) }), 'not-due');
eq('a chartbook from three weeks ago is stale, and it is required', state(MACRO, { generatedAt: hoursAgo(500) }), 'stale');
eq('a hand-maintained file is never late for anything', state(UNIVERSE, { managers: [] }), 'manual');
eq('...even when it has not been touched in a year', state(UNIVERSE, { managers: [] }, hoursAgo(9000)), 'manual');

// ── 4. absence, and the difference between required and not ─────────────
eq('a required file that is simply not there is stale', state(CALENDAR, undefined), 'stale');
eq('an optional file that is not there is degraded', state(QUEUE, undefined), 'degraded');
eq('a required file that will not parse is stale', state(CALENDAR, null), 'stale');
eq('a required file carrying no stamp is stale', state(CALENDAR, { events: [] }), 'stale');

// ── 5. a commit date, for the files that carry no stamp of their own ────
eq('a snapshot committed this morning is fresh', state(SNAPSHOTS, { firm: [] }, hoursAgo(3)), 'fresh');
eq('one nobody has touched in a week is degraded, never stale', state(SNAPSHOTS, { firm: [] }, hoursAgo(200)), 'degraded');

// ── 6. a healthy producer beside a degraded source ───────────────────────
const feed = (over = {}) => ({
  'data/calendar.auto.json': { generatedAt: hoursAgo(1) },
  'data/deals.auto.json': { generatedAt: hoursAgo(1) },
  'data/newsflow.auto.json': { generatedAt: hoursAgo(1) },
  'data/research-index.auto.json': { generatedAt: hoursAgo(1) },
  'data/filing-watch.auto.json': { generatedAt: hoursAgo(1) },
  'data/research-discovery.auto.json': { generatedAt: hoursAgo(1) },
  'data/macro.auto.json': { generatedAt: hoursAgo(20) },
  'data/decks.auto.json': { generatedAt: hoursAgo(20) },
  'data/cusip-tickers.auto.json': { generatedAt: hoursAgo(300) },
  // Posted by the SEC twice a month, so weeks old is healthy.
  'data/official-closes.auto.json': { generatedAt: hoursAgo(300) },
  'data/precedent-transactions.auto.json': { generatedAt: hoursAgo(300) },
  'data/funds.auto.json': { generatedAt: hoursAgo(300) },
  'data/funds.universe.json': { managers: [] },
  'data/peers.auto.json': { generatedAt: hoursAgo(300) },
  'data/peers-crawl.auto.json': { generatedAt: hoursAgo(300) },
  'data/merger-index.auto.json': { generatedAt: hoursAgo(300) },
  // Added to the open-data contract by #129 without a line here, which made
  // this "healthy morning" report the register missing and failed every
  // collection run from 10 October 2026 until it was added.
  'data/funds/securities.json': { generatedAt: hoursAgo(300) },
  'data/career-snapshots.json': { firm: [] },
  'data/career-review-queue.json': { generatedAt: hoursAgo(1) },
  ...over,
});
const world = (files, committed = hoursAgo(1)) => ({
  read: (p) => files[p],
  committedAt: () => committed,
});

// Every file the open-data contract watches for freshness by a fixed path has
// a line in the healthy morning above. A contract gaining a file without one
// fails here, by name, instead of as six unrelated-looking cases below.
{
  const fixture = feed();
  const watched = CONTRACTS['open-data'].files.filter((f) => f.path && f.freshness && f.freshness.cadence !== 'manual').map((f) => f.path);
  const missing = watched.filter((p) => !(p in fixture));
  eq('the healthy fixture covers every path the open-data contract watches', missing, []);
}
const healthy = freshnessReport('open-data', world(feed()), NOW);
eq('a morning where everything collected blocks nothing', [healthy.blocking, healthy.degraded], [false, false]);
eq('and says so', healthy.problems, []);

const oneDegraded = freshnessReport('open-data', world(feed({ 'data/career-review-queue.json': { generatedAt: hoursAgo(90) } })), NOW);
eq('an optional source past its horizon degrades the run without blocking it', [oneDegraded.blocking, oneDegraded.degraded], [false, true]);
check(
  'and the healthy sources beside it are untouched',
  oneDegraded.sources.filter((s) => s.state === 'fresh').length >= 3,
);

const oneStale = freshnessReport('open-data', world(feed({ 'data/deals.auto.json': { generatedAt: hoursAgo(90) } })), NOW);
eq('one required source past its horizon blocks', [oneStale.blocking, oneStale.degraded], [true, false]);
check('and names it, with how long it has been', /the deal tape is stale: 90h/.test(oneStale.problems[0]), oneStale.problems[0]);
check(
  'while every other source still reads as collected',
  oneStale.sources.filter((s) => s.state === 'fresh').map((s) => s.path).includes('data/calendar.auto.json'),
);

// The incident this was written for: three daily sources, two days dead.
const theIncident = freshnessReport(
  'open-data',
  world(feed({
    'data/calendar.auto.json': { generatedAt: hoursAgo(55) },
    'data/deals.auto.json': { generatedAt: hoursAgo(55) },
    'data/newsflow.auto.json': { generatedAt: hoursAgo(55) },
  })),
  NOW,
);
eq('the 19-20 September incident would have failed the run', theIncident.blocking, true);
eq('...naming all three', theIncident.problems.length, 3);

// ── 7. what the operator reads ───────────────────────────────────────────
for (const [label, report, needle] of [
  ['healthy', healthy, 'Every source is within its horizon.'],
  ['degraded', oneDegraded, 'An optional source is degraded.'],
  ['blocking', oneStale, 'A required source is stale.'],
]) {
  const md = freshnessSummary('open-data', report);
  check(`the ${label} summary says so in its first line`, md.includes(needle), md.split('\n')[2]);
  check(`the ${label} summary is a table of every source`, (md.match(/^\| /gm) ?? []).length >= 12);
  check(`the ${label} summary names the last successful collection`, md.includes('Last successful collection'));
}
const blockingMd = freshnessSummary('open-data', oneStale);
check('a blocking summary says the healthy sources were still published', /still published/.test(blockingMd));
check('and marks the stale one', /🔴/.test(blockingMd) && /the deal tape \*\(required\)\*/.test(blockingMd));
check('a degraded summary does not claim anything is blocked', !/still published/.test(freshnessSummary('open-data', oneDegraded)));
// Colour alone is not a report: a scheduled-run email is read as text.
const mixed = freshnessReport(
  'open-data',
  world(feed({
    'data/deals.auto.json': { generatedAt: hoursAgo(90) },
    'data/career-review-queue.json': { generatedAt: hoursAgo(90) },
  })),
  NOW,
);
const mixedMd = freshnessSummary('open-data', mixed);
for (const st of ['fresh', 'degraded', 'stale', 'not-due', 'manual']) {
  check(`the summary spells out "${st}" where a source is in that state`, mixedMd.includes(`| ${st} |`), st);
}
eq('a stale source outranks a degraded one in the verdict', [mixed.blocking, mixed.degraded], [true, true]);

// ── 8. nothing a collector read can steer any of this ────────────────────
// Every string in the report comes from the contract table except one: the
// stamp, which is read out of a file a collector wrote. It reaches the job
// summary, so it is worth being sure of.
const hostile = [
  '2026-09-20T12:00:00Z\n\n## INJECTED HEADING',
  '2026-09-20T12:00:00Z | injected | table | row',
  '$(rm -rf /)',
  '`whoami`',
  '../../etc/passwd',
  '<img src=x onerror=alert(1)>',
];
for (const raw of hostile) {
  const v = fileFreshness(CALENDAR, { generatedAt: raw }, null, NOW);
  // Either it is not a date, in which case there is no stamp to print, or it
  // parses and toISOString gives back a canonical string with nothing else in
  // it. There is no third outcome.
  check(
    `a stamp reading ${JSON.stringify(raw.slice(0, 26))} cannot reach the summary as text`,
    v.lastSuccess === undefined || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v.lastSuccess),
    v.lastSuccess,
  );
}
const hostileReport = freshnessReport('open-data', world(feed({ 'data/calendar.auto.json': { generatedAt: hostile[0] } })), NOW);
const hostileMd = freshnessSummary('open-data', hostileReport);
check('and cannot add a heading to the operator table', !/INJECTED/.test(hostileMd));
check('...nor a row to it', (hostileMd.match(/^\| /gm) ?? []).length === (freshnessSummary('open-data', healthy).match(/^\| /gm) ?? []).length);
// The verdict is two booleans. A file cannot vote on whether the run passes.
for (const r of [healthy, oneStale, hostileReport]) {
  check('the verdict is a boolean, whatever the file said', typeof r.blocking === 'boolean' && typeof r.degraded === 'boolean');
}
// Nor can it name a path: the sweep only ever asks about paths in the table.
eq(
  'only the contract decides which files are looked at',
  freshnessReport('open-data', { read: () => ({ generatedAt: hoursAgo(1), path: '/etc/shadow' }), committedAt: () => null }, NOW)
    .sources.map((s) => s.path)
    .filter((p) => !Object.values(CONTRACTS).flatMap((c) => c.files).some((f) => f.path === p)),
  [],
);

// ── 9. a collector that was due this run and did not deliver ─────────────
// The peer lists timed out at ninety minutes on 24 September. The step was
// continue-on-error, the file on disk was sixteen days old, and a monthly
// source that age reads as not-due, so the table said all was well and would
// have gone on saying so until the forty-five-day horizon in late October.
const PEERS = spec('data/peers.auto.json');
const RUN = hoursAgo(2); // when this morning's collection began

eq('the peer lists are a monthly source', PEERS.freshness.cadence, 'monthly');
eq('and optional, so they can degrade a run but never block it', Boolean(PEERS.freshness.required), false);
eq('a peer file sixteen days old, collector not due, is not-due', state(PEERS, { generatedAt: hoursAgo(385) }), 'not-due');
eq('the same file past the forty-five-day horizon is degraded', state(PEERS, { generatedAt: hoursAgo(1101) }), 'degraded');

const due = (value, since = RUN) => fileFreshness(PEERS, value, null, NOW, since);
eq('the collector ran this morning and did not write: degraded now, not in six weeks', due({ generatedAt: hoursAgo(385) }).state, 'degraded');
check('and says why, with the age of what is on disk', /due this run and not written by it; the copy on disk is 385h old/.test(due({ generatedAt: hoursAgo(385) }).note ?? ''), due({ generatedAt: hoursAgo(385) }).note);
eq('the collector ran and wrote: fresh', due({ generatedAt: hoursAgo(1) }).state, 'fresh');
eq('the file is simply not there: degraded, as before', due(undefined).state, 'degraded');
eq('past the horizon as well: the horizon verdict, which already says more', due({ generatedAt: hoursAgo(1200) }).note?.includes('past its'), true);
// One miss is a warning. Blocking is still decided by the horizon alone, so a
// required source missed once this morning does not fail the run.
eq(
  'a required daily source due and not written is degraded, not stale',
  fileFreshness(CALENDAR, { generatedAt: hoursAgo(20) }, null, NOW, RUN).state,
  'degraded',
);

const peersMissed = freshnessReport('open-data', { ...world(feed({ 'data/peers.auto.json': { generatedAt: hoursAgo(385) } })), expected: ['data/peers.auto.json'], since: RUN }, NOW);
eq('in the report, a missed monthly collector degrades the run without blocking it', [peersMissed.blocking, peersMissed.degraded], [false, true]);
eq('and it is the peer lists that are degraded', peersMissed.sources.filter((x) => x.state === 'degraded').map((x) => x.path), ['data/peers.auto.json']);
check('the summary marks it for the operator', /🟡 \| the industry peer lists \| monthly \| degraded/.test(freshnessSummary('open-data', peersMissed)));
const peersSkipped = freshnessReport('open-data', world(feed({ 'data/peers.auto.json': { generatedAt: hoursAgo(385) } })), NOW);
eq('on a day the collector was not due, the same file is not-due and the run is clean', [peersSkipped.degraded, peersSkipped.sources.find((x) => x.path === 'data/peers.auto.json').state], [false, 'not-due']);
const noSince = freshnessReport('open-data', { ...world(feed({ 'data/peers.auto.json': { generatedAt: hoursAgo(385) } })), expected: ['data/peers.auto.json'] }, NOW);
eq('an expectation with no start time expects nothing', noSince.degraded, false);

// A bare-date stamp (January 2027): the deadline ledger's `updatedAt`.
{
  const LEDGER = { path: 'data/deadlines.learned.json', label: 'the deadline ledger', freshness: { cadence: 'daily', required: true, from: 'updatedAt' } };
  const at = new Date('2027-01-02T13:30:00Z');
  const read = (committed) => fileFreshness(LEDGER, { updatedAt: '2027-01-01' }, committed, at);
  eq('a bare date committed that day is aged from the commit: 22h, fresh', [read('2027-01-01T15:29:21+00:00').state, read('2027-01-01T15:29:21+00:00').ageHours], ['fresh', 22]);
  eq('with no commit time it is aged from midnight, as before: 38h, stale', [read(null).state, read(null).ageHours], ['stale', 38]);
  eq('a commit on another day proves nothing about the write: midnight, stale', read('2027-01-02T09:00:00Z').state, 'stale');
  eq('a commit from the day before cannot make it younger than midnight either', read('2026-12-31T23:00:00Z').ageHours, 38);
  eq('a full timestamp is read as itself, whatever the commit says', fileFreshness({ ...LEDGER }, { updatedAt: '2026-12-31T10:00:00Z' }, '2027-01-02T09:00:00Z', at).ageHours, 52);
  eq('and a two-day-old bare date is stale however it landed', fileFreshness(LEDGER, { updatedAt: '2026-12-31' }, '2026-12-31T20:00:00Z', at).state, 'stale');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
