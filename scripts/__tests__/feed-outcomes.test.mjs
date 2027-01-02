/**
 * What the deal tape, the news map and the economic calendar may write when
 * some or all of their feeds fail (lib/feed-outcomes.mjs).
 *
 *   node scripts/__tests__/feed-outcomes.test.mjs
 *
 * Pure, over invented outcomes and events; no network. Also reads the three
 * collectors' source, to hold each to asking the module before it writes.
 */
import { readFileSync } from 'node:fs';
import { carryUndelivered, dropReissues, nothingAnswered, releaseKey } from '../../lib/feed-outcomes.mjs';

let pass = 0;
let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  ok ? (pass += 1) : (fail += 1);
};

// Every feed down: the last copy alone must not be written under today's stamp.
eq('both wires failing is nothing answered', typeof nothingAnswered([{ source: 'PR Newswire', ok: false }, { source: 'GlobeNewswire', ok: false }]), 'string');
eq('a wire that answered with nothing readable has not answered', typeof nothingAnswered([{ source: 'A', ok: true, items: 0 }, { source: 'B', ok: false }]), 'string');
eq('one wire answering is enough to write', nothingAnswered([{ source: 'A', ok: false }, { source: 'B', ok: true, items: 25 }]), null);
eq('no feeds asked at all is nothing answered', typeof nothingAnswered([]), 'string');

// The calendar: a source that did not deliver keeps its future dates.
const ev = (feed, date, source = 'Federal Reserve', title = 'FOMC decision') => ({ feed, date, source, title, country: 'US', url: 'https://example.invalid' });
const previous = {
  events: [
    ev('FOMC meeting dates (HTML)', '2027-01-27'),
    ev('FOMC meeting dates (HTML)', '2026-12-10'), // already past
    ev('FOMC meeting dates (HTML)', '2027-06-30'), // past the window
    ev('ECB Governing Council dates (HTML)', '2027-02-04', 'European Central Bank', 'ECB decision'),
    ev('BLS release calendar (ICS)', '2027-01-13', 'Bureau of Labor Statistics', 'Consumer Price Index'),
    ev('BLS release calendar (ICS)', '2027-02-06', 'Bureau of Labor Statistics', 'Employment Situation'),
    { date: '2027-01-20', source: 'Bank of England', title: 'MPC' }, // written before events named their feed
  ],
};
const window = { from: '2027-01-02', to: '2027-05-02' };
const outcomes = [
  { source: 'FOMC meeting dates (HTML)', ok: false, items: 0 },
  { source: 'ECB Governing Council dates (HTML)', ok: true, items: 0 },
  { source: 'BLS release calendar (ICS)', ok: false, items: 0 },
  { source: 'BLS monthly schedule pages (HTML)', ok: true, items: 12 },
  { source: 'Bank of England MPC dates (HTML)', ok: false, items: 0 },
];
const fresh = [ev('BLS monthly schedule pages (HTML)', '2027-01-13', 'Bureau of Labor Statistics', 'Consumer Price Index for December 2026')];
const carried = carryUndelivered({ previous, outcomes, fresh, ...window });
const keys = carried.map((e) => `${e.feed}@${e.date}`).sort();
eq('a failed source keeps its dates still ahead, and only those inside the window', keys.includes('FOMC meeting dates (HTML)@2027-01-27') && !keys.some((k) => k.endsWith('2026-12-10') || k.endsWith('2027-06-30')), true);
eq('a source that answered with a page it could not read keeps its dates too', keys.includes('ECB Governing Council dates (HTML)@2027-02-04'), true);
eq('a date another feed of the same agency delivered is not doubled', keys.includes('BLS release calendar (ICS)@2027-01-13'), false);
eq('...but the failed feed\'s other dates for that agency are kept', keys.includes('BLS release calendar (ICS)@2027-02-06'), true);
eq('an event that does not name its feed cannot be carried', carried.some((e) => e.source === 'Bank of England'), false);
eq('every carried event says so', carried.every((e) => e.carried === true), true);
eq('nothing is carried when every source delivered', carryUndelivered({ previous, outcomes: outcomes.map((o) => ({ ...o, ok: true, items: 3 })), ...window }), []);
eq('no previous copy carries nothing', carryUndelivered({ previous: null, outcomes, ...window }), []);

// The same release, re-issued under a new link (2 January 2027: 7 of 80 rows).
{
  const rows = [
    { title: 'NEXTCHEM (MAIRE) completes the acquisition of Chart Industries LNG process technologies', link: 'https://www.prnewswire.com/a-302977287.html', date: '2027-01-02T12:28:00Z' },
    { title: 'NEXTCHEM (MAIRE) completes the acquisition of Chart Industries LNG process technologies', link: 'https://www.prnewswire.com/a-302977286.html', date: '2027-01-02T12:18:00Z' },
    { title: "ASSA ABLOY's sale of PKI business unit to Vista Equity Partners completed", link: 'https://x/1', date: '2026-12-29T21:31:00Z' },
    { title: 'ASSA ABLOY’s sale of PKI business unit to Vista Equity Partners completed', link: 'https://x/2', date: '2026-12-29T21:26:00Z' },
    { title: 'Huhtamaki expands European molded fiber footprint', link: 'https://x/3', date: '2026-12-30T12:23:00Z' },
  ];
  const kept = dropReissues(rows);
  eq('a re-issue under a new link is one row, the first (newest) kept', kept.map((r) => r.link), ['https://www.prnewswire.com/a-302977287.html', 'https://x/1', 'https://x/3']);
  eq('punctuation and case do not make two releases', releaseKey("ASSA ABLOY's sale") === releaseKey('assa abloy’s SALE'), true);
  eq('different deals stay apart', dropReissues([{ title: 'A buys B' }, { title: 'A buys C' }]).length, 2);
}

// Each collector asks before it writes.
for (const [file, fn] of [['sync-deals.mjs', 'nothingAnswered'], ['sync-newsflow.mjs', 'nothingAnswered'], ['sync-calendar.mjs', 'carryUndelivered']]) {
  const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const asked = src.indexOf(`${fn}(`);
  const writes = src.indexOf('writeFileSync(', src.indexOf('outcomes'));
  eq(`${file} asks ${fn} before it writes`, asked > -1 && writes > asked, true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
