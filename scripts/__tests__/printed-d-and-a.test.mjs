/**
 * Printed D&A: which new filings move a row on by themselves, and which wait
 * for a person. Every figure is worked by hand here; nothing reads the network.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { advance, lastEnd, parseStatement, problems, sameRounded, statementPages, unread } from '../../lib/printed-d-and-a.mjs';

let failed = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
};

// ── the SEC's rendered statement page ────────────────────────────────────
const cell = (v) => (v === '' ? '<td class="text">&#160;<span></span></td>' : `<td class="nump">${v}<span></span></td>`);
const line = (tag, label, ...values) => `<tr class="ro"><td class="pl " valign="top"><a class="a" onclick="Show.showAR( this, 'defref_${tag}', window );">${label}</a></td>${values.map(cell).join('')}</tr>`;
const page = (spans, dates, rows, unit = 'In Millions') => `<table class="report" border="0"><tr><th class="tl" colspan="1" rowspan="2"><div><strong>Consolidated Statements of Cash Flows - USD ($)<br> $ ${unit}</strong></div></th>${spans.map(([n, m]) => `<th class="th" colspan="${n}">${m} Months Ended</th>`).join('')}</tr><tr>${dates.map((d) => `<th class="th"><div>${d}</div></th>`).join('')}</tr>${rows.join('')}</table>`;
const DEP = 'us-gaap_Depreciation'; const AMO = 'abc_AmortizationOfAcquired';
const q1 = (now, then, extra = []) => page([[2, 3]], ['Mar. 31, 2027', 'Mar. 31, 2026'], [line(DEP, 'Depreciation', ...now.slice(0, 1), then[0]), line(AMO, 'Amortization of acquired intangibles [1]', now[1], then[1]), ...extra]);

const parsed = parseStatement(page([[2, 3], [2, 9]], ['Sep. 30, 2026', 'Sep. 30, 2025', 'Sep. 30, 2026', 'Sep. 30, 2025'], [line(DEP, 'Depreciation &amp; other', '$ 1,234.5', '(12)', '', '7')], 'In Thousands'));
eq('columns carry their months and dates', parsed.columns, [{ months: 3, end: '2026-09-30' }, { months: 3, end: '2025-09-30' }, { months: 9, end: '2026-09-30' }, { months: 9, end: '2025-09-30' }]);
eq('figures are scaled, brackets are negative, an empty cell is not nought', parsed.rows[0], { tag: DEP, label: 'Depreciation & other', values: [1234500, -12000, null, 7000] });
eq("a company's own tag is held by name, without its prefix", parseStatement(page([[1, 3]], ['Mar. 31, 2027'], [line(AMO, 'x', '1')])).rows[0].tag, '*_AmortizationOfAcquired');
eq('a page laid out another way is not read', parseStatement('<table class="report"><tr><th class="tl">Balance</th><th class="th">Mar. 31, 2027</th></tr></table>'), null);
eq('the statement is found in the table of contents, and not its notes', statementPages('<Report instance="a"><LongName>0000002 - Statement - CONSOLIDATED STATEMENTS OF OPERATIONS</LongName><HtmlFileName>R4.htm</HtmlFileName></Report><Report><LongName>0000007 - Statement - CONSOLIDATED STATEMENTS OF CASH FLOWS</LongName><HtmlFileName>R7.htm</HtmlFileName></Report><Report><LongName>0000008 - Statement - CASH FLOWS (Parenthetical)</LongName><HtmlFileName>R8.htm</HtmlFileName></Report><Report><LongName>0000031 - Disclosure - Cash Flows</LongName><HtmlFileName>R31.htm</HtmlFileName></Report>', 'cash flow'), ['R7.htm']);

// ── moving a row on ──────────────────────────────────────────────────────
const LINES = [[[DEP, 'Depreciation']], [['*_AmortizationOfAcquired', 'Amortization of acquired intangibles']]];
const M = 1e6; const at = ['10-K', '2027-02-10', 'a'];
const row = {
  name: 'Example', currency: 'USD', lines: ['Depreciation', 'Amortization of acquired intangibles'],
  periods: [['2024-01-01', '2024-12-31', 90 * M, ...at], ['2025-01-01', '2025-12-31', 100 * M, ...at], ['2026-01-01', '2026-12-31', 120 * M, ...at]],
  read: { statement: 'cash flow', annual: LINES, interim: LINES, other: [], history: [['2026-01-01', '2026-03-31', 28 * M], ['2026-01-01', '2026-09-30', 88 * M]] },
};
const Q1 = { form: '10-Q', period: '2027-03-31', filed: '2027-05-01', accession: 'q' };
const why = (p, f = Q1, r = row) => { const a = advance(r, parseStatement(p), f); return a.ok ? 'read' : a.why; };

const good = advance(row, parseStatement(q1(['20', '11'], ['18', '10'])), Q1);
eq('the first quarter is added: 20 and 11, beside 18 and 10 a year before', good.row.periods.slice(-2), [['2026-01-01', '2026-03-31', 28 * M, '10-Q', '2027-05-01', 'q'], ['2027-01-01', '2027-03-31', 31 * M, '10-Q', '2027-05-01', 'q']]);
eq('the full years stay', good.row.periods.slice(0, 3), row.periods);
eq('and the quarter is kept, for next year to be checked against', good.row.read.history.at(-1), ['2027-01-01', '2027-03-31', 31 * M]);
eq('a year before that differs from the one held waits', why(q1(['20', '11'], ['18', '12'])), 'the year before is printed as 30000000, and 28000000 is held');
eq('a line that is gone waits', why(page([[2, 3]], ['Mar. 31, 2027', 'Mar. 31, 2026'], [line(DEP, 'Depreciation', '31', '28')])), 'a line is gone: Amortization of acquired intangibles');
eq('a line under a new label waits', /not seen before|is gone/.test(why(q1(['20', '11'], ['18', '10']).replace('>Depreciation<', '>Depreciation and impairment<'))), true);
eq('a new amortisation line waits', why(q1(['20', '11'], ['18', '10'], [line('abc_X', 'Amortization of software', '4', '1')])), 'a line not seen before: Amortization of software');
eq('a new line that is the cost of debt does not', why(q1(['20', '11'], ['18', '10'], [line('abc_Y', 'Amortization of debt issuance costs', '4', '1')])), 'read');
eq('an empty cell is not taken for nought', why(q1(['20', ''], ['18', '10'])), 'a line has no figure in one of the columns');
eq('a figure far from the year before waits', why(q1(['50', '11'], ['18', '10'])), '61000000 against 28000000 a year before is outside 0.6 to 1.6 times');
eq('another currency waits', why(q1(['20', '11'], ['18', '10']).replace('USD ($)', 'EUR (€)')), 'reported in EUR, not USD');
eq('a missed quarter waits', why(q1(['20', '11'], ['18', '10']), { ...Q1, period: '2027-06-30' }), 'its columns are not the periods expected');
eq('months never read a year before wait', why(q1(['20', '11'], ['18', '10']), Q1, { ...row, read: { ...row.read, history: [] } }), 'the same months a year before were never read, so there is nothing to check against');
eq('a transition report waits', why(q1(['20', '11'], ['18', '10']), { ...Q1, form: '10-KT' }), 'a transition report: its year end has changed');
eq('a page that cannot be read waits', advance(row, null, Q1).ok, false);

const year = (v, before = '80', before2 = '40') => page([[3, 12]], ['Dec. 31, 2027', 'Dec. 31, 2026', 'Dec. 31, 2025'], [line(DEP, 'Depreciation', v, before, '70'), line(AMO, 'Amortization of acquired intangibles', '45', before2, '30')]);
const K = { form: '10-K', period: '2027-12-31', filed: '2028-02-10', accession: 'k' };
const inYear = { ...row, periods: [...row.periods, ['2026-01-01', '2026-09-30', 88 * M, '10-Q', 'x', 'x'], ['2027-01-01', '2027-09-30', 97 * M, '10-Q', 'x', 'x']] };
eq('a full year takes the place of the months inside it: 85 and 45', advance(inYear, parseStatement(year('85')), K).row.periods.map((p) => [p[1], p[2]]), [['2025-12-31', 100 * M], ['2026-12-31', 120 * M], ['2027-12-31', 130 * M]]);
eq('a full year below its first nine months waits', why(year('50'), K, inYear), 'the year is below the months inside it');
eq('a row corrected by hand never moves on by itself, even where its old lines still add up', why(q1(['20', '11'], ['18', '10']), Q1, { ...row, read: { ...row.read, byHand: true } }), 'its figure is read by hand from the filing');
eq('some print one line in their quarters and two in their year', advance({ ...row, read: { ...row.read, interim: [[[DEP, 'Depreciation and amortization']]] } }, parseStatement(page([[2, 3]], ['Mar. 31, 2027', 'Mar. 31, 2026'], [line(DEP, 'Depreciation and amortization', '30', '28')])), Q1).row.periods.at(-1)[2], 30 * M);
eq('only later reports are read, oldest first', unread([{ form: '10-K', period: '2027-12-31' }, { form: '8-K', period: '2027-04-01' }, { form: '10-Q', period: '2027-03-31' }, { form: '10-K', period: '2026-12-31' }], row).map((r) => r.period), ['2027-03-31', '2027-12-31']);

// ── the file ─────────────────────────────────────────────────────────────
const doc = { printed: { 1: row }, withheld: {}, blank: {} };
eq('a whole file passes', problems(doc, doc), []);
eq('a company cannot leave it', problems({ ...doc, printed: {} }, doc), ['1 has gone from the file']);
eq('nor go back in time', problems(doc, { ...doc, printed: { 1: good.row } }), ['1 went back in time']);
const live = JSON.parse(readFileSync(new URL('../../data/printed-d-and-a.auto.json', import.meta.url), 'utf8'));
eq('the committed file is whole', problems(live, live), []);
eq('and every row says where it ends', Object.values(live.printed).every((r) => /^\d{4}-\d\d-\d\d$/.test(lastEnd(r))), true);

const dir = mkdtempSync(join(tmpdir(), 'printed-'));
const alert = (since) => { writeFileSync(join(dir, 'f.json'), JSON.stringify({ blank: Object.fromEntries(since.map((d, i) => [i, { name: `C${i}`, form: '10-Q', period: 'p', why: 'w', since: d }])) })); return spawnSync(process.execPath, [new URL('../printed-d-and-a-alert.mjs', import.meta.url).pathname, join(dir, 'f.json'), '2027-03-01']).status; };
eq('a long list is not an alert', alert(Array(60).fill('2027-02-15')), 0);
eq('one company waiting more than fourteen days is', alert(['2027-02-28', '2027-02-14']), 1);
eq('a figure and its rounding are one figure', [sameRounded(144503000, 144500000), sameRounded(144500000, 144503000)], [true, true]);
eq('a restatement is not a rounding, nor is a figure of two digits', [sameRounded(2199000000, 2093000000), sameRounded(1727000, 1700000), sameRounded(144603000, 144500000)], [false, false, false]);

// ── the monthly check ────────────────────────────────────────────────────
const py = `import io,json,sys,zipfile
sys.path.insert(0,'scripts')
from check_printed_d_and_a import compare
doc=json.loads(sys.argv[1])
def run(rows):
    b=io.BytesIO()
    with zipfile.ZipFile(b,'w') as z: z.writestr('num.tsv','adsh\\ttag\\tddate\\tqtrs\\tuom\\tvalue\\n'+''.join('\\t'.join(r)+'\\n' for r in rows))
    f,w=compare(doc,zipfile.ZipFile(b)); return [len(f),len(w)]
base=[['q','Depreciation','20270331','1','USD','20000000'],['q','AmortizationOfAcquired','20270331','1','USD','11000000']]
print(json.dumps([run(base),run(base+[['q','Depreciation','20270331','1','USD','21']][:0]+[['q','AmortizationOfAcquired','20270331','1','USD','10000000']]),run(base[:1]),run([base[0],[*base[1][:5],'12000000']])]))`;
const check = spawnSync('python3', ['-B', '-c', py, JSON.stringify({ printed: { 1: good.row } })], { encoding: 'utf8', cwd: new URL('../..', import.meta.url).pathname });
eq("the SEC's file agrees, a rounded repeat is passed over, half a row is not compared, a difference is found", check.stdout.trim() || check.stderr, '[[1, 0], [1, 0], [0, 0], [1, 1]]');

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
