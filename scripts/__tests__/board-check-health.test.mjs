/**
 * The board-check record's rules say the right thing, and what a missed or
 * degraded day causes never stops the next collection.
 *
 *   node scripts/__tests__/board-check-health.test.mjs
 *
 * Pure: lib/board-check-health.mjs over invented days only. The tracker
 * collection runs this suite before it reads a board, so it must not read the
 * real history in data/board-checks/: a gap, a stale record or a collapse
 * there is the post-publication `board-checks` job's to report, and Data
 * health's, and never a reason to refuse the next collection (2 to 4 December
 * 2026, when a suite here did, and each refused run became a new gap). The
 * real record is held by board-check-record.test.mjs, which every pushed
 * branch runs and the collection leaves to scripts/check-board-checks.mjs.
 */
import { readFileSync } from 'node:fs';
import { DEGRADED_DAY_CODES, STALE_HOURS, TODAY_DUE_HOUR, boardCheckHealth, coverageVerdict, gateProblems, healthSummary, median, todayDue } from '../../lib/board-check-health.mjs';
import { resolveThrough } from '../check-board-checks.mjs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  ok ? (pass += 1) : (fail += 1);
};

const registry = { current: 'm2', fingerprints: { aaaaaaaaaaaaaaaa: { method: 'm1' }, bbbbbbbbbbbbbbbb: { method: 'm2' } } };
const day = (date, ok = 100, fingerprint = 'bbbbbbbbbbbbbbbb') => ({ date, file: { date, fingerprint, checkedAt: `${date}T12:00:00Z`, counts: { ok, partial: 2, failed: 2 } } });
const run = (days, extra = {}) => boardCheckHealth({ days, registry, through: '2026-11-10', now: new Date('2026-11-10T18:00:00Z'), gaps: {}, ...extra });
const codes = (r) => r.problems.map((p) => p.code);
const tenDays = Array.from({ length: 10 }, (_, i) => day(`2026-11-${String(i + 1).padStart(2, '0')}`));

eq('ten whole days have no problems', codes(run(tenDays)), []);
eq('a missing day is flagged', codes(run(tenDays.filter((d) => d.date !== '2026-11-05'))), ['missing-day']);
eq('...unless it is acknowledged with a reason', codes(run(tenDays.filter((d) => d.date !== '2026-11-05'), { gaps: { '2026-11-05': 'why' } })), []);
eq('...and an acknowledged gap is still named', run(tenDays.filter((d) => d.date !== '2026-11-05'), { gaps: { '2026-11-05': 'why' } }).gapsAcknowledged, ['2026-11-05']);
eq('the day due last is missing: flagged', codes(run(tenDays.slice(0, 9), { now: new Date('2026-11-10T18:00:00Z') })), ['missing-day']);
eq('nothing on file at all is flagged', codes(run([])), ['missing-day']);
eq('an unreadable day file is flagged', codes(run([...tenDays.slice(0, 9), { date: '2026-11-10', file: null }])), ['unreadable-day']);
eq('a day without a fingerprint is flagged', codes(run([...tenDays.slice(0, 9), { date: '2026-11-10', file: { ...day('2026-11-10').file, fingerprint: undefined } }])), ['no-fingerprint']);
eq('a day collected by an unlabelled fingerprint is flagged', codes(run([...tenDays.slice(0, 9), day('2026-11-10', 100, 'cccccccccccccccc')])), ['unlabelled-fingerprint']);
eq('a day labelled later is fine: the registry, not the file, decides', codes(run([...tenDays.slice(0, 9), day('2026-11-10', 100, 'aaaaaaaaaaaaaaaa')])), []);
eq('the code on disk unlabelled is flagged when the caller ran it', codes(run(tenDays, { currentFingerprint: 'dddddddddddddddd' })), ['unlabelled-fingerprint']);
eq('...and not when it is labelled', codes(run(tenDays, { currentFingerprint: 'bbbbbbbbbbbbbbbb' })), []);
eq('an unpublished registry is flagged', codes(run(tenDays, { publishedMatches: false })), ['registry-unpublished']);
eq(`a record older than ${STALE_HOURS}h is stale`, codes(run(tenDays, { now: new Date('2026-11-12T13:00:00Z'), through: '2026-11-10' })), ['stale']);
eq(`...and one ${STALE_HOURS}h old is not`, codes(run(tenDays, { now: new Date('2026-11-12T12:00:00Z'), through: '2026-11-10' })), []);

const dropTo = (ok) => [...tenDays.slice(0, 9), day('2026-11-10', ok)];
eq('a collapse in boards read completely is flagged', codes(run(dropTo(70))), ['coverage-drop']);
eq('a drop of a few boards is not', codes(run(dropTo(96))), []);
eq('a drop under 15% is not', codes(run(dropTo(86))), []);
eq('on a small registry a big share of a few boards is not', coverageVerdict([...Array.from({ length: 9 }, (_, i) => day(`2026-11-0${i + 1}`, 20)), day('2026-11-10', 14)]).flagged, false);
eq('with fewer than five earlier days nothing is said', coverageVerdict([day('2026-11-01'), day('2026-11-02'), day('2026-11-03', 10)]).flagged, false);
eq('growth is never a drop', codes(run(dropTo(160))), []);
eq('median of an even list', median([1, 2, 3, 10]), 2.5);
eq('the summary names each problem', /\*\*coverage-drop\*\*/.test(healthSummary(run(dropTo(70)))), true);
eq('--through today', resolveThrough('today', new Date('2026-11-10T01:00:00Z')), '2026-11-10');
eq('--through yesterday', resolveThrough('yesterday', new Date('2026-11-10T01:00:00Z')), '2026-11-09');
eq('--through rubbish is refused', resolveThrough('soon'), null);

// ── the gate: a missed or degraded day never stops the next collection ──
{
  const gappy = run(tenDays.filter((d) => d.date !== '2026-11-05').slice(0, 8).concat(day('2026-11-10', 40)), { now: new Date('2026-11-14T18:00:00Z') });
  eq('a gap, a collapse and a stale record are all reported', [...new Set(codes(gappy))].sort(), ['coverage-drop', 'missing-day', 'stale']);
  eq('...and none of them stops a collection', gateProblems(gappy), []);
  eq('an unlabelled fingerprint stops a collection', gateProblems(run(tenDays, { currentFingerprint: 'dddddddddddddddd' })).map((p) => p.code), ['unlabelled-fingerprint']);
  eq('an unpublished registry stops a collection', gateProblems(run(tenDays, { publishedMatches: false })).map((p) => p.code), ['registry-unpublished']);
  eq('an unreadable day file stops a collection', gateProblems(run([...tenDays.slice(0, 9), { date: '2026-11-10', file: null }])).map((p) => p.code), ['unreadable-day']);
  eq('the degraded-day codes are exactly the three a missed day causes', [...DEGRADED_DAY_CODES].sort(), ['coverage-drop', 'missing-day', 'stale']);
}

// ── the next collection: a missed, partial or stale record never stops it ──
// Regression for 2 to 5 December 2026. Each case is reported (the post-publication `board-checks` job and Data
// health read boardCheckHealth's problems) and none is in gateProblems, which is all a collection may stop on.
{
  const through = (d) => ({ through: d, now: new Date(`${d}T20:00:00Z`) });
  const days8 = tenDays.slice(0, 8);
  // A missing day: no run on 9 November, the collection on 10 November goes ahead.
  const missing = run([...days8, day('2026-11-10')], through('2026-11-10'));
  eq('a missing day is reported', codes(missing), ['missing-day']);
  eq('...and the next collection is not stopped by it', gateProblems(missing), []);
  // Partial coverage: 10 November read far fewer boards completely (an ATS outage).
  const partial = run([...tenDays.slice(0, 9), day('2026-11-10', 55)], through('2026-11-10'));
  eq('partial coverage is reported', codes(partial), ['coverage-drop']);
  eq('...and the next collection is not stopped by it', gateProblems(partial), []);
  // A stale record: nothing has been collected since 8 November; it is the 12th.
  const stale = run(days8, { through: '2026-11-12', now: new Date('2026-11-12T20:00:00Z') });
  eq('a stale record is reported, with every day it missed', codes(stale), ['missing-day', 'missing-day', 'missing-day', 'missing-day', 'stale']);
  eq('...and the next collection is not stopped by it', gateProblems(stale), []);
  // Recovery: the collection on the 13th runs after the outage and writes its day.
  const recovered = run([...days8, day('2026-11-13')], { through: '2026-11-13', now: new Date('2026-11-13T20:00:00Z') });
  eq('after recovery the record is fresh again and coverage is normal', codes(recovered).filter((c) => c !== 'missing-day'), []);
  eq('...the missed days stay reported until someone explains them', recovered.problems.filter((p) => p.code === 'missing-day').length, 4);
  eq('...and once acknowledged the record is whole', codes(run([...days8, day('2026-11-13')], { through: '2026-11-13', now: new Date('2026-11-13T20:00:00Z'), gaps: { '2026-11-09': 'why', '2026-11-10': 'why', '2026-11-11': 'why', '2026-11-12': 'why' } })), []);
  // All four at once, the shape of 2 to 5 December: a collapse, then days with no run, then a stale record.
  const december = run([...days8, day('2026-11-09', 50)], { through: '2026-11-12', now: new Date('2026-11-12T20:00:00Z') });
  eq('a collapse, a run of missed days and a stale record together are each reported', [...new Set(codes(december))].sort(), ['coverage-drop', 'missing-day', 'stale']);
  eq('...and together they still stop nothing', gateProblems(december), []);
}

// Today's file, judged while the day can still be saved (January 2027).
{
  const dates = ['2027-01-01', '2026-12-31'];
  eq(`before ${TODAY_DUE_HOUR}:00 UTC nothing is said about today`, todayDue({ dates, now: new Date('2027-01-02T19:59:00Z') }), null);
  const late = todayDue({ dates, now: new Date('2027-01-02T22:50:00Z') });
  eq('at 22:50 with no file for today, today is due, keyed by its date', late && [late.code, late.date], ['today-due', '2027-01-02']);
  eq('...naming the newest day on main', /newest 2027-01-01/.test(late?.detail ?? ''), true);
  eq('once today\'s file is on main, nothing is said', todayDue({ dates: [...dates, '2027-01-02'], now: new Date('2027-01-02T22:50:00Z') }), null);
  eq('no files at all is still a day due', todayDue({ dates: [], now: new Date('2027-01-02T22:50:00Z') })?.code, 'today-due');
}

// The real record is board-check-record.test.mjs: a branch-only suite, never run before a collection.
{
  const src = readFileSync(new URL(import.meta.url), 'utf8');
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  eq('this suite runs before every collection, so it reads no real history', [/readRecord\(/.test(code), /readdirSync\(/.test(code)], [false, false]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
