/**
 * The filing watch: which filings are kept, what is read out of them, and what
 * a leadership filing's opening words are taken to say.
 *
 *   node scripts/__tests__/filing-watch.test.mjs
 *
 * Offline. The passages are the opening words of real 8-Ks, shortened, each
 * here because an earlier version of the rules read it wrongly.
 */
import { readFileSync } from 'node:fs';
import { EVENT_KINDS, eventRows, filingUrl, form4Trades, itemText, leadershipChange, opening, plainText, reportTiming, rowsOf } from '../../lib/filing-watch.mjs';

let pass = 0; let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
  ok ? pass++ : fail++;
};

/* ── the index ── */
const index = (rows) => ({ filings: { recent: {
  form: rows.map((r) => r[0]), filingDate: rows.map((r) => r[1]), reportDate: rows.map((r) => r[2] ?? ''), items: rows.map((r) => r[3] ?? ''),
  accessionNumber: rows.map((_, i) => `0000000001-26-00000${i}`), primaryDocument: rows.map(() => 'xslF345X06/doc.xml'),
} } });
const rows = rowsOf(index([
  ['10-Q', '2026-11-04', '2026-09-30'], ['8-K', '2026-08-10', '2026-08-10', '5.02,9.01'], ['8-K', '2026-08-05', '', '2.02,9.01'],
  ['8-K', '2026-05-01', '', '4.01,4.02'], ['NT 10-Q', '2026-05-12', '2026-03-31'], ['8-K', '2024-06-01', '', '5.02'], ['10-Q', '2025-11-06', '2025-09-30'], ['10-K', '2026-02-20', '2025-12-31'],
]));
eq('kept: a change, both items of a double filing, a late notice; never results, never an old one', eventRows(rows, '2026-12-23').map((e) => e.kind), ['leadership', 'late-report', 'auditor', 'non-reliance']);
eq('every kind has a name', EVENT_KINDS.length, 10);
eq('a report beside the same one a year before, and none where there is none', reportTiming(rows).map((r) => [r.form, r.days, r.daysYearBefore]), [['10-Q', 35, 37], ['10-Q', 37, null], ['10-K', 51, null]]);
eq('an empty index is no rows, not a throw', rowsOf({}), []);
eq('the raw form sits beside the styled one', [filingUrl('0000000009', rows[1]), filingUrl('0000000009', rows[1], true)], ['https://www.sec.gov/Archives/edgar/data/9/000000000126000001/xslF345X06/doc.xml', 'https://www.sec.gov/Archives/edgar/data/9/000000000126000001/doc.xml']);

/* ── the words ── */
const H = 'Item 5.02 Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers; Compensatory Arrangements of Certain Officers.';
eq('the heading and an enumerator go', itemText(`x ${H} (b) On May 1, 2026, A left. Item 9.01 Exhibits`, '5.02'), 'On May 1, 2026, A left.');
eq('a table of contents is not the item', itemText(`${H} 3 Item 9.01 Exhibits 4 ${H} On May 1, 2026, A left. Item 9.01 Exhibits`, '5.02'), 'On May 1, 2026, A left.');
eq('a mention of another item does not end it', itemText(`${H} As set out in Item 1.01 of this report, B joined the Board. Item 9.01 Exhibits`, '5.02'), 'As set out in Item 1.01 of this report, B joined the Board.');
eq('a sub-heading goes', itemText(`${H} Amendment and Restatement of 2019 Equity Incentive Plan On April 15, 2026, the plan was approved.`, '5.02'), 'On April 15, 2026, the plan was approved.');
eq('another item’s heading goes', itemText('Item 4.01 Changes in Registrant’s Certifying Accountant. On May 1, 2026, X was dismissed.', '4.01'), 'On May 1, 2026, X was dismissed.');
eq('the signature page is not the item', itemText(`${H} On May 1, 2026, A left. -2- SIGNATURE Pursuant to the requirements`, '5.02'), 'On May 1, 2026, A left.');
eq('an item that is not there is null', itemText('Item 9.01 Exhibits', '5.02'), null);
eq('entities and tags', plainText('<p>A&#160;&amp; B&#8217;s</p>'), 'A & B’s');
const long = `On May 1, 2026, the Board of Example Inc. appointed A as a director of the Company, effective immediately after the meeting. ${'More words follow here '.repeat(12)}`;
eq('a quotation ends at a sentence', opening(long).endsWith('after the meeting.'), true);
eq('or at a word, and says so', opening('word '.repeat(100)).endsWith('word …'), true);

/* ── who came, who went ── */
const says = (t, want) => eq(`"${t.slice(0, 70)}"`, leadershipChange(t), want);
says('On August 10, 2026, the Board appointed S as a director, to serve until her successor is duly elected and qualified or until her earlier death, resignation, disqualification or removal.', ['joins']);
says('On January 8, 2026, M tendered his resignation as Chief Financial Officer and the Board appointed G as Chief Financial Officer.', ['leaves', 'joins']);
says('On September 29, 2026, R notified the Corporation that he will depart the Corporation.', ['leaves']);
says('On November 18, 2025, A notified the Company that he will depart from his role as Chief Technology Officer.', ['leaves']);
says('Oracle announced that H will join Oracle as Chief Financial Officer on April 6, 2026.', ['joins']);
says('On March 6, 2026, the Company announced that, as part of a finance reorganization, R will assume the role of principal accounting officer. No change to compensation.', ['joins']);
says('On January 26, 2026, the Compensation Committee of the Board approved the 2026 Performance Share Program. An award lapses if the participant retires.', ['pay']);
says('On July 14, 2026, the Compensation Committee approved entering into a form of retention letter with five officers. Under it an officer whose employment is terminated without cause keeps the award.', ['pay']);
says('At the annual meeting the stockholders approved the amended Equity Incentive Plan.', ['pay']);
says('On December 3, 2026, the Board determined that B is no longer required to be designated an officer under the Rules, and continues in post.', []);
says('The Company regularly reviews its designation of officers under the rules.', []);

/* ── insider trades ── */
const f4 = (issuer, trades, rel = '<isOfficer>1</isOfficer><officerTitle>CHIEF FINANCIAL OFFICER</officerTitle>', plan = 0) => `<ownershipDocument><issuer><issuerCik>${issuer}</issuerCik></issuer><aff10b5One>${plan}</aff10b5One><reportingOwner><reportingOwnerId><rptOwnerCik>77</rptOwnerCik><rptOwnerName>SOMEBODY NAMED</rptOwnerName></reportingOwnerId><reportingOwnerRelationship>${rel}</reportingOwnerRelationship></reportingOwner>${trades.map(([c, n, p]) => `<nonDerivativeTransaction><transactionDate><value>2026-11-17</value></transactionDate><transactionCoding><transactionCode>${c}</transactionCode></transactionCoding><transactionAmounts><transactionShares><value>${n}</value></transactionShares><transactionPricePerShare>${p === null ? '<footnoteId id="F1"/>' : `<value>${p}</value>`}</transactionPricePerShare></transactionAmounts></nonDerivativeTransaction>`).join('')}</ownershipDocument>`;
eq('sales at two prices are one row, in shares and money', form4Trades(f4('0000000009', [['S', 100, 10], ['S', 50, 12], ['F', 999, 10], ['M', 999, 1], ['A', 999, 0], ['G', 5, 0]]), '0000000009'), [{ code: 'S', date: '2026-11-17', shares: 150, value: 1600, role: 'Chief Financial Officer', owner: '77', plan: false }]);
eq('a form about another company’s shares is not this company’s insider', form4Trades(f4('0000000010', [['P', 100, 10]]), '0000000009'), []);
eq('a trade with no price has no value, never nil', form4Trades(f4('9', [['S', 100, null]]), '9')[0].value, null);
eq('a director on a plan', form4Trades(f4('9', [['S', 1, 1]], '<isDirector>true</isDirector>', 'true'), '9').map((t) => [t.role, t.plan]), [['Director', true]]);
eq('no name is ever kept', /SOMEBODY/.test(JSON.stringify(form4Trades(f4('9', [['P', 1, 1]]), '9'))), false);
eq('something that is not a form is null', form4Trades('<html>', '9'), null);

/* ── the committed copy ── */
const universe = JSON.parse(readFileSync('data/filing-watch.universe.json', 'utf8')).companies;
const w = JSON.parse(readFileSync('data/filing-watch.auto.json', 'utf8'));
// The collector reads the list from main, so a company joins the list one run before it has a row.
const listed = new Set(universe.map((c) => c.ticker)); const collected = new Set(w.companies.map((c) => c.ticker));
eq('no row for a company that is not in the list, and none twice', [w.companies.filter((c) => !listed.has(c.ticker)).map((c) => c.ticker), collected.size], [[], w.companies.length]);
const waiting = [...listed].filter((t) => !collected.has(t));
eq(`every company in the list has a row, but for at most three awaiting their first run${waiting.length ? ` (${waiting.join(', ')})` : ''}`, waiting.length <= 3, true);
eq('every company number is ten digits, once', [universe.every((c) => /^\d{10}$/.test(c.cik)), new Set(universe.map((c) => c.cik)).size], [true, universe.length]);
eq('every change has a known kind and a link to sec.gov', w.companies.flatMap((c) => c.events).filter((e) => !EVENT_KINDS.includes(e.kind) || !e.url.startsWith('https://www.sec.gov/')).length, 0);
eq('no quotation is a table of contents or an empty line', w.companies.flatMap((c) => c.events).filter((e) => e.quote !== undefined && (e.quote.length < 40 || /SIGNATURE|Table of Contents/.test(e.quote))).map((e) => e.url), []);
eq('every trade is dated on or before its filing', w.companies.flatMap((c) => c.trades).filter((t) => t.date > t.filed).length, 0);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
