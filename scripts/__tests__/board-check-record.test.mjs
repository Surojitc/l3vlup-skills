/**
 * The Hiring Pulse's real record, as reviewed: every gap explained, every
 * collapse named, and nothing on file that the code or the registry caused.
 *
 *   node scripts/__tests__/board-check-record.test.mjs
 *
 * WHY THIS IS ITS OWN SUITE, AND WHY THE COLLECTION DOES NOT RUN IT
 * ---------------------------------------------------------------
 * Until December 2026 these assertions sat in board-check-health.test.mjs,
 * which the tracker collection runs before it reads a single board. A suite
 * about what happened on earlier days is a diagnostic, not a gate: from 2 to
 * 4 December one correctly flagged day (no run on 1 December, the Workday
 * collapse on 2 December) refused every later collection, and each refused
 * run became a new permanent gap. #392 narrowed what the live record could
 * stop; this file takes the record out of the pre-collection suite entirely,
 * so no fact about history, true or false, can stand between a working
 * collector and today's board checks.
 *
 * It still runs, and still fails red:
 *   - on every pushed branch (tests.yml runs the whole list), so a pull
 *     request that leaves the record unexplained cannot merge green;
 *   - and, for the same conditions, after every collection: the collect job's
 *     "Check the board-check record" step (scripts/check-board-checks.mjs)
 *     and the `board-checks` job that turns the run red after publication,
 *     and the daily Data health run.
 * run-collector-tests.mjs lists it in BRANCH_ONLY with that stand-in, and
 * collector-tests.test.mjs holds the stand-in to being in the collection.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { KNOWN_GAPS, boardCheckHealth, coverageVerdict, gateProblems } from '../../lib/board-check-health.mjs';
import { readRecord } from '../check-board-checks.mjs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  ok ? (pass += 1) : (fail += 1);
};

// Reviewed through this date: every gap to it is in KNOWN_GAPS and every collapse to it is named below. Move it
// forward in a reviewed diff that records what happened since; never to make a red run green.
const REVIEWED_THROUGH = '2026-12-04';
{
  const record = readRecord();
  const files = readdirSync('data/board-checks').filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const reviewed = files.filter((f) => f.slice(0, 10) <= REVIEWED_THROUGH);
  const last = reviewed.at(-1).slice(0, 10);
  const asReviewed = boardCheckHealth({ ...record, days: record.days.filter((d) => d.date <= REVIEWED_THROUGH), through: REVIEWED_THROUGH, now: new Date(`${last}T23:00:00Z`) });
  eq('the record as reviewed has no unexplained gap, no unlabelled fingerprint and a published registry', asReviewed.problems.filter((p) => p.code !== 'coverage-drop').map((p) => p.detail), []);
  // The whole record as it stands, today included: only what the code or the registry can cause.
  const live = boardCheckHealth({ ...record, through: files.at(-1).slice(0, 10), now: new Date() });
  eq('the whole record on file has nothing the code or the registry caused', gateProblems(live).map((p) => p.detail), []);
  eq('every acknowledged gap is a day with no file', Object.keys(KNOWN_GAPS).filter((d) => files.includes(`${d}.json`)), []);
  eq('every acknowledged gap says why', Object.values(KNOWN_GAPS).every((why) => why.length > 40), true);
  const days = reviewed.map((f) => ({ date: f.slice(0, 10), file: JSON.parse(readFileSync(`data/board-checks/${f}`, 'utf8')) }));
  const flagged = [];
  for (let i = 1; i <= days.length; i += 1) {
    const v = coverageVerdict(days.slice(0, i));
    if (v?.flagged) flagged.push(v.date);
  }
  // 2 December 2026: run 46802133637 read 150 boards completely against a median of about 246. Workday answered
  // HTTP 429 to the runner for the whole run (47 boards with every request failed, 50 partial); the rule flagged
  // it, as it should.
  eq('over the reviewed history the coverage rule flags 14 November and 2 December 2026 and nothing else', flagged, ['2026-11-14', '2026-12-02']);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
