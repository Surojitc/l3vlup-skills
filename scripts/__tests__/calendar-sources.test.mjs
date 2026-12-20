/**
 * The economic calendar's page readers, on the real pages of 20 December 2026.
 *
 *   node scripts/__tests__/calendar-sources.test.mjs
 *
 * On 15 to 20 December 2026 the calendar fell to 7 entries, under its floor of
 * 8, and the open-data run refused to publish every morning. Three readers had
 * gone quiet at once: the ECB began writing dates as 04/02/2027, BEA moved its
 * schedule into a table whose dates carry no year, and the BLS calendar file
 * ends with the year it was published for. The fixtures are cut from those
 * pages; the expected dates are read off them by eye.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEcb, parseBeaTable, parseBlsMonth } from '../sync-calendar.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (f) => readFileSync(join(FIX, f), 'utf8');
let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name} ${detail}`); }
};

const ecb = parseEcb(read('ecb-mgcgc-2026-12.html'));
const ecbDates = ecb.map((e) => e.date);
check('ECB: day-first dates are read', ecbDates.includes('2027-02-04'), JSON.stringify(ecbDates));
check('ECB: the decision day, not Day 1', !ecbDates.includes('2027-02-03'));
check('ECB: a non-monetary meeting is not a decision', !ecbDates.includes('2027-02-24'));
check('ECB: March decision on the 18th', ecbDates.includes('2027-03-18') && !ecbDates.includes('2027-03-17'));
check('ECB: every entry is a high-importance Eurozone decision', ecb.every((e) => e.country === 'Eurozone' && e.importance === 'high'));

const bea = parseBeaTable(read('bea-schedule-2026-12.html'));
check('BEA: both December rows read', bea.length === 2, JSON.stringify(bea));
check('BEA: the year comes from the header', bea.every((e) => e.date === '2026-12-23'));
check('BEA: 8:30 AM is 08:30 ET', bea.every((e) => e.time === '08:30' && e.tz === 'ET'));
check('BEA: the row keeps its own title', bea.some((e) => e.title.startsWith('Personal Income and Outlays')));

const bls = parseBlsMonth(read('bls-2027-01-sched.html'), 2027);
const find = (t) => bls.find((e) => e.title === t);
check('BLS: Employment Situation on 8 January', find('Employment Situation')?.date === '2027-01-08');
check('BLS: CPI on 13 January at 08:30', find('Consumer Price Index')?.date === '2027-01-13' && find('Consumer Price Index')?.time === '08:30');
check('BLS: JOLTS at 10:00', find('Job Openings and Labor Turnover Survey')?.time === '10:00');
check('BLS: a holiday is not a release', !bls.some((e) => /holiday|new year|king/i.test(e.title)));
check('BLS: two releases on one day are both read', bls.filter((e) => e.date === '2027-01-13').length === 2);

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
