/**
 * The feed's own quality measurements (lib/feed-quality.mjs): a board whose
 * count falls while it still answers, rows past their closing date, repeats,
 * drift in what the classifiers return, and a tracker slug that moved.
 * Fixtures only; the shapes are the feed's and the board-check files'.
 */
import { sourceRowFloor, deadlineHealth, duplicateRate, classificationDrift, slugStability, feedQualityReport, ROW_FLOOR } from '../../lib/feed-quality.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `   got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

/* --- sourceRowFloor --- */
const day = (date, boards) => ({ date, boards });
const series = (firm, counts, extra = {}) => counts.map((n, i) => day(`2026-12-${String(i + 1).padStart(2, '0')}`, { [firm]: n === null ? { s: 'failed', n: null } : { s: 'ok', ats: 'oracle', n, ...extra } }));
// BNY as the day files hold it, 2 to 17 December 2026: partial (budget) throughout.
const bny = series('BNY', [103, 81, 59, 59, 59, 47, 38, 38, 38, 38, 37, 36, 16], { s: 'partial' });
const f = sourceRowFloor(bny);
eq('a board that answers and holds far fewer roles is named', f.flagged.map((x) => [x.firm, x.n, x.median, x.status]), [['BNY', 16, 42.5, 'partial']]);
eq('with the day it was read', f.date, '2026-12-13');
eq('a steady board is not', sourceRowFloor(series('Morgan Stanley', [50, 50, 47, 44, 45, 45, 46, 44])).flagged, []);
eq('a small board moving 4 to 1 is noise', sourceRowFloor(series('OMERS', [4, 4, 4, 4, 4, 4, 1])).flagged, []);
eq('a failed board has no count: that is the source registry\'s alert', sourceRowFloor(series('Barclays', [80, 82, 81, 80, 82, 80, null])).flagged, []);
eq('failed days are left out of the baseline, not read as zero', sourceRowFloor(series('ING', [48, null, 49, null, 47, 49, 50, 20])).flagged.map((x) => x.median), [49]);
eq('too little history says nothing', sourceRowFloor(series('New Board', [40, 41, 40, 5])).flagged, []);
eq('a zero after a full board is named too', sourceRowFloor(series('Accenture', [77, 78, 76, 74, 79, 79, 0])).flagged.map((x) => x.n), [0]);
eq('day files in any order', sourceRowFloor([...bny].reverse()).flagged.length, 1);
eq('no files', sourceRowFloor([]), { date: null, flagged: [] });
eq('the thresholds are the documented ones', [ROW_FLOOR.ratio, ROW_FLOOR.minMedian, ROW_FLOOR.minDrop], [0.5, 8, 6]);

/* --- deadlineHealth --- */
const rows = [
  { id: 'a', firm: 'A', closingDate: '2026-12-22' },
  { id: 'b', firm: 'A', closingDate: '2026-12-23' },
  { id: 'c', firm: 'B', closingDate: '2027-01-15T23:59:00Z' },
  { id: 'd', firm: 'B' },
];
const d = deadlineHealth(rows, '2026-12-23');
eq('a role closing today is not past', d.past, 1);
eq('the past row is named', d.pastRows, [{ id: 'a', firm: 'A', closingDate: '2026-12-22' }]);
eq('three of four carry a date', [d.withDate, d.withDateShare], [3, 0.75]);
eq('an empty feed divides by nothing', deadlineHealth([], '2026-12-23').pastShare, 0);

/* --- duplicateRate --- */
const dup = duplicateRate([
  { id: 'gh-1', firm: 'Samsara', role: '(New Grad) Account Development Representative II - Atlanta', location: 'Atlanta, Georgia, United States', level: 'Graduate' },
  { id: 'gh-2', firm: 'Samsara', role: '(New Grad) Account Development Representative II – Atlanta', location: 'Atlanta, Georgia, United States', level: 'Graduate' },
  { id: 'gh-3', firm: 'Samsara', role: '(New Grad) Account Development Representative II - Atlanta', location: 'Atlanta,  Georgia, United States', level: 'Graduate' },
  { id: 'js-1', firm: 'Jane Street', role: 'Cybersecurity Engineer', location: 'New York, United States', level: 'Internship' },
  { id: 'js-2', firm: 'Jane Street', role: 'Cybersecurity Engineer', location: 'New York, United States', level: 'Graduate' },
  { id: 'js-3', firm: 'Jane Street', role: 'Cybersecurity Engineer', location: 'Hong Kong', level: 'Graduate' },
]);
eq('one requisition posted three times is two extra rows', [dup.groups, dup.extraRows], [1, 2]);
eq('punctuation and spacing do not hide a repeat', dup.worst[0].ids, ['gh-1', 'gh-2', 'gh-3']);
eq('an internship and the graduate seat of the same name are two roles', dup.byFirm, [['Samsara', 2]]);
eq('the rate is of the whole feed', dup.rate, 2 / 6);

/* --- classificationDrift --- */
const mk = (n, o) => Array.from({ length: n }, (_, i) => ({ id: `${o.vertical}-${o.level}-${i}`, region: 'US', programmeType: 'Summer Internship', ...o }));
const before = [...mk(60, { vertical: 'Investment Banking', level: 'Internship' }), ...mk(40, { vertical: 'Other', level: 'Internship' })];
const after = [...mk(30, { vertical: 'Investment Banking', level: 'Internship' }), ...mk(70, { vertical: 'Other', level: 'Internship' })];
const drift = classificationDrift(after, before);
eq('a vertical that lost thirty points of the feed is named', drift.moved.map((m) => [m.field, m.value, m.points]), [['vertical', 'Investment Banking', -30], ['vertical', 'Other', 30]]);
eq('and Other at 70% of early-career rows is high', [drift.otherShare, drift.otherHigh], [0.7, true]);
eq('the same feed twice moves nothing', classificationDrift(before, before).moved, []);
eq('no baseline: the share of Other is still measured', classificationDrift(before).otherShare, 0.4);
eq('experienced rows are not in the Other share', classificationDrift([...mk(10, { vertical: 'Other', level: 'Graduate' }), ...mk(90, { vertical: 'Quant', level: 'Experienced' })]).otherShare, 1);
eq('a value with a handful of rows cannot drift', classificationDrift([...mk(97, { vertical: 'Quant', level: 'Graduate' }), ...mk(3, { vertical: 'Venture Capital', level: 'Graduate' })], mk(100, { vertical: 'Quant', level: 'Graduate' })).moved, []);

/* --- slugStability --- */
const prev = [{ id: 'gh-1', slug: 'stripe-analyst' }, { id: 'gh-2', slug: 'stripe-intern' }, { id: 'gh-9', slug: 'gone' }];
const now = [{ id: 'gh-1', slug: 'stripe-analyst' }, { id: 'gh-2', slug: 'stripe-intern-2' }, { id: 'gh-3', slug: 'stripe-analyst' }, { id: 'gh-4' }];
const sl = slugStability(now, prev);
eq('a row whose address changed is named with both', sl.moved, [{ id: 'gh-2', from: 'stripe-intern', to: 'stripe-intern-2' }]);
eq('one address on two rows', sl.shared, [{ slug: 'stripe-analyst', ids: ['gh-1', 'gh-3'] }]);
eq('a row with no address', sl.missing, ['gh-4']);
eq('a new row and a departed row are neither', sl.compared, 2);
eq('nothing to compare with is not a fault', slugStability(prev).moved, []);

/* --- the report --- */
const rep = feedQualityReport({ rows: now.map((r) => ({ ...r, firm: 'Stripe', role: r.id, location: 'x', level: 'Graduate', vertical: 'Other' })), previous: prev, checks: bny, today: '2026-12-23' });
eq('one summary line', rep.lines.length, 1);
eq('every finding is a warning that says what kind it is', rep.warnings.every((w) => /^feed quality, [a-z-]+: /.test(w)), true);
eq('the kinds found', [...new Set(rep.warnings.map((w) => /^feed quality, ([a-z-]+)/.exec(w)[1]))], ['row-floor', 'other-share', 'slug-moved', 'slug-shared', 'slug-missing']);
eq('an empty feed reports without throwing', feedQualityReport({ today: '2026-12-23' }).warnings, []);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
