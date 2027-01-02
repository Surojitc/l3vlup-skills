/**
 * What each producer may publish, and what each file has to look like.
 *
 *   node scripts/__tests__/publication-contracts.test.mjs
 *
 * The tracker half of this is already pinned by validate-publication.test.mjs
 * and is not repeated. What is pinned here is everything the tracker's gate
 * did not cover: the two producers that were still pushing to `main`, the
 * per-file thresholds that are theirs rather than the tracker's, and the
 * properties that make an unattended merge safe for all three at once.
 *
 * The case that matters most is the last section. `collect.yml` reported
 * success every morning for two days while its push was being refused, so
 * every check here is written as "this must FAIL", and the CLI is run as a
 * process to prove the failure reaches an exit code rather than a log line.
 */

import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CONTRACTS,
  allPaths,
  unexpectedPaths,
  fileProblems,
  contractProblems,
  groupMovement,
  publicationReport,
  archiveMemberProblems,
  publicationTarget,
  reviewBranch,
  isReviewBranch,
  foreignCommits,
  displayRef,
  SCHEDULED_REF,
  REVIEW_MARKER,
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
const refuses = (name, verdict, needle) =>
  check(name, verdict.problems.some((p) => p.includes(needle)), JSON.stringify(verdict.problems));

const now = new Date('2026-09-20T12:00:00Z');
const fresh = '2026-09-20T11:00:00Z';

// ── 1. the table itself ──────────────────────────────────────────────────
eq('there are six producers and no more', Object.keys(CONTRACTS).sort(), ['ats-registry', 'fx-rates', 'market-reference', 'open-data', 'this-week-draft', 'tracker']);
// The reference prices publish the reference file and the weekly shards and
// nothing else: not the daily database under any name, and not another
// producer's file.
eq('the reference prices may publish their file and the weekly shards', unexpectedPaths('market-reference', ['data/market-reference.auto.json', 'data/market-history/A.auto.json', 'data/market-history/Z.auto.json']), []);
for (const path of ['data/market-reference.state.json', 'data/market-daily.json', 'data/market-history/AAPL.json', 'data/market-history/a.auto.json', 'data/market-history/AB.auto.json', 'data/iex/2026-10-16.json', 'data/calendar.auto.json', '.github/workflows/market-reference.yml']) {
  eq(`the reference prices refuse ${path}`, unexpectedPaths('market-reference', [path]), [path]);
}
for (const [id, c] of Object.entries(CONTRACTS)) {
  check(`${id} publishes to one predictable branch`, /^automation\/[a-z-]+$/.test(c.branch), c.branch);
  check(`${id} has a title with no newline`, typeof c.title === 'string' && !/[\r\n]/.test(c.title));
  check(`${id} names every file it may write`, c.files.length > 0 && c.files.every((f) => f.path || f.pattern));
  check(`${id} says what each file is`, c.files.every((f) => typeof f.label === 'string' && f.label.length > 5));
}

// No two producers may own the same file. Two workflows writing one file is
// two workflows racing to publish it, and the loser's copy silently wins.
const owners = new Map();
for (const { producer, path } of allPaths()) {
  if (!path) continue;
  owners.set(path, [...(owners.get(path) ?? []), producer]);
}
eq('no file is written by two producers', [...owners].filter(([, p]) => p.length > 1), []);

// Each producer's branch is its own, so two of them cannot force-push over
// one another between a push and a merge.
eq(
  'no two producers share a branch',
  Object.values(CONTRACTS).map((c) => c.branch).filter((b, i, a) => a.indexOf(b) !== i),
  [],
);

// ── 2. the allowlists, per producer ──────────────────────────────────────
eq(
  'the open-data collection may publish what its collectors write',
  // Every file the monthly run staged on 24 September (run #42), not only the
  // daily ones: the monthly collectors are where a missing entry hides, because
  // a daily run never writes their files.
  unexpectedPaths('open-data', [
    'data/calendar.auto.json', 'data/deals.auto.json', 'data/newsflow.auto.json', 'data/macro.auto.json',
    'data/decks.auto.json', 'data/funds.auto.json', 'data/peers.auto.json', 'data/career-snapshots.json',
    'data/career-review-queue.json', 'data/cusip-tickers.auto.json', 'data/precedent-transactions.auto.json',
    'data/merger-index.auto.json',
  ]),
  [],
);
eq(
  'discovery may publish the registry and its report',
  unexpectedPaths('ats-registry', ['lib/sources/ats-registry.json', 'data/ats-discovery.json']),
  [],
);
for (const [producer, path, why] of [
  ['open-data', 'scripts/sync-calendar.mjs', 'one of its own collectors'],
  ['open-data', '.github/workflows/collect.yml', 'the workflow'],
  ['open-data', 'package.json', 'the manifest'],
  ['open-data', 'lib/sources/ats-registry.json', "the other producer's file"],
  ['open-data', 'data/opportunities.auto.json', "the tracker's feed"],
  ['open-data', 'data/calendar.auto.json.bak', 'a near miss on a real name'],
  ['open-data', '../secrets.json', 'a path that climbs out of the tree'],
  ['ats-registry', 'scripts/discover-ats.mjs', 'the discovery script'],
  ['ats-registry', 'lib/sources/careers-seed.json', 'the hand-maintained seed'],
  ['ats-registry', 'data/calendar.auto.json', "the other producer's file"],
  ['tracker', 'data/calendar.auto.json', "a file the tracker does not write"],
]) {
  eq(`${producer} refuses ${path} (${why})`, unexpectedPaths(producer, [path]), [path]);
}
eq('an unknown producer may publish nothing at all', unexpectedPaths('invented', ['data/calendar.auto.json']), ['data/calendar.auto.json']);

// ── 3. per-file checks that are this source's, not the tracker's ─────────
const calendarSpec = CONTRACTS['open-data'].files.find((f) => f.path === 'data/calendar.auto.json');
const event = (over = {}) => ({ date: '2026-09-21', time: '09:00', tz: 'UTC', country: 'US', title: 'CPI', importance: 'high', source: 'BLS', url: 'https://example.invalid', ...over });
const calendar = (n, over = {}) => ({ generatedAt: fresh, events: Array.from({ length: n }, () => event()), ...over });

eq('a healthy calendar has nothing to say', fileProblems(calendarSpec, calendar(34), calendar(30), now).problems, []);
refuses('a calendar that came back empty is refused', fileProblems(calendarSpec, calendar(2), calendar(30), now), 'below its floor');
refuses('a calendar row with no source is refused', fileProblems(calendarSpec, { generatedAt: fresh, events: [event({ source: '' })] }, null, now), 'missing source');
refuses('a calendar left from a step that failed quietly is refused', fileProblems(calendarSpec, calendar(34, { generatedAt: '2026-09-18T10:09:20Z' }), calendar(30), now), 'old');
refuses('a calendar stamped in the future is refused', fileProblems(calendarSpec, calendar(34, { generatedAt: '2026-09-25T00:00:00Z' }), calendar(30), now), 'future');
refuses('a calendar with no events array is refused', fileProblems(calendarSpec, { generatedAt: fresh }, null, now), 'no events array');
refuses('a calendar that did not parse is refused', fileProblems(calendarSpec, null, null, now), 'not readable JSON');
// The band is wide because the window really does thin and fill; that is the
// point of stating it per source rather than borrowing the tracker's.
eq('a calendar thinning over a quiet week is published', fileProblems(calendarSpec, calendar(15), calendar(34), now).problems, []);
refuses('a calendar that collapsed is not', fileProblems(calendarSpec, calendar(9), calendar(34), now), 'past its 35% floor');
refuses('a calendar that quadrupled is not', fileProblems(calendarSpec, calendar(120), calendar(34), now), 'ceiling');

// The band is a measure of one normal day against the last. A last copy past
// the file's own horizon is not one: 21 December 2026, the readers fixed, the
// calendar read 50 real releases against an 8-entry copy 77 hours old, and the
// ceiling kept the broken copy on main. Against a stale copy the band is set
// aside and said so; every other check still runs.
{
  const stale = '2026-09-17T08:00:00Z'; // 76h before `now`, past the 36h horizon
  eq('a calendar restored against a stale broken copy is published', fileProblems(calendarSpec, calendar(50), calendar(8, { generatedAt: stale }), now).problems, []);
  eq('...and the run is told the band was set aside', fileProblems(calendarSpec, calendar(50), calendar(8, { generatedAt: stale }), now).stats.staleRatioBaseline, { ageHours: 76, limitHours: 36, before: 8 });
  refuses('the same jump against a fresh copy is still refused', fileProblems(calendarSpec, calendar(50), calendar(8), now), 'ceiling');
  refuses('a stale baseline never excuses a calendar under its floor', fileProblems(calendarSpec, calendar(3), calendar(30, { generatedAt: stale }), now), 'below its floor');
  refuses('...nor a row missing its source', fileProblems(calendarSpec, { generatedAt: fresh, events: Array.from({ length: 20 }, () => event({ source: '' })) }, calendar(8, { generatedAt: stale }), now), 'missing source');
  eq('a copy with no readable stamp is still a baseline', fileProblems(calendarSpec, calendar(50), { events: calendar(8).events }, now).problems.some((p) => p.includes('ceiling')), true);
  eq('the macro chartbook (a curated list) keeps its band whatever the copy\'s age', Boolean(macroSpecOf().ratiosNeedFreshBaseline), false);
  eq('an index that only grows keeps neverShrinks whatever the copy\'s age', Boolean(CONTRACTS['open-data'].files.find((f) => f.path === 'data/decks.auto.json').ratiosNeedFreshBaseline), false);
}
function macroSpecOf() { return CONTRACTS['open-data'].files.find((f) => f.path === 'data/macro.auto.json'); }

const macroSpec = CONTRACTS['open-data'].files.find((f) => f.path === 'data/macro.auto.json');
const series = (points = 5) => ({ id: 'dgs10', name: '10y', unit: '%', country: 'US', sourceName: 'FRED', url: 'https://example.invalid', blurb: 'x', points: Array.from({ length: points }, (_, i) => ({ d: i, v: i })) });
const macro = (n, points = 5) => ({ generatedAt: fresh, series: Array.from({ length: n }, () => series(points)) });
eq('a healthy chartbook has nothing to say', fileProblems(macroSpec, macro(11), macro(11), now).problems, []);
refuses('a chartbook that silently dropped a series is refused', fileProblems(macroSpec, macro(9), macro(11), now), 'past its 90% floor');
refuses('a chartbook whose series came back empty is refused', fileProblems(macroSpec, macro(11, 1), macro(11), now), 'fewer than 2 points');
// Weekly, so yesterday's chartbook is not stale.
eq('a chartbook from five days ago is still publishable', fileProblems(macroSpec, { ...macro(11), generatedAt: '2026-09-15T12:00:00Z' }, macro(11), now).problems, []);
refuses('a chartbook from three weeks ago is not', fileProblems(macroSpec, { ...macro(11), generatedAt: '2026-08-29T12:00:00Z' }, macro(11), now), 'old');

const decksSpec = CONTRACTS['open-data'].files.find((f) => f.path === 'data/decks.auto.json');
const decks = (n) => ({ generatedAt: fresh, transactions: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, announced: '2026-01-01' })) });
eq('an index that grew is published', fileProblems(decksSpec, decks(280), decks(277), now).problems, []);
refuses('an index that shrank is refused: it only ever grows', fileProblems(decksSpec, decks(200), decks(277), now), 'only ever grows');

const registrySpec = CONTRACTS['ats-registry'].files.find((f) => f.path === 'lib/sources/ats-registry.json');
// The registry's real shape: { _comment, firms: [...] }. This fixture was a
// top-level object of firms, a shape the file stopped having, so these three
// cases passed while the rules, counting the real file's two keys, could not.
const registry = (n) => ({ _comment: 'fixture', firms: Array.from({ length: n }, (_, i) => ({ name: `firm-${i}`, ats: 'greenhouse', token: `t${i}` })) });
eq('discovery adding boards is published', fileProblems(registrySpec, registry(90), registry(85), now).problems, []);
refuses('discovery losing boards is refused', fileProblems(registrySpec, registry(80), registry(85), now), 'only ever grows');
refuses('a registry that doubled is refused', fileProblems(registrySpec, registry(200), registry(85), now), 'ceiling');

const newsSpec = CONTRACTS['open-data'].files.find((f) => f.path === 'data/newsflow.auto.json');
const item = (vertical) => ({ date: '2026-09-20', title: 't', link: 'https://example.invalid', source: 'wire', vertical });
const news = (counts) => ({ generatedAt: fresh, items: Object.entries(counts).flatMap(([v, n]) => Array.from({ length: n }, () => item(v))) });
eq('a healthy news map has nothing to say', fileProblems(newsSpec, news({ 'M&A': 60, 'Private Equity': 40, 'Venture Capital': 46 }), news({ 'M&A': 58, 'Private Equity': 44, 'Venture Capital': 44 }), now).problems, []);
refuses(
  'a wire going dark and taking a vertical with it is refused',
  fileProblems(newsSpec, news({ 'M&A': 90, 'Private Equity': 5, 'Venture Capital': 51 }), news({ 'M&A': 58, 'Private Equity': 44, 'Venture Capital': 44 }), now),
  'Private Equity collapsed from 44 to 5',
);
// 25 September: the last published news map was a week old, because
// publication had failed since the 18th. The collector's rolling week merges
// with that copy, which by then contributed nothing, so capital raises read
// 26 -> 9 with every feed answering, and each refusal kept the same week-old
// copy as the next run's baseline. A baseline the contract would itself call a
// leftover is not evidence that a wire went dark.
{
  const weekOld = '2026-09-13T11:00:00Z';
  const at = (stamp, counts) => ({ ...news(counts), generatedAt: stamp });
  const today = news({ 'M&A': 30, 'Private Equity': 30, 'Venture Capital': 30, 'capital-raises': 9 });
  const lastPublished = (stamp) => at(stamp, { 'M&A': 30, 'Private Equity': 30, 'Venture Capital': 30, 'capital-raises': 26 });

  const stale = fileProblems(newsSpec, today, lastPublished(weekOld), now);
  eq('after an outage, a week-old copy is not a baseline: the map publishes', stale.problems, []);
  eq('and the run says the comparison was skipped, and why', stale.stats.staleBaseline, { ageHours: 169, limitHours: 36 });
  eq('the movement is still reported', stale.stats.movement.find((g) => g.name === 'capital-raises'), { name: 'capital-raises', from: 26, to: 9, delta: -17 });

  refuses(
    'the same fall against yesterday’s copy is still a collapse',
    fileProblems(newsSpec, today, lastPublished('2026-09-19T11:00:00Z'), now),
    'capital-raises collapsed from 26 to 9',
  );
  refuses(
    'a copy exactly at the limit is still a baseline',
    fileProblems(newsSpec, today, lastPublished('2026-09-19T00:00:00Z'), now),
    'capital-raises collapsed from 26 to 9',
  );
  refuses(
    'a baseline with no readable stamp is still compared: unknown age is not old age',
    fileProblems(newsSpec, today, { ...lastPublished(weekOld), generatedAt: undefined }, now),
    'collapsed',
  );
  refuses(
    'a stale baseline excuses nothing else: a map below its floor is still refused',
    fileProblems(newsSpec, news({ 'M&A': 10, 'capital-raises': 9 }), lastPublished(weekOld), now),
    'below its floor',
  );
  eq('a fresh baseline carries no skip notice', fileProblems(newsSpec, today, lastPublished('2026-09-20T06:00:00Z'), now).stats.staleBaseline, undefined);

  // Only the news map opts in. The tracker feed's collapse check is the one
  // its own gate mirrors, and a missed tracker day must not weaken it.
  const trackerSpec = CONTRACTS.tracker.files.find((f) => f.path === 'data/opportunities.auto.json');
  eq('the tracker does not opt in', trackerSpec.groups.freshBaselineOnly, undefined);
  const role = (vertical, i) => ({ id: `${vertical}-${i}`, firm: 'f', role: 'r', vertical, programmeType: 'p', location: 'l', region: 'r', level: 'l', status: 'open' });
  const board = (stamp, counts) => ({ generatedAt: stamp, opportunities: Object.entries(counts).flatMap(([v, n]) => Array.from({ length: n }, (_, i) => role(v, i))) });
  refuses(
    'and a tracker vertical that halves against a week-old copy is still refused',
    fileProblems(trackerSpec, board(fresh, { 'Software Engineering': 330, Other: 300, 'Investment Banking': 10 }), board(weekOld, { 'Software Engineering': 330, Other: 300, 'Investment Banking': 141 }), now),
    'Investment Banking collapsed from 141 to 10',
  );
  // 28 December 2026: 17 of Equity Research's 29 roles were at a bank whose
  // board was paused that morning, and the whole collection was refused.
  {
    const at = (firm, vertical, n) => Array.from({ length: n }, (_, i) => ({ ...role(vertical, `${firm}-${i}`), firm }));
    const feed = (stamp, ...rows) => ({ generatedAt: stamp, opportunities: [...at('Rest', 'Software Engineering', 330), ...rows.flat()] });
    const before = feed('2026-09-19T12:00:00Z', at('Paused Bank', 'Equity Research', 17), at('Other Bank', 'Equity Research', 12), at('Other Bank', 'Quant', 40));
    const healthy = feed(fresh, at('Other Bank', 'Equity Research', 13), at('Other Bank', 'Quant', 40));
    const paused = new Map([['Paused Bank', '2026-09-20']]);
    refuses('29 to 13 with nothing paused is a collapse', fileProblems(trackerSpec, healthy, before, now), 'Equity Research collapsed from 29 to 13');
    const verdict = fileProblems(trackerSpec, healthy, before, now, { paused });
    eq('and is not one when the roles that left are a paused firm’s', verdict.problems, []);
    eq('the table still shows what really moved', verdict.stats.movement.find((g) => g.name === 'Equity Research'), { name: 'Equity Research', from: 29, to: 13, delta: -16 });
    refuses('a pause excuses no other firm’s fall', fileProblems(trackerSpec, feed(fresh, at('Other Bank', 'Equity Research', 13), at('Other Bank', 'Quant', 5)), before, now, { paused }), 'Quant collapsed from 40 to 5');
    refuses('nor the size of the whole feed', fileProblems(trackerSpec, { generatedAt: fresh, opportunities: at('Rest', 'Software Engineering', 210) }, before, now, { paused }), 'past its 60% floor');

    // Through the producer's own contract: the pause is read from main.
    const run = (mainRegistry, runRegistry) => contractProblems('tracker', {
      staged: ['data/opportunities.auto.json'],
      read: (p) => (p === 'data/opportunities.auto.json' ? healthy : p === 'lib/sources/ats-registry.json' ? runRegistry : undefined),
      readPrev: (p) => (p === 'data/opportunities.auto.json' ? before : p === 'lib/sources/ats-registry.json' ? mainRegistry : null),
    }, now).problems.filter((p) => p.includes('collapsed'));
    const row = { firm: 'Paused Bank', parked: true, paused: '2026-09-20' };
    eq('a pause on main is honoured', run({ firms: [row] }, null), []);
    eq('one the run brought itself is not', run({ firms: [] }, { firms: [row] }).length, 1);
    eq('nor is a board parked for another reason', run({ firms: [{ ...row, paused: undefined }] }, null).length, 1);
    eq('nor a firm still read from another board', run({ firms: [row, { firm: 'Paused Bank' }] }, null).length, 1);
    eq('no registry on main excuses nothing', run(null, null).length, 1);
  }
  eq('the news map is the only file that does', Object.values(CONTRACTS).flatMap((c) => c.files).filter((f) => f.groups?.freshBaselineOnly).map((f) => f.path), ['data/newsflow.auto.json']);
}

eq(
  'a small category going to zero is not a collapse: they do that between cycles',
  fileProblems(newsSpec, news({ 'M&A': 60, 'Private Equity': 40, 'Venture Capital': 46, 'Hedge Fund': 0 }), news({ 'M&A': 58, 'Private Equity': 44, 'Venture Capital': 44, 'Hedge Fund': 3 }), now).problems,
  [],
);

// The monthly run of 24 September collected everything and published
// nothing, because the precedent collector's form-index cache had never been
// named here. Every monthly file rides on the same publication, so one
// missing name costs all of them.
eq(
  'the open-data collection may publish what its monthly collectors write',
  unexpectedPaths('open-data', ['data/precedent-transactions.auto.json', 'data/merger-index.auto.json', 'data/cusip-tickers.auto.json', 'data/funds.auto.json', 'data/peers.auto.json', 'data/peers-crawl.auto.json']),
  [],
);

// The peer lists and their crawl record are keyed by industry code, so they
// are counted by industry rather than by their handful of top-level keys.
const peersSpec = CONTRACTS['open-data'].files.find((f) => f.path === 'data/peers.auto.json');
const crawlSpec = CONTRACTS['open-data'].files.find((f) => f.path === 'data/peers-crawl.auto.json');
const keyed = (n, extra = {}) => ({
  generatedAt: fresh,
  industries: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(1000 + i), { ciks: [i], listed: [] }])),
  ...extra,
});
eq('a full peer file is published', fileProblems(peersSpec, keyed(444), keyed(444), now).problems, []);
eq('one industry emptying out is honest and published', fileProblems(peersSpec, keyed(443), keyed(444), now).problems, []);
refuses('a peer file that lost its crawl record and wrote what it reached is refused', fileProblems(peersSpec, keyed(120), keyed(444), now), 'below its floor');
refuses('a peer file with no industries object is refused', fileProblems(peersSpec, { generatedAt: fresh, industries: [] }, keyed(444), now), 'no industries object');
eq('a full crawl record is published', fileProblems(crawlSpec, keyed(444), keyed(444), now).problems, []);
eq('its first publication has nothing to compare against', fileProblems(crawlSpec, keyed(444), null, now).problems, []);
refuses('a crawl record that dropped an industry is refused: a failed crawl keeps the last one', fileProblems(crawlSpec, keyed(443), keyed(444), now), 'only ever grows');
refuses('a crawl record with no stamp is refused', fileProblems(crawlSpec, { industries: keyed(444).industries }, null, now), 'no readable generatedAt');
const mergerSpec = CONTRACTS['open-data'].files.find((f) => f.path === 'data/merger-index.auto.json');
eq('the merger-proxy form index is bookkeeping: it must parse, and nothing more', fileProblems(mergerSpec, { generatedAt: fresh, quarters: {} }, null, now).problems, []);
refuses('...and it must parse', fileProblems(mergerSpec, null, null, now), 'not readable JSON');

// ── 4. a whole producer, and the cadences it really runs at ──────────────
const world = (files) => ({
  staged: Object.keys(files),
  read: (p) => files[p],
  readPrev: () => null,
});
eq(
  'a daily run writing only the daily files is publishable',
  contractProblems('open-data', world({
    'data/calendar.auto.json': calendar(34),
    'data/deals.auto.json': { generatedAt: fresh, items: Array.from({ length: 80 }, () => ({ date: '2026-09-20', title: 't', link: 'https://example.invalid', source: 'wire' })) },
    'data/newsflow.auto.json': news({ 'M&A': 60, 'Private Equity': 40, 'Venture Capital': 46 }),
  }), now).problems,
  [],
);
eq(
  'a Monday run that also rebuilt the chartbook is publishable',
  contractProblems('open-data', world({
    'data/calendar.auto.json': calendar(34),
    'data/macro.auto.json': macro(11),
    'data/decks.auto.json': decks(277),
  }), now).problems,
  [],
);
refuses(
  'a run that edited a collector publishes nothing at all',
  contractProblems('open-data', world({ 'data/calendar.auto.json': calendar(34), 'scripts/sync-calendar.mjs': {} }), now),
  "outside open-data's allowlist",
);
refuses(
  'one stale file refuses the whole run, not just itself',
  contractProblems('open-data', world({ 'data/calendar.auto.json': calendar(34, { generatedAt: '2026-09-18T10:00:00Z' }), 'data/deals.auto.json': { generatedAt: fresh, items: Array.from({ length: 80 }, () => ({ date: '2026-09-20', title: 't', link: 'https://x.invalid', source: 'w' })) } }), now),
  'old',
);
// 20 and 21 November 2026: the IMF's API failed, the economic backdrop's
// continue-on-error step left main's copy in place, and the gate refused the
// whole tracker run as "missing from this run", taking the day's board-check
// observation with it. An unstaged backdrop or premium table is main's good
// copy; its age is the freshness sweep's to judge, after publication.
{
  const trackerRun = contractProblems('tracker', world({ 'data/board-checks/2026-09-20.json': { date: '2026-09-20', boards: {} } }), now).problems;
  eq('a tracker run whose economic backdrop step failed is not refused for it', trackerRun.filter((p) => /economic backdrop|risk premiums/.test(p)), []);
  eq('...nor for an unchanged collection-method registry', trackerRun.filter((p) => /collection-method/.test(p)), []);
  const econ = CONTRACTS.tracker.files.find((f) => f.path === 'data/econ.auto.json');
  eq('...and its freshness is still required, so the run still goes red when it ages', econ.freshness.required, true);
  // 26 December 2026, the Saturday evening run: a second collection in one day
  // learned no new closing date, so the ledger was byte for byte main's copy.
  eq('...nor for a deadline ledger the day has already published', trackerRun.filter((p) => /deadline ledger/.test(p)), []);
  eq('...whose freshness is still required', CONTRACTS.tracker.files.find((f) => f.path === 'data/deadlines.learned.json').freshness.required, true);
  eq('the tracker may publish the collection-method registry', unexpectedPaths('tracker', ['data/collection-methods.json']), []);
}
refuses('an unknown producer publishes nothing', contractProblems('invented', world({}), now), 'no publication contract');

// ── 5. the body a reviewer reads ─────────────────────────────────────────
const { stats } = contractProblems('open-data', {
  staged: ['data/newsflow.auto.json'],
  read: () => news({ 'M&A': 60, 'Private Equity': 40, 'Venture Capital': 46 }),
  readPrev: () => news({ 'M&A': 58, 'Private Equity': 44, 'Venture Capital': 44 }),
}, now);
const body = publicationReport({ producer: 'open-data', stats, staged: ['data/newsflow.auto.json'], runUrl: 'https://example.invalid/run/1' });
for (const needle of ['The open-data collection', 'the news map', '| Private Equity | 44 | 40 | -4 |', 'publishes nothing']) {
  check(`the pull request body carries ${JSON.stringify(needle)}`, body.includes(needle), body.slice(0, 200));
}

// The first 13F history run staged 3,856 files and GitHub refused the body
// (65,536 characters at most). Past a few dozen, the list is a line a folder.
const many = [
  'data/funds/securities.json',
  ...Array.from({ length: 3400 }, (_, i) => `data/funds/by-ticker/T${i}.json`),
  ...Array.from({ length: 450 }, (_, i) => `data/funds/history/m${i}/index.json`),
];
const big = publicationReport({ producer: 'open-data', stats, staged: many, runUrl: 'https://example.invalid/run/1' });
check('a first history run fits in a pull request body', big.length < 65536, big.length);
check('each folder is one line with its count', big.includes('- `data/funds/by-ticker/`: 3400 files') && big.includes('- `data/funds/history/`: 450 files'), big);
check('a single file in the long list keeps its own line', big.includes('- `data/funds/securities.json`\n'), big);
const few = publicationReport({ producer: 'open-data', stats, staged: ['data/newsflow.auto.json', 'data/funds/overlap/a.json'], runUrl: 'https://example.invalid/run/1' });
check('a short list still names every file', few.includes('- `data/funds/overlap/a.json`'), few);

// ── 6. the failure reaches an exit code ──────────────────────────────────
// The defect this whole change exists to fix was a failure that stayed a log
// line. Every refusal above is worthless if the process still exits 0.
const dir = mkdtempSync(join(tmpdir(), 'pubgate-'));
const cli = new URL('../validate-data-publication.mjs', import.meta.url).pathname;
// The CLI is handed this suite's clock. The fixtures are stamped at a fixed
// instant; judged against the real one they went stale 36 hours later and
// this section failed every run from 22 September, which failed the
// pre-flight of both collecting workflows and published nothing.
function run(args, cwd, { clock = now } = {}) {
  const withClock = clock === null ? args : [...args, '--now', clock.toISOString()];
  try {
    execFileSync(process.execPath, [cli, ...withClock], { cwd, encoding: 'utf8', stdio: 'pipe' });
    return 0;
  } catch (err) {
    return err.status ?? -1;
  }
}
writeFileSync(join(dir, 'staged.txt'), 'scripts/sync-calendar.mjs\n');
check('a path outside the allowlist exits non-zero', run(['--producer', 'open-data', '--staged', join(dir, 'staged.txt')], dir) === 1);
writeFileSync(join(dir, 'none.txt'), '');
check('an unknown producer exits non-zero', run(['--producer', 'invented', '--staged', join(dir, 'none.txt')], dir) === 2);
writeFileSync(join(dir, 'cal.txt'), 'data/calendar.auto.json\n');
mkdirSync(join(dir, 'data'), { recursive: true });
writeFileSync(join(dir, 'data/calendar.auto.json'), 'not json at all');
check('a malformed file exits non-zero', run(['--producer', 'open-data', '--staged', join(dir, 'cal.txt')], dir) === 1);
writeFileSync(join(dir, 'data/calendar.auto.json'), JSON.stringify(calendar(34)));
check('a good file in the same place exits zero', run(['--producer', 'open-data', '--staged', join(dir, 'cal.txt')], dir) === 0);
// The clock is the suite's, and it is really used: the same good file judged
// three days later is stale and refused, and a clock that is not a date is
// refused outright rather than falling back to the real one.
check('the same file judged three days later is refused as stale',
  run(['--producer', 'open-data', '--staged', join(dir, 'cal.txt')], dir, { clock: new Date(now.getTime() + 3 * 86400000) }) === 1);
check('a --now that is not a date exits non-zero',
  run(['--producer', 'open-data', '--staged', join(dir, 'cal.txt'), '--now', 'yesterday'], dir, { clock: null }) === 2);
check('a --now given as a bare number exits non-zero',
  run(['--producer', 'open-data', '--staged', join(dir, 'cal.txt'), '--now', '0'], dir, { clock: null }) === 2);
// And the override never reaches production: no workflow may pass it, so
// every real run gates on the real time.
{
  const wfDir = new URL('../../.github/workflows/', import.meta.url).pathname;
  const offenders = readdirSync(wfDir)
    .filter((f) => /\.ya?ml$/.test(f))
    .filter((f) => /--now\b/.test(readFileSync(join(wfDir, f), 'utf8')));
  eq('no workflow passes --now to the gate', offenders, []);
}
// Staged but gone from disk is not "this step did not run this cycle".
writeFileSync(join(dir, 'cal.txt'), 'data/macro.auto.json\n');
check('a staged file that is not there exits non-zero', run(['--producer', 'open-data', '--staged', join(dir, 'cal.txt')], dir) === 1);

// ── the archive, judged before it is unpacked ────────────────────────────
// The boundary this section is about: unprivileged collection may propose
// bytes, and only code and policy already on `main` may decide whether those
// bytes are safe to publish. Everything below is that decision, made on the
// member list alone, before tar has written anything.
//
// It matters that this is a separate decision from the gate. The gate reads
// the git index, and a file tar wrote outside the working tree never reaches
// the index: by the time the gate has an opinion, the write has happened.

const clean = ['lib/sources/ats-registry.json', 'data/ats-discovery.json'];
eq('a clean registry archive may be unpacked', archiveMemberProblems('ats-registry', clean, ['-', '-']), []);
check('an empty archive may not', archiveMemberProblems('ats-registry', []).length === 1);
check('an archive for a producer nobody declared may not', archiveMemberProblems('invented', clean).length === 1);

const refused = (members, types) => archiveMemberProblems('ats-registry', members, types).join(' | ');
check('an absolute path is refused', /is an absolute path/.test(refused(['/etc/passwd'], ['-'])));
check('a home-relative path is refused', /starts at a home directory/.test(refused(['~/.ssh/authorized_keys'], ['-'])));
check('a traversing path is refused', /traverses out of the working tree/.test(refused(['../../escaped.json'], ['-'])));
check('a traversal in the middle of a path is refused', /traverses out of the working tree/.test(refused(['data/../../escaped.json'], ['-'])));
check('a dot-slash path is refused', /not a plain relative path/.test(refused(['./data/ats-discovery.json'], ['-'])));
check('an empty segment is refused', /empty path segment/.test(refused(['data//ats-discovery.json'], ['-'])));
check('a newline inside a path is refused', /a character a collected path never has/.test(refused(['data/a\nb.json'], ['-'])));
check('a symlink is refused', /is not a plain file/.test(refused(['data/ats-discovery.json'], ['l'])));
check('a hard link is refused', /is not a plain file/.test(refused(['data/ats-discovery.json'], ['h'])));
check('a device node is refused', /is not a plain file/.test(refused(['data/ats-discovery.json'], ['c'])));
check('a directory entry is refused', /is not a plain file/.test(refused(['data/ats-discovery.json'], ['d'])));
check('a member list and a type list of different lengths is refused whole', /cannot be read reliably/.test(refused(clean, ['-'])));

// The finding this section was written for. An in-tree path is not caught by
// any traversal check, and `git add -A` after extraction would stage it.
for (const [path, why] of [
  ['.github/workflows/anything.yml', 'a workflow'],
  ['.github/dependabot.yml', 'repository configuration'],
  ['scripts/validate-data-publication.mjs', 'the gate itself'],
  ['scripts/sync-calendar.mjs', 'a collector'],
  ['package.json', 'a manifest'],
  ['data/evil.sh', 'a shell script under data/'],
  ['data/evil.mjs', 'a module under data/'],
  ['.npmrc', 'a dotfile'],
]) {
  check(`${path} is refused before extraction (${why})`, archiveMemberProblems('ats-registry', [path], ['-']).length > 0);
}
check(
  'and the refusal says it is code or configuration, not merely unexpected',
  /no collection may publish/.test(refused(['.github/workflows/anything.yml'], ['-'])),
);
// The two locks overlap on most paths, which makes it easy to write a test
// that cannot tell which one is holding: drop the `.github/` rule and a
// workflow file is still refused, by its `.yml` extension and by the
// allowlist. These three carry no banned extension and are not dotfiles, so
// only the directory rules can name them as code or configuration, and a
// mutation that removes one of those rules shows up here rather than nowhere.
for (const [path, rule] of [
  ['.github/CODEOWNERS', 'the .github rule'],
  ['.github/ISSUE_TEMPLATE/bug', 'the .github rule'],
  ['scripts/anything.json', 'the scripts rule'],
]) {
  check(
    `${path} is refused as code or configuration by ${rule}, not only as unexpected`,
    /no collection may publish/.test(refused([path], ['-'])),
    refused([path], ['-']),
  );
}

// Two locks on the same door: the allowlist, and the list of things no
// producer may publish whatever its allowlist says. A file legitimately
// inside another producer's allowlist is still refused here.
check('another producer\'s file is outside this one\'s allowlist', /outside ats-registry's allowlist/.test(refused(['data/calendar.auto.json'], ['-'])));
eq('every producer can publish its own files and no others', Object.keys(CONTRACTS).map((id) => {
  const own = CONTRACTS[id].files.filter((f) => f.path).map((f) => f.path);
  const others = allPaths().filter((x) => x.producer !== id && x.path).map((x) => x.path);
  return [
    id,
    archiveMemberProblems(id, own, own.map(() => '-')).length,
    archiveMemberProblems(id, others, others.map(() => '-')).length > 0,
  ];
}), Object.keys(CONTRACTS).map((id) => [id, 0, true]));

// ── the same policy, on archives tar actually wrote ──────────────────────
// The checks above are about the decision. These are about the pipeline the
// workflow runs it through: `tar -tf` for names, `tar -tvf | cut -c1` for
// types, both fed to the CLI that the publisher invokes from its checkout.
const memberCli = new URL('../validate-archive-members.mjs', import.meta.url).pathname;
const tar = mkdtempSync(join(tmpdir(), 'archive-'));
const sh = (cmd, cwd = tar) => execFileSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', stdio: 'pipe' });

mkdirSync(join(tar, 'lib/sources'), { recursive: true });
mkdirSync(join(tar, 'data'), { recursive: true });
writeFileSync(join(tar, 'lib/sources/ats-registry.json'), '{"boards":[]}');
writeFileSync(join(tar, 'data/ats-discovery.json'), '{"report":[]}');

/** Exactly what the publisher does, on an archive built here. */
function judge(archive) {
  try {
    sh(`tar -tf  ${archive}           > members.txt
        tar -tvf ${archive} | cut -c1 > types.txt
        node ${memberCli} --producer ats-registry --members members.txt --types types.txt`);
    return 0;
  } catch (err) {
    return err.status ?? -1;
  }
}

sh('tar -cf clean.tar lib/sources/ats-registry.json data/ats-discovery.json');
eq('a real archive of the two registry files is accepted', judge('clean.tar'), 0);

sh('tar -cf traverse.tar --transform="s|^data/|../../data/|" data/ats-discovery.json 2>/dev/null');
eq('a real archive naming ../../data/ats-discovery.json is refused', judge('traverse.tar'), 1);

sh('tar -P -cf absolute.tar /etc/hostname 2>/dev/null');
eq('a real archive naming /etc/hostname is refused', judge('absolute.tar'), 1);

sh('ln -sf /etc/passwd data/link.json && tar -cf symlink.tar data/link.json');
eq('a real archive holding a symlink to /etc/passwd is refused', judge('symlink.tar'), 1);

sh('ln -f data/ats-discovery.json data/hard.json && tar -cf hardlink.tar data/ats-discovery.json data/hard.json');
eq('a real archive holding a hard link is refused', judge('hardlink.tar'), 1);

mkdirSync(join(tar, '.github/workflows'), { recursive: true });
writeFileSync(join(tar, '.github/workflows/anything.yml'), 'on: push\n');
sh('tar -cf workflow.tar .github/workflows/anything.yml data/ats-discovery.json');
eq('a real archive smuggling a workflow beside the data is refused', judge('workflow.tar'), 1);

writeFileSync(join(tar, 'gate.mjs'), 'process.exit(0)\n');
sh('mkdir -p scripts && cp gate.mjs scripts/validate-data-publication.mjs && tar -cf gate.tar scripts/validate-data-publication.mjs data/ats-discovery.json');
eq('a real archive carrying a replacement gate is refused', judge('gate.tar'), 1);

// ── the same archives, judged for the tracker ───────────────────────────
// `build-samples` publishes the feed a candidate actually acts on, inline,
// every morning. Its publisher had the same defect and now runs the same
// check, so it gets the same proof rather than inheriting confidence from
// the producer next door.
mkdirSync(join(tar, 'samples'), { recursive: true });
writeFileSync(join(tar, 'data/opportunities.auto.json'), '{"roles":[]}');
writeFileSync(join(tar, 'data/tracker-slugs.json'), '{}');
writeFileSync(join(tar, 'samples/model.xlsx'), 'PK');

function judgeTracker(archive) {
  try {
    sh(`tar -tf  ${archive}           > tmembers.txt
        tar -tvf ${archive} | cut -c1 > ttypes.txt
        node ${memberCli} --producer tracker --members tmembers.txt --types ttypes.txt`);
    return 0;
  } catch (err) {
    return err.status ?? -1;
  }
}

sh('tar -cf t-clean.tar data/opportunities.auto.json data/tracker-slugs.json samples/model.xlsx');
eq('a real tracker archive of feed, slugs and a workbook is accepted', judgeTracker('t-clean.tar'), 0);

sh('tar -cf t-traverse.tar --transform="s|^data/|../../data/|" data/opportunities.auto.json 2>/dev/null');
eq('a tracker archive naming ../../data/opportunities.auto.json is refused', judgeTracker('t-traverse.tar'), 1);

sh('ln -sf /etc/passwd data/feedlink.json && tar -cf t-symlink.tar data/feedlink.json');
eq('a tracker archive holding a symlink is refused', judgeTracker('t-symlink.tar'), 1);

sh('ln -f data/opportunities.auto.json data/feedhard.json && tar -cf t-hardlink.tar data/opportunities.auto.json data/feedhard.json');
eq('a tracker archive holding a hard link is refused', judgeTracker('t-hardlink.tar'), 1);

sh('tar -cf t-workflow.tar .github/workflows/anything.yml data/opportunities.auto.json');
eq('a tracker archive smuggling a workflow beside the feed is refused', judgeTracker('t-workflow.tar'), 1);

sh('mkdir -p scripts && cp gate.mjs scripts/validate-publication.mjs && tar -cf t-gate.tar scripts/validate-publication.mjs data/opportunities.auto.json');
eq('a tracker archive carrying a replacement gate is refused', judgeTracker('t-gate.tar'), 1);

sh('tar -cf t-foreign.tar lib/sources/ats-registry.json');
eq("a tracker archive carrying another producer's file is refused", judgeTracker('t-foreign.tar'), 1);

// And the refusal happens with nothing written: the CLI only ever reads.
check(
  'refusing an archive writes nothing to the working tree',
  !sh('git status --porcelain 2>/dev/null || echo "not a repo"').includes('escaped'),
);

// ── 7. where a run publishes: the scheduled branch, or one of its own ────
// 20 October 2026: a controlled run from a feature branch (run 81) opened
// #192 on the scheduled branch, and the scheduled run two minutes later
// force-pushed that branch and merged #192 with its own contents. These pin
// the rule that ends it, in the module and through the CLI the publisher runs.
{
  const MAIN = 'refs/heads/main';
  eq('the scheduled ref is main, written once', SCHEDULED_REF, MAIN);

  for (const [id, c] of Object.entries(CONTRACTS)) {
    // A run from main keeps the contract's branch, and may merge.
    const sched = publicationTarget(id, { ref: MAIN, runId: '39747733203' });
    eq(`${id}: a run from main publishes to the contract's branch`, [sched.problems, sched.review, sched.branch, sched.title, sched.kind], [[], false, c.branch, c.title, 'scheduled']);
    eq(`${id}: an explicit review: false from main is the same`, publicationTarget(id, { ref: MAIN, runId: '1', review: 'false' }).branch, c.branch);
    eq(`${id}: an empty review (the schedule, where inputs are absent) is the same`, publicationTarget(id, { ref: MAIN, runId: '1', review: '' }).branch, c.branch);

    // A run from anywhere else gets a branch of its own, never the contract's.
    for (const ref of ['refs/heads/ccr-d7cb454b-j6ri1l-collect-run-data', 'refs/heads/main-copy', 'refs/heads/mainx', 'refs/tags/v1', 'main', 'refs/heads/Main']) {
      const t = publicationTarget(id, { ref, runId: '81' });
      eq(`${id}: a run from ${ref} gets the review branch`, [t.review, t.branch, t.kind], [true, `${c.branch}-review-81`, 'review']);
    }
    const marked = publicationTarget(id, { ref: MAIN, runId: '81', review: 'true' });
    eq(`${id}: a run from main marked review-only gets the review branch too`, [marked.review, marked.branch], [true, `${c.branch}-review-81`]);
    check(`${id}: a review title says so first`, marked.title === `review: ${c.title}`, marked.title);

    // Deterministic from main's rule and the run id: the same inputs, the
    // same branch; a different run, a different branch.
    eq(`${id}: the review branch is the contract's plus the run id`, reviewBranch(id, '81'), `${c.branch}${REVIEW_MARKER}81`);
    eq(`${id}: the same run always gets the same branch`, publicationTarget(id, { ref: 'refs/heads/x', runId: '81' }).branch, publicationTarget(id, { ref: 'refs/heads/y', runId: '81', review: 'true' }).branch);
    check(`${id}: two review runs never share a branch`, reviewBranch(id, '81') !== reviewBranch(id, '82'));

    // The scheduled branch can never be a review branch, so no scheduled run
    // can address one; and no review branch is any producer's scheduled one.
    check(`${id}: the contract's branch carries no review marker`, !c.branch.includes(REVIEW_MARKER), c.branch);
    check(`${id}: the scheduled branch is not a review branch`, !isReviewBranch(c.branch));
    check(`${id}: the review branch is one`, isReviewBranch(reviewBranch(id, '81')));
    check(`${id}: no review branch is any producer's scheduled branch`, !Object.values(CONTRACTS).some((o) => o.branch === reviewBranch(id, '81')));
  }

  // Nothing a caller passes can name the branch: only the run id varies it,
  // and a run id that is not a run id is refused rather than cleaned.
  for (const runId of ['', undefined, null, '0', '-1', '81a', '81\nbranch=main', '../81', ' 81', '1'.repeat(21)]) {
    const t = publicationTarget('open-data', { ref: 'refs/heads/x', runId });
    check(`a run id of ${JSON.stringify(runId)} is refused`, t.problems.length > 0 && !t.branch, JSON.stringify(t));
  }
  eq('...and reviewBranch gives nothing for one', reviewBranch('open-data', '81/../x'), null);
  for (const review of ['yes', '1', 'TRUE', 'false\n']) {
    check(`a review flag of ${JSON.stringify(review)} is refused`, publicationTarget('open-data', { ref: MAIN, runId: '1', review }).problems.length > 0);
  }
  for (const ref of ['', undefined, 'refs/heads/x\nbranch=main']) {
    check(`a ref of ${JSON.stringify(ref)} is refused`, publicationTarget('open-data', { ref, runId: '1' }).problems.length > 0);
  }
  check('an unknown producer is refused', publicationTarget('nobody', { ref: MAIN, runId: '1' }).problems.length > 0);
  // A ref is shown, never trusted: one outside the plain shape is described.
  eq('a plain ref is shown as it is', displayRef('refs/heads/ccr-d7cb454b-j6ri1l-collect-run-data'), 'refs/heads/ccr-d7cb454b-j6ri1l-collect-run-data');
  eq('a ref with markup in it is described, not quoted', displayRef('refs/heads/a`b<script>'), 'an unrecognised ref');
  eq('...and the commit trailer carries the description too', publicationTarget('open-data', { ref: 'refs/heads/a`b', runId: '1' }).collectedBy, 'an unrecognised ref');

  // The CLI the publisher runs, as a process, printing step outputs.
  const target = new URL('../publication-target.mjs', import.meta.url).pathname;
  const outputs = (args) => {
    try {
      const out = execFileSync(process.execPath, [target, ...args], { encoding: 'utf8', stdio: 'pipe' });
      return { code: 0, out: Object.fromEntries(out.trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) };
    } catch (err) {
      return { code: err.status, out: `${err.stdout}${err.stderr}` };
    }
  };
  eq('CLI: a scheduled run prints the contract branch and may merge', outputs(['open-data', '--ref', MAIN, '--run-id', '39747733203', '--review', 'false']), {
    code: 0,
    out: { branch: 'automation/open-data-refresh', title: 'chore(data): open data', label: 'the open-data collection', review: 'false', kind: 'scheduled', collected_by: MAIN, run_id: '39747733203' },
  });
  eq('CLI: the run of 20 October would have had a branch of its own', outputs(['open-data', '--ref', 'refs/heads/feature', '--run-id', '81', '--review', 'false']).out.branch, 'automation/open-data-refresh-review-81');
  eq('CLI: and been marked as review', outputs(['open-data', '--ref', 'refs/heads/feature', '--run-id', '81', '--review', 'false']).out.review, 'true');
  // A caller whose workflow file predates review branches passes the
  // producer alone. Guessing "scheduled" for it is the incident, so it fails.
  const legacy = outputs(['open-data']);
  check('CLI: a caller that passes only the producer is refused, not guessed at', legacy.code === 1 && /github\.ref/.test(legacy.out), JSON.stringify(legacy));
  check('CLI: an unknown producer is refused', outputs(['nobody', '--ref', MAIN, '--run-id', '1']).code === 1);

  // ── the scheduled path's check on its own branch ──
  const commit = (lines, oid = 'a'.repeat(40)) => ({ oid, messageHeadline: 'chore(data): open data 2026-10-20 [skip ci]', messageBody: lines.join('\n') });
  const scheduled = commit(['Publication: scheduled', `Collected-by: ${MAIN}`, 'Publication-run: 39747733203']);
  eq('a commit the scheduled path made is not foreign', foreignCommits([scheduled]), []);
  eq('nor are several, from successive scheduled runs', foreignCommits([scheduled, scheduled]), []);
  const rv = foreignCommits([commit(['Publication: review', 'Collected-by: refs/heads/feature', 'Publication-run: 81'], 'b'.repeat(40))]);
  check('a review commit on the scheduled branch is foreign, and says whose', rv.length === 1 && rv[0].oid === 'b'.repeat(12) && /review publication collected by refs\/heads\/feature/.test(rv[0].why), JSON.stringify(rv));
  check('a commit from before the trailers (the run of 20 October) is foreign', foreignCommits([commit([])]).length === 1);
  check('a commit marked scheduled but collected elsewhere is foreign', foreignCommits([commit(['Publication: scheduled', 'Collected-by: refs/heads/feature'])]).length === 1);
  check('a commit collected by main but marked review is foreign', foreignCommits([commit(['Publication: review', `Collected-by: ${MAIN}`])]).length === 1);
  check('one foreign commit among scheduled ones is enough', foreignCommits([scheduled, commit([]), scheduled]).length === 1);
  check('an answer with no commits refuses rather than passes', foreignCommits([]).length === 1 && foreignCommits(null).length === 1 && foreignCommits({}).length === 1);

  const branchCli = new URL('../check-publication-branch.mjs', import.meta.url).pathname;
  const bdir = mkdtempSync(join(tmpdir(), 'pubbranch-'));
  const branchCheck = (body) => {
    const f = join(bdir, `c${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, typeof body === 'string' ? body : JSON.stringify(body));
    try {
      return { code: 0, out: execFileSync(process.execPath, [branchCli, '--producer', 'open-data', '--pr', '192', '--commits', f], { encoding: 'utf8', stdio: 'pipe' }) };
    } catch (err) {
      return { code: err.status, out: `${err.stdout}${err.stderr}` };
    }
  };
  eq('CLI: the scheduled path may update its own open pull request', branchCheck({ commits: [scheduled] }).code, 0);
  const refusedBranch = branchCheck({ commits: [commit([])] });
  check('CLI: it refuses one that holds a commit it did not make, and names the pull request', refusedBranch.code === 1 && /#192/.test(refusedBranch.out) && /left exactly as it is/.test(refusedBranch.out), refusedBranch.out);
  eq('CLI: a file that does not parse refuses', branchCheck('not json').code, 1);
  eq('CLI: a pull request number that is not one is refused', (() => { try { execFileSync(process.execPath, [branchCli, '--producer', 'open-data', '--pr', '1;x', '--commits', '/dev/null'], { stdio: 'pipe' }); return 0; } catch (e) { return e.status; } })(), 2);

  // ── what a review pull request says ──
  const reviewBody = publicationReport({ producer: 'open-data', stats, staged: ['data/newsflow.auto.json'], runUrl: 'https://example.invalid/run/81', ref: 'refs/heads/feature', review: { ref: 'refs/heads/feature', base: 'd2593472abcdef' } });
  check('a review body says first that it is review only and will not be merged automatically', reviewBody.indexOf('Review only. This pull request will not be merged automatically.') > -1 && reviewBody.indexOf('Review only') < reviewBody.indexOf('| File |'));
  check('...names the run and the ref that collected it', reviewBody.includes('`refs/heads/feature`') && reviewBody.includes('https://example.invalid/run/81'));
  check('...says it needs a person', /needs a person to read the diff and approve it/.test(reviewBody));
  check('...says the scheduled publication never touches its branch', /the scheduled publication never writes to it, force-pushes it or merges it/.test(reviewBody));
  check('...and names the main it was judged against, and why that matters', reviewBody.includes('`d2593472abcdef`') && /merging would replace it with this older one/.test(reviewBody));
  check('a review body built from a strange ref quotes none of it', !publicationReport({ producer: 'open-data', stats, staged: [], ref: 'refs/heads/a`b', review: { ref: 'refs/heads/a`b' } }).includes('a`b'));
  const schedBody = publicationReport({ producer: 'open-data', stats, staged: ['data/newsflow.auto.json'], runUrl: 'https://example.invalid/run/1', ref: 'main' });
  check('a scheduled body opens exactly as it did', schedBody.startsWith('## The open-data collection\n\nOpened by the collection workflow.'), schedBody.slice(0, 80));
  check('...and ends exactly as it did', schedBody.endsWith('Collected by `main`.\n\nhttps://example.invalid/run/1'), schedBody.slice(-80));
  check('and carries no review notice', !/Review only/.test(body));
}

/* the SEC's closing prices (docs/official-closes.md): one latest file, one shard a letter */
{
  const files = CONTRACTS['open-data'].files;
  const spec = files.find((f) => f.path === 'data/official-closes.auto.json');
  const shard = files.find((f) => f.pattern?.test('data/official-closes/A.auto.json'));
  const now = new Date('2026-12-27T12:00:00Z');
  const closes = (n) => ({ generatedAt: '2026-12-27T06:00:00Z', symbols: Object.fromEntries(Array.from({ length: n }, (_, i) => [`S${i}`, [1, '2026-11-27', 0, 0]])) });
  eq('open-data may publish the closing prices and their letters', unexpectedPaths('open-data', ['data/official-closes.auto.json', 'data/official-closes/A.auto.json']), []);
  check('and nothing else in that folder', unexpectedPaths('open-data', ['data/official-closes/AA.auto.json', 'data/official-closes/notes.txt']).length === 2);
  eq('a whole file passes', fileProblems(spec, closes(7900), closes(7850), now).problems, []);
  check('a thin first file is refused', fileProblems(spec, closes(400), null, now).problems.length > 0);
  check('so is one that lost a fifth of its symbols', fileProblems(spec, closes(6300), closes(7900), now).problems.length > 0);
  check('and a letter with nothing in it', fileProblems(shard, { generatedAt: '2026-12-27T06:00:00Z', calendar: [], symbols: {} }, null, now).problems.length > 0);
}

/* a count rule must have something to count (January 2027) */
{
  // count() falls back to Object.keys() for an object, so an entry with a
  // count rule and no `rows` or `keyed` compares the file's top-level keys,
  // which never change: neverShrinks on the 13F snapshot, the precedent
  // database, the CUSIP map and the board registry could never fail. Any
  // entry of that shape is refused here, whatever file it names.
  const countless = [];
  for (const [producer, c] of Object.entries(CONTRACTS)) {
    for (const f of c.files) {
      if (f.binary || f.shapeOnly || f.rows || f.keyed) continue;
      if (f.neverShrinks || f.minRatio !== undefined || f.maxRatio !== undefined || f.min !== undefined) countless.push(`${producer}: ${f.path ?? f.pattern}`);
    }
  }
  eq('every entry with a count rule names what it counts', countless, []);
  const has = (problems, text) => problems.some((p) => p.includes(text));
  const now = new Date('2027-01-02T12:00:00Z');
  const spec = (path) => CONTRACTS['open-data'].files.find((f) => f.path === path);
  const funds = (n) => ({ generatedAt: '2027-01-02T06:00:00Z', quarters: ['2026Q3'], counts: {}, managers: Array.from({ length: n }, (_, i) => ({ slug: `m${i}` })) });
  check('a 13F snapshot that lost a manager is refused', has(fileProblems(spec('data/funds.auto.json'), funds(94), funds(95), now).problems, 'lost entries, 95 to 94'));
  eq('one that kept them all passes', fileProblems(spec('data/funds.auto.json'), funds(95), funds(95), now).problems, []);
  const deals = (n) => ({ generatedAt: '2027-01-02T06:00:00Z', startedFrom: {}, method: {}, counts: {}, transactions: Array.from({ length: n }, (_, i) => ({ id: `t${i}` })) });
  check('a precedent database that lost a transaction is refused', has(fileProblems(spec('data/precedent-transactions.auto.json'), deals(4496), deals(4497), now).problems, 'lost entries'));
  const map = (n) => ({ generatedAt: '2027-01-02T06:00:00Z', source: '', periods: [], count: n, tickers: Object.fromEntries(Array.from({ length: n }, (_, i) => [`C${i}`, `T${i}`])), funds: {} });
  check('a CUSIP map that lost symbols is refused', has(fileProblems(spec('data/cusip-tickers.auto.json'), map(9000), map(19803), now).problems, 'lost entries'));
  const registry = CONTRACTS['ats-registry'].files.find((f) => f.path === 'lib/sources/ats-registry.json');
  const firms = (n) => ({ _comment: '', firms: Array.from({ length: n }, (_, i) => ({ name: `f${i}` })) });
  check('a board registry that lost firms is refused', has(fileProblems(registry, firms(1200), firms(1268), now).problems, 'lost entries'));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
