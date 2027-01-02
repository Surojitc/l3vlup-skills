// The daily check on the closes the tools fill in from: lib/price-health.mjs.
//   node scripts/__tests__/price-health.test.mjs
import { readFileSync } from 'node:fs';
import { MARKETS } from '../../lib/official-closes.mjs';
import { MAX_SESSIONS, priceHealth, sessionsBetween } from '../../lib/price-health.mjs';

let failed = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`}`); };

// Thursday 24 December, then Christmas on the Friday, then Monday 28.
eq('a holiday weekend is one session', sessionsBetween('2026-12-24', '2026-12-28'), 1);
eq('the same day is none', sessionsBetween('2026-12-28', '2026-12-28'), 0);

const file = (over = {}) => ({
  asOf: '2026-11-27', columns: ['price', 'date', 'brokenOn', 'unconfirmed', 'otc'],
  markets: Object.fromEntries(MARKETS.map((m) => [m, [['2026-11-25', 100]]])),
  symbols: Object.fromEntries([...Array(20)].map((_, i) => [`A${i}`, [10, i < 18 ? '2026-11-27' : '2026-06-01', null, 0, 0]])),
  ...over,
});
const keys = (f, day = '2026-12-28') => priceHealth(f, day).problems.map((p) => p.key);
eq('a month-old close is normal for this source', keys(file()), []);
eq('two missed files are not', keys(file(), '2027-01-29'), ['prices:old']);
// 27 November plus 28 sessions is 8 January; the 29th is 11 January
eq('the limit itself passes', [MAX_SESSIONS, sessionsBetween('2026-11-27', '2027-01-08'), keys(file(), '2027-01-08'), keys(file(), '2027-01-11')], [28, 28, [], ['prices:old']]);

const thin = file(); for (const s of ['A0', 'A1']) thin.symbols[s] = [10, '2026-06-01', null, 0, 0];
eq('16 of 20 is below the floor', keys(thin), ['prices:coverage']);
for (const s of ['A0', 'A1', 'A18', 'A19']) thin.symbols[s][4] = 1;
eq('an old over-the-counter price is not counted against it', keys(thin), []);
eq('a fund that is missing or stopped', priceHealth(file({ markets: { ...file().markets, EWJ: undefined, VGK: [['2026-06-01', 80]] } }), '2026-12-28').problems.map((p) => p.message), ['closing prices: no recent close for VGK, EWJ, so a beta against them cannot be worked out']);
eq('an unreadable file is a problem, never a pass', [keys(null), keys({ asOf: '2026-11-27', symbols: {} })], [['prices:unreadable'], ['prices:unreadable']]);

// Against the file as committed, on the day after it was written, so this does not go red with time.
const real = JSON.parse(readFileSync('data/official-closes.auto.json', 'utf8'));
eq('the committed file is whole', priceHealth(real, real.generatedAt.slice(0, 10)).problems, []);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
