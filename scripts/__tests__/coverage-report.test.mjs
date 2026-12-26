/**
 * The coverage counts (lib/coverage-report.mjs), worked by hand.
 *
 *   node scripts/__tests__/coverage-report.test.mjs
 */
import { coverageMarkdown, coverageReport } from '../../lib/coverage-report.mjs';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

const role = (firm, vertical, location, region, programmeType = 'Summer Internship', closingDate) => ({ firm, vertical, location, region, programmeType, closingDate });
const r = coverageReport({
  registry: [{ firm: 'A', ats: 'lever' }, { firm: 'A', ats: 'workday' }, { firm: 'B', ats: 'lever' }, { firm: 'C', ats: 'lever', parked: true }],
  roles: [role('A', 'Private Equity', 'London, UK; Zürich', 'UK', undefined, '2027-01-01'), role('A', 'Private Equity', 'New York', 'US', 'Lateral / Experienced'), role('B', 'Quant', 'London', 'UK')],
  checks: [{ date: '2026-12-26', boards: { a: { s: 'ok' }, b: { s: 'failed' }, c: { s: 'failed', deferred: 'cool-off' } } }],
});
eq('employers once, sources each, parked apart', [r.employersRead, r.sources, r.parked, r.employersHiring], [2, 3, 1, 2]);
eq('roles', [r.roles, r.early, r.dated], [3, 2, 1]);
eq('a sector counts its employers once', r.sectors[0], { name: 'Private Equity', roles: 2, early: 1, experienced: 1, firms: 1 });
eq('a role in two cities counts in both', ['London', 'Zurich', 'Dubai'].map((n) => r.cities.find((c) => c.name === n).roles), [2, 1, 0]);
eq('a board not asked is not a failure', r.days[0], { date: '2026-12-26', boards: 3, asked: 2, ok: 1, deferred: 1 });
eq('the page prints the share answered', /1 \(50%\)/.test(coverageMarkdown(r)), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
