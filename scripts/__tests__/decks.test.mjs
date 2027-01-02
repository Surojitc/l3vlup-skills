// Offline checks on the board-book index parsers. No network: every fixture
// is a fragment of a real EDGAR page, cut down to the lines that matter.
//
//   node scripts/__tests__/decks.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  acquirerType,
  capSize,
  classifyExhibit,
  completeQuarters,
  coveredSince,
  detectAdvisers,
  detectAnalyses,
  estimateTransactions,
  extractCoverTitle,
  findCoverDate,
  findProjectName,
  indexOutcome,
  keepIds,
  parseFormIndex,
  parseHeader,
  parseIndexPage,
  parseTransactionValue,
  pendingQuarters,
  quarterOf,
  rate,
  sectorOf,
  settleBatch,
  stripHtml,
  subjectOf,
  takeQuarter,
  uniqueFilings,
  writeRefusal,
} from '../../lib/decks.mjs';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

// ── Exhibit letters ─────────────────────────────────────────────────────────

test('exhibit letter is the classification, Arabic or Roman', () => {
  assert.equal(classifyExhibit('EX-99.(C)(2)'), 'adviser');
  assert.equal(classifyExhibit('EX-99.(C)(III)'), 'adviser');
  assert.equal(classifyExhibit('EX-99.CII'), 'adviser');
  assert.equal(classifyExhibit('EX-(c)(1)'), 'adviser');
  assert.equal(classifyExhibit('EX-99.(A)(1)(A)'), 'offer');
  assert.equal(classifyExhibit('EX-99.(B)(1)'), 'financing');
  assert.equal(classifyExhibit('EX-99.(D)(1)'), 'agreement');
  assert.equal(classifyExhibit('EX-FILING FEES'), 'other');
  assert.equal(classifyExhibit('EX-99'), 'other');
  assert.equal(classifyExhibit('GRAPHIC'), 'other');
});

// ── Header ──────────────────────────────────────────────────────────────────

const HEADER = `<html><body><pre>
&lt;SEC-HEADER&gt;0001193125-20-245290.hdr.sgml : 20200914
ACCESSION NUMBER:\t\t0001193125-20-245290
CONFORMED SUBMISSION TYPE:\tSC TO-T
GROUP MEMBERS:\t\tAVALANCHE MERGER SUB, INC.
SUBJECT COMPANY:\t
\tCOMPANY DATA:\t
\t\tCOMPANY CONFORMED NAME:\t\t\tAKCEA THERAPEUTICS, INC.
\t\tCENTRAL INDEX KEY:\t\t\t0001662524
\t\tSTANDARD INDUSTRIAL CLASSIFICATION:\tPHARMACEUTICAL PREPARATIONS [2834]
\t\tSTATE OF INCORPORATION:\t\t\tDE
\tFILING VALUES:
\t\tFORM TYPE:\t\tSC 13E3
FILED BY:\t\t
\tCOMPANY DATA:\t
\t\tCOMPANY CONFORMED NAME:\t\t\tIONIS PHARMACEUTICALS INC
\t\tCENTRAL INDEX KEY:\t\t\t0000874015
\t\tSTANDARD INDUSTRIAL CLASSIFICATION:\tPHARMACEUTICAL PREPARATIONS [2834]
&lt;/SEC-HEADER&gt;
&lt;DOCUMENT&gt;
&lt;TYPE&gt;SC TO-T
&lt;SEQUENCE&gt;1
&lt;FILENAME&gt;d70561dsctot.htm
&lt;DESCRIPTION&gt;SC TO-T
&lt;DOCUMENT&gt;
&lt;TYPE&gt;EX-99.CII
&lt;SEQUENCE&gt;9
&lt;FILENAME&gt;d70561dex99cii.htm
&lt;DESCRIPTION&gt;EX-(C)(II)
&lt;DOCUMENT&gt;
&lt;TYPE&gt;GRAPHIC
&lt;SEQUENCE&gt;10
&lt;FILENAME&gt;g70561ex99ciis10g1.jpg
</pre></body></html>`;

test('header yields the target with its industry code, the filer, and typed documents', () => {
  const h = parseHeader(HEADER);
  assert.equal(h.subjects.length, 1);
  assert.equal(h.subjects[0].name, 'AKCEA THERAPEUTICS, INC.');
  assert.equal(h.subjects[0].cik, '0001662524');
  assert.equal(h.subjects[0].sic, '2834');
  assert.equal(h.subjects[0].sicDescription, 'PHARMACEUTICAL PREPARATIONS');
  assert.equal(h.filers[0].name, 'IONIS PHARMACEUTICALS INC');
  assert.deepEqual(h.groupMembers, ['AVALANCHE MERGER SUB, INC.']);
  assert.equal(h.documents.length, 3);
  assert.equal(h.documents[1].type, 'EX-99.CII');
  assert.equal(h.documents[1].file, 'd70561dex99cii.htm');
  assert.equal(h.documents[1].description, 'EX-(C)(II)');
  assert.equal(h.documents[2].description, '');
});

// ── Fee table ───────────────────────────────────────────────────────────────

test('transaction value from the 2022+ fee exhibit', () => {
  const t = 'Table 1 - Transaction Valuation Transaction Valuation* Fee Rate Amount of Filing Fee** Fees to Be Paid $ 20,072,133.27 0.00013810 $ 2,771.96 Fees Previously Paid';
  assert.equal(parseTransactionValue(t), 20);
});

test('transaction value from a pre-2022 cover page', () => {
  const t = 'CALCULATION OF FILING FEE Transaction Valuation* Amount of Filing Fee** $ 535,900,072 $ 69,559.83 * Estimated for purposes of calculating the filing fee only.';
  assert.equal(parseTransactionValue(t), 536);
});

test('no fee table, no value', () => {
  assert.equal(parseTransactionValue('nothing to see'), null);
  assert.equal(parseTransactionValue('Transaction Valuation N/A'), null);
});

// ── Deck contents ───────────────────────────────────────────────────────────

test('analyses need more than a passing mention', () => {
  const text = stripHtml('<p>Discounted cash flow analysis</p><p>DCF</p><p>Selected companies analysis</p><p>selected companies</p><p>premium once</p>');
  const found = detectAnalyses(text);
  assert.ok(found.includes('dcf'));
  assert.ok(found.includes('trading-comps'));
  assert.ok(!found.includes('premiums-paid'));
});

test('the adviser is the bank named repeatedly in the opening pages', () => {
  const opening = 'Project Avalanche. Goldman Sachs Disclaimer. These materials were prepared by Goldman Sachs. Stifel is quoted once.';
  assert.deepEqual(detectAdvisers(opening), ['Goldman Sachs']);
});

test('a bank the deck calls the other side\'s adviser is not credited (Personalis 2026, exhibit (c)(4))', () => {
  // The special committee advisers' deck, whose own names are only in its logos.
  const opening = 'Today\'s Agenda. Align on near-term response plan to Toucan / Morgan Stanley. Morgan Stanley outreach to Pelican. Suggested that Pelican come back to Morgan Stanley with feedback. January 2026: Morgan Stanley, financial advisor to Toucan, reached out to discuss a potential transaction.';
  assert.deepEqual(detectAdvisers(opening), []);
  assert.deepEqual(detectAdvisers('Moelis participated in a call with Morgan Stanley (Indiana\'s financial advisor) and the Company. Moelis held calls with representatives of Morgan Stanley.'), []);
});

test('a bank merely quoted is not credited: research brokers, price targets, estimates', () => {
  assert.deepEqual(detectAdvisers('Note: Equity research brokers included are Guggenheim Securities, Truist Securities and Jefferies. Note: brokers included are Guggenheim Securities, Truist Securities and Jefferies.'), []);
  assert.deepEqual(detectAdvisers('RBC increases price target from $16 to $20. Benchmark RBC DB Mizuho UBS Median: $20.00'), []);
  assert.deepEqual(detectAdvisers('Source: Northland Equity Research Report (08/09/24). Source: Northland Equity Research Report (08/09/24).'), []);
});

test('the author is credited on what the text shows: authorship, its own voice, its short name, its own-side role', () => {
  assert.deepEqual(detectAdvisers('These materials were prepared by Goldman Sachs. Goldman Sachs does not provide accounting, tax, or legal advice.'), ['Goldman Sachs']);
  assert.deepEqual(detectAdvisers('Executive Summary. Wells Fargo Securities, LLC ("WFS") is pleased to provide the following. Admin Agent Regions Bank and Wells Fargo Bank.'), ['Wells Fargo']);
  assert.deepEqual(detectAdvisers('Materials prepared for the Special Committee of Alpha (the "Company") by Citigroup Global Markets Inc. ("Citi"). Citi does not take responsibility for such estimates.'), ['Citi']);
  assert.deepEqual(detectAdvisers('Houlihan Lokey has been retained by the Company on behalf of, and will report solely to, the Board. Houlihan Lokey contacted 11 parties.'), ['Houlihan Lokey']);
  assert.deepEqual(detectAdvisers('Houlihan Lokey was engaged as the financial advisor to the Special Committee. Houlihan Lokey contacted 11 parties.'), ['Houlihan Lokey']);
  assert.deepEqual(detectAdvisers('At the direction of the Special Committee, PJT ran a broad process. Forecast approved for PJT\'s use by management.'), ['PJT Partners']);
  assert.deepEqual(detectAdvisers('Contents: Rothschild & Co qualifications. Senior Rothschild & Co leadership team.'), ['Rothschild']);
});

test('when the text does not say who wrote it, the exhibit is left unattributed rather than guessed', () => {
  assert.deepEqual(detectAdvisers('Process update. Lazard outreach to 30 parties. Lazard discussions continue.'), []);
});

// Forms the full-corpus re-scan found real authors using, each of which the
// first version of this rule missed, so their decks lost a correct credit.

test('the client\'s own adviser is not mistaken for the other side', () => {
  // "Lazard, financial advisor to the Special Committee" is own side; only "to <another party>" is the other side.
  assert.deepEqual(detectAdvisers('Lazard, financial advisor to the Special Committee, met the Board. Lazard reviewed the forecast.'), ['Lazard']);
  assert.deepEqual(detectAdvisers('The Board engaged BMO Capital Markets as its independent financial advisor. BMO Capital Markets reviewed the proposal.'), ['BMO Capital Markets']);
  assert.deepEqual(detectAdvisers('The Conflicts Committee hired Evercore Group L.L.C. as financial advisor. Evercore received projections.'), ['Evercore']);
  // The other side stays excluded.
  assert.deepEqual(detectAdvisers('Lazard, financial advisor to Parent, sent a revised bid. Lazard asked for diligence.'), []);
  assert.deepEqual(detectAdvisers('Moelis held a call with Jefferies, Jay Stein\'s investment bank. Jefferies relayed the offer.'), []);
});

test('legal-name suffixes do not hide the author\'s own voice', () => {
  assert.deepEqual(detectAdvisers('PJ Solomon, L.P. and its affiliates provide services. Solomon Partners reviewed the plan.'), ['Solomon Partners']);
  assert.deepEqual(detectAdvisers('Credit Suisse Securities (USA) LLC understands that the Company. Credit Suisse reviewed the plan.'), ['Credit Suisse']);
  assert.deepEqual(detectAdvisers('Evercore Group L.L.C. and/or its affiliates may hold positions. Evercore reviewed the plan.'), ['Evercore']);
  assert.deepEqual(detectAdvisers('This document is for the internal use of the Stifel client to whom it is addressed. Stifel reviewed the plan.'), ['Stifel']);
});

test('the author\'s defined name and its own header count, with or without quote marks', () => {
  assert.deepEqual(detectAdvisers('Credit Suisse Securities (USA) LLC (hereafter "Credit Suisse") has acted for the Board. Credit Suisse reviewed the plan.'), ['Credit Suisse']);
  assert.deepEqual(detectAdvisers('Rothschild & Co (&#x201C;R&Co&#x201D;) was asked to review. Rothschild met management.'), ['Rothschild']);
  assert.deepEqual(detectAdvisers('Wells Fargo Securities ( WFS ) was asked to review. Wells Fargo met management.'), ['Wells Fargo']);
  assert.deepEqual(detectAdvisers('Citigroup Global Markets Inc. | Corporate and Investment Banking. Citi reviewed the plan.'), ['Citi']);
  assert.deepEqual(detectAdvisers('2 Morgan Stanley PROJECT QUARTZ Overview. 3 Morgan Stanley PROJECT QUARTZ Valuation.'), ['Morgan Stanley']);
});

test('a definition is read inside one sentence, never borrowed from the next', () => {
  // PJT is named; the next sentence defines Houlihan Lokey's short name. PJT gets no credit from it.
  assert.deepEqual(detectAdvisers('PJT ran the outreach. Houlihan Lokey Capital, Inc. ("HL") advised the Committee. PJT contacted 30 parties. Houlihan Lokey met management.'), ['Houlihan Lokey']);
});

test('own-side role statements: retained by the company, the board\'s request', () => {
  assert.deepEqual(detectAdvisers('TD Securities was retained by the Board to provide an opinion. TD Securities reviewed the plan.'), ['TD Cowen']);
  assert.deepEqual(detectAdvisers('The Board of Directors subsequently requested that Houlihan Lokey review the proposal. Houlihan Lokey met management.'), ['Houlihan Lokey']);
  assert.deepEqual(detectAdvisers('The Special Committee has retained Sidley Austin as its legal counsel and Barclays as its financial advisor. Barclays met management.'), ['Barclays']);
});

test('where one bank wrote the deck, a bank named only by its role is another adviser in the story', () => {
  // The buyer's adviser authored it; the committee's adviser is mentioned by role and is not a co-author.
  const opening = 'These materials were prepared by Barclays. Barclays does not provide tax advice. The Conflicts Committee hired Evercore Group L.L.C. as financial advisor. Evercore provided an information request list.';
  assert.deepEqual(detectAdvisers(opening), ['Barclays']);
});

test('materials for a committee prefer the committee\'s adviser over the company\'s, named in passing', () => {
  const opening = 'Discussion materials for the Special Committee. Houlihan Lokey was engaged as the financial advisor to the Special Committee. Houlihan Lokey contacted 11 parties. The Company retained PJT as its financial advisor in 2023. PJT outreach to 30 parties.';
  assert.deepEqual(detectAdvisers(opening), ['Houlihan Lokey']);
});

// ── Cuts ────────────────────────────────────────────────────────────────────

test('industry codes map to sectors', () => {
  assert.equal(sectorOf('7372'), 'Technology');
  assert.equal(sectorOf('2834'), 'Healthcare');
  assert.equal(sectorOf('6798'), 'Real Estate');
  assert.equal(sectorOf('6022'), 'Financials');
  assert.equal(sectorOf('1311'), 'Energy');
  assert.equal(sectorOf('5812'), 'Consumer & Retail');
  assert.equal(sectorOf('4813'), 'Media & Telecom');
  assert.equal(sectorOf('4911'), 'Utilities');
  assert.equal(sectorOf(null), 'Other');
});

test('size buckets on stated value', () => {
  assert.equal(capSize(null), 'Undisclosed');
  assert.equal(capSize(120), 'Micro');
  assert.equal(capSize(600), 'Small');
  assert.equal(capSize(3200), 'Mid');
  assert.equal(capSize(9000), 'Large');
  assert.equal(capSize(25000), 'Mega');
});

test('buyer type from the filing persons', () => {
  assert.equal(acquirerType(['Silver Lake Partners V, L.P.', 'Bravo Merger Sub, Inc.'], 'Target'), 'Financial sponsor');
  assert.equal(acquirerType(['IONIS PHARMACEUTICALS INC'], 'Akcea'), 'Strategic');
  assert.equal(acquirerType(['John A. Smith'], 'Target'), 'Management / founder');
  assert.equal(acquirerType(['2025 Acquisition Company, LLC'], 'Forian Inc.'), 'Acquisition vehicle');
  assert.equal(acquirerType([], 'Target'), 'Unclassified');
});

test('rating rewards breadth, count, readability and a stated value', () => {
  assert.equal(rate({ decks: 0, readable: 0, analyses: 0, valued: false }).grade, null);
  assert.equal(rate({ decks: 5, readable: 5, analyses: 8, valued: true }).grade, 'A');
  assert.equal(rate({ decks: 2, readable: 2, analyses: 5, valued: true }).grade, 'B');
  assert.equal(rate({ decks: 2, readable: 2, analyses: 4, valued: false }).grade, 'C');
  assert.equal(rate({ decks: 1, readable: 0, analyses: 0, valued: false }).grade, 'D');
});

// ── Cover titles ────────────────────────────────────────────────────────────

/** A Donnelley exhibit: slide images with each slide's own text in white under it. */
const COVER = `<DOCUMENT>
<TYPE>EX-99.(C)(III)
<SEQUENCE>3
<FILENAME>d75849dex99ciii.htm
<DESCRIPTION>EX-99.(C)(III)
<TEXT>
<HTML><HEAD><TITLE>EX-99.(c)(iii)</TITLE></HEAD><BODY>
<P ALIGN="right"><B>Exhibit (c)(iii) </B></P>
<P><IMG SRC="g75849page11.jpg" ALT="LOGO"></P>
<P STYLE="font-size:0.5pt"><FONT COLOR="#FFFFFF">Project ECLIPSEDiscussion Materials for the Board of
Directors April 2026 Privileged&nbsp;&amp; Confidential / Prepared in Consultation with Counsel Confidential </FONT></P>
</BODY></HTML>`;

test('the cover title is rebuilt from the phrases on the first slide', () => {
  const c = extractCoverTitle(COVER, { filedOn: '2026-09-01' });
  assert.equal(c.coverTitle, 'Project Eclipse: discussion materials for the Board of Directors, April 2026');
  assert.equal(c.projectName, 'Eclipse');
  assert.equal(c.documentKind, 'discussion materials');
  assert.equal(c.preparedFor, 'the Board of Directors');
  assert.equal(c.coverDate, 'April 2026');
});

test('confidentiality boilerplate never reaches the name', () => {
  const c = extractCoverTitle(COVER, { filedOn: '2026-09-01' });
  assert.ok(!/confidential|privileged|counsel|draft/i.test(c.coverTitle));
});

test('a cover that says nothing certain yields no name', () => {
  assert.equal(extractCoverTitle('<TEXT><HTML><BODY><IMG SRC="page1.jpg"></BODY></HTML>').coverTitle, null);
  // A first page that is only the adviser's disclaimer is not a title.
  const disclaimer = '<TEXT><p>Jefferies LLC Member SIPC. The information provided in this document, '
    + 'including valuation discussions, represents the views of Jefferies Investment Banking.</p>';
  assert.equal(extractCoverTitle(disclaimer).coverTitle, null);
});

test('a word every deck uses needs a code name or a committee behind it', () => {
  assert.equal(extractCoverTitle('<TEXT><p>This presentation has been prepared by the adviser.</p>').coverTitle, null);
  assert.equal(
    extractCoverTitle('<TEXT><p>Project Tempest Presentation Materials June 2024</p>').coverTitle,
    'Project Tempest: presentation materials, June 2024',
  );
});

test('the code name survives spacing the filing agent lost', () => {
  assert.equal(findProjectName('Project ECLIPSEDiscussion Materials').name, 'Eclipse');
  assert.equal(findProjectName('Project Northern Lights Presentation prepared for').name, 'Northern Lights');
  // A bank's own name is not the second half of a code name.
  assert.equal(findProjectName('Prepared for Project Stallion WELLS FARGO').name, 'Stallion');
  assert.equal(findProjectName('Project Discussion Materials'), null);
  assert.equal(findProjectName('Discussion Materials'), null);
});

test('the date next to the title beats one left in the template', () => {
  const cover = 'DRAFT CONFIDENTIAL PREPARED JULY 2022 FOR: Project Northern Lights Presentation '
    + 'prepared for the Transaction Committee of the Board of Directors August 12, 2024';
  assert.equal(findCoverDate(cover, { anchor: cover.indexOf('Project') }), '12 August 2024');
  // Letter-spaced covers only read once the spacing is out.
  assert.equal(findCoverDate('Di s cuss ion Materia l s Janu a ry 11, 2024'), '11 January 2024');
  // A date after the filing is a misread, not a meeting.
  assert.equal(findCoverDate('Discussion Materials March 1, 2027', { filedOn: '2026-09-01' }), null);
});

// ── The target of a joint 13E-3: the subject company, CIK and all ──────────
// Avangrid's going-private statement (0001193125-24-165806), the header as
// EDGAR serves it, cut to its SEC-HEADER. The form index lists the filing
// under Iberdrola's CIK, the filing person; the subject is Avangrid.

const AVANGRID = `<pre>&lt;SEC-HEADER&gt;0001193125-24-165806.hdr.sgml : 20240621
ACCESSION NUMBER:		0001193125-24-165806
CONFORMED SUBMISSION TYPE:	SC 13E3
GROUP MEMBERS:		ARIZONA MERGER SUB, INC.
GROUP MEMBERS:		AVANGRID, INC.

SUBJECT COMPANY:	

	COMPANY DATA:	
		COMPANY CONFORMED NAME:			Avangrid, Inc.
		CENTRAL INDEX KEY:			0001634997
		STANDARD INDUSTRIAL CLASSIFICATION:	ELECTRIC SERVICES [4911]
		FISCAL YEAR END:			1231

FILED BY:		

	COMPANY DATA:	
		COMPANY CONFORMED NAME:			Iberdrola, S.A.
		CENTRAL INDEX KEY:			0001360587
		STANDARD INDUSTRIAL CLASSIFICATION:	UNKNOWN SIC - 8880 [8880]
&lt;/SEC-HEADER&gt;</pre>`;

test('a filing found under the buyer\'s CIK takes the subject company\'s CIK as the target', () => {
  const got = subjectOf(parseHeader(AVANGRID), '0001360587');
  assert.equal(got.target.name, 'Avangrid, Inc.');
  assert.equal(got.target.cik, '0001634997');
  assert.equal(got.target.sic, '4911');
  assert.equal(got.subjectCik, '0001634997');
  assert.deepEqual(got.filers, ['Iberdrola, S.A.']);
});

test('found under the subject\'s own CIK, the answer is the same', () => {
  const got = subjectOf(parseHeader(AVANGRID), '0001634997');
  assert.equal(got.target.cik, '0001634997');
  assert.deepEqual(got.filers, ['Iberdrola, S.A.']);
});

test('a header naming no subject keeps the index line\'s CIK and says so with a null subjectCik', () => {
  const got = subjectOf({ subjects: [], filers: [{ name: 'Acme Holdings LLC', cik: '0000000009' }] }, '0000000001', 'Target Inc');
  assert.equal(got.target.cik, '0000000001');
  assert.equal(got.target.name, 'Target Inc');
  assert.equal(got.subjectCik, null);
  assert.deepEqual(got.filers, ['Acme Holdings LLC']);
});

// ── Before 2014: the filing index page stands in for the submission header ──
// Whole pages as EDGAR served them on 5 December 2026: two filings from
// before 2014, which have no -index-headers.html, and one from 2020, which
// has both, to hold the two readers to the same answer.
const page = (name) => readFileSync(new URL(`./fixtures/decks-pre2014/${name}`, import.meta.url), 'utf8');

test('a 2010 13E-3 read from its index page: the target, and its four adviser exhibits', () => {
  const h = parseIndexPage(page('sport-supply-2010-index.htm'));
  assert.deepEqual(h.subjects, [{ name: 'SPORT SUPPLY GROUP, INC.', cik: '0000828747', sic: '5961', sicDescription: 'RETAIL-CATALOG & MAIL-ORDER HOUSES', state: 'DE' }]);
  assert.deepEqual(h.documents.filter((d) => classifyExhibit(d.type) === 'adviser').map((d) => [d.type, d.file]), [
    ['EX-99.(C)(2)', 'v180340_ex99-c2.htm'],
    ['EX-99.(C)(3)', 'v180340_ex99-c3.htm'],
    ['EX-99.(C)(4)', 'v180340_ex99-c4.htm'],
    ['EX-99.(C)(5)', 'v180340_ex99-c5.htm'],
  ]);
  assert.equal(subjectOf(h, '0000828747').target.name, 'SPORT SUPPLY GROUP, INC.');
});

test('the page\'s run-together group members are not guessed at', () => {
  assert.deepEqual(parseIndexPage(page('sport-supply-2010-index.htm')).groupMembers, []);
});

test('a 2011 13E-3 with no exhibit but its schedule: no deck, and the complete submission file is not a document', () => {
  const h = parseIndexPage(page('china-fire-2011-index.htm'));
  assert.equal(h.subjects[0].cik, '0001271940');
  assert.equal(h.documents.filter((d) => d.type !== 'GRAPHIC').map((d) => d.type).join(), 'SC 13E3');
  assert.ok(!h.documents.some((d) => /\.txt$/.test(d.file)));
  assert.equal(h.documents.filter((d) => classifyExhibit(d.type) === 'adviser').length, 0);
});

test('where EDGAR serves both, the index page and the submission header agree', () => {
  const a = parseHeader(page('westell-2020-index-headers.html'));
  const b = parseIndexPage(page('westell-2020-index.htm'));
  const parties = (h) => ({ s: h.subjects, f: h.filers.map((p) => [p.name, p.cik]) });
  const docs = (h) => h.documents.filter((d) => !/^(XML|JSON|ZIP|EX-101\.|GRAPHIC$)/.test(d.type)).map((d) => [d.type, d.file, d.isPdf, classifyExhibit(d.type)]).sort();
  assert.deepEqual(parties(b), parties(a));
  assert.deepEqual(docs(b), docs(a));
  assert.ok(docs(a).some((d) => d[3] === 'adviser'));
});

// ── The form index ──────────────────────────────────────────────────────────

const edgarIndex = (name) => readFileSync(new URL(`./fixtures/edgar-index/${name}`, import.meta.url), 'utf8');

test('a quarterly form index: every row counted, the 13E-3 rows kept with their dates', () => {
  const { rows, filings } = parseFormIndex(edgarIndex('2012-QTR1-form-excerpt.idx'));
  assert.equal(rows, 10);
  assert.equal(filings.length, 8);
  const befut = filings.find((f) => f.accession === '0001144204-12-011159');
  assert.deepEqual(befut, { form: 'SC 13E3', cik: '0001328888', filed: '2012-02-27', accession: '0001144204-12-011159', fallbackName: 'BEFUT International Co., Ltd.' });
  assert.ok(!filings.some((f) => /13G|13D/.test(f.form)));
});

test('a daily form index, dated 20121005, reads the same way', () => {
  const { rows, filings } = parseFormIndex(edgarIndex('2012-10-05-daily-excerpt.idx'));
  assert.equal(rows, 11);
  assert.deepEqual(filings.map((f) => f.form), ['SC 13E3', 'SC 13E3/A', 'SC 13E3/A', 'SC 13E3/A', 'SC 13E3/A', 'SC 13E3/A', 'SC 13E3/A']);
  assert.ok(filings.every((f) => f.filed === '2012-10-05'));
  assert.equal(filings.find((f) => f.fallbackName === 'Venoco, Inc.').cik, '0001313024');
});

test('the 2012 Q4 index EDGAR served on 5 December 2026 lists nothing, which is not the same as no deals', () => {
  const got = parseFormIndex(edgarIndex('2012-QTR4-form.idx'));
  assert.deepEqual(got, { rows: 0, filings: [] });
  assert.deepEqual(parseFormIndex(null), { rows: 0, filings: [] });
});

test('a quarter is taken from the quarterly index, else the daily ones, and a closed empty quarter is refused', () => {
  const at = (o) => indexOutcome({ year: 2012, quarter: 4, today: '2026-12-05', ...o });
  assert.equal(at({ quarterlyRows: 712_000 }), 'quarterly');
  assert.equal(at({ quarterlyRows: 0 }), 'read-daily');
  assert.equal(at({ quarterlyRows: 0, dailyRows: 640_000 }), 'daily');
  assert.equal(at({ quarterlyRows: 0, dailyRows: 0 }), 'refuse');
  // The last day of a quarter is still inside it; the first day after is not.
  assert.equal(indexOutcome({ year: 2026, quarter: 4, quarterlyRows: 0, dailyRows: 0, today: '2026-12-31' }), 'open-and-empty');
  assert.equal(indexOutcome({ year: 2026, quarter: 4, quarterlyRows: 0, dailyRows: 0, today: '2027-01-01' }), 'refuse');
  assert.equal(indexOutcome({ year: 2027, quarter: 1, quarterlyRows: 0, dailyRows: 0, today: '2027-01-01' }), 'open-and-empty');
  assert.equal(indexOutcome({ year: 2026, quarter: 3, quarterlyRows: 0, dailyRows: 0, today: '2026-10-01' }), 'refuse');
});

test('one statement filed jointly is one filing, read once, under every CIK it was listed with', () => {
  const daily = parseFormIndex(edgarIndex('2012-10-05-daily-excerpt.idx')).filings;
  const quarterly = parseFormIndex(edgarIndex('2012-QTR1-form-excerpt.idx')).filings;
  const daily1 = uniqueFilings(daily);
  assert.equal(daily1.length, 6);
  assert.deepEqual(daily1.find((f) => f.accession === '0001213900-12-005532').ciks, ['0001554959', '0001495898']);
  const q = uniqueFilings(quarterly);
  assert.equal(q.length, 7);
  assert.deepEqual(q.find((f) => f.accession === '0001104659-12-002032').ciks, ['0001472353', '0001405658']);
  // A filing carried over from a failed run keeps its CIKs and gains none twice.
  assert.deepEqual(uniqueFilings([{ ...daily1[2] }, ...daily]).find((f) => f.accession === '0001213900-12-005532').ciks, ['0001554959', '0001495898']);
});

test('the subject is the same whichever of its rows the filing was found under', () => {
  const header = { subjects: [{ name: 'E-HOUSE (CHINA) HOLDINGS LTD', cik: '0001405658', sic: null, sicDescription: null, state: null }, { name: 'China Real Estate Information Corp', cik: '0001472353', sic: null, sicDescription: null, state: null }], filers: [] };
  assert.equal(subjectOf(header, ['0001472353', '0001405658']).target.cik, '0001472353');
  assert.equal(subjectOf(header, '0001405658').target.cik, '0001405658');
  // No subject block: the first CIK listed stands, as a single one did.
  assert.equal(subjectOf({ subjects: [], filers: [] }, ['0001554959', '0001495898'], 'Lucose Corp').target.cik, '0001554959');
  assert.equal(subjectOf({ subjects: [], filers: [] }, '0001554959', 'Lucose Corp').target.cik, '0001554959');
});

// ── The backward fill ───────────────────────────────────────────────────────

const tx = (id, announced, accs) => ({ id, announced, filings: accs.map(([accession, filed]) => ({ accession, filed })) });

test('ID stability: a published transaction keeps its id when an older filing joins its group', () => {
  const previous = [tx('A2', '2020-01-10', [['A2', '2020-01-10'], ['A3', '2020-03-01']])];
  const [t] = keepIds([tx('A1', '2019-11-20', [['A1', '2019-11-20'], ['A2', '2020-01-10'], ['A3', '2020-03-01']])], previous);
  assert.equal(t.id, 'A2');
  assert.equal(t.formerIds, undefined);
  assert.equal(t.filings.length, 3);
});

test('ID stability: two published transactions joined by a backfilled filing keep the earlier id and name the other', () => {
  const previous = [tx('B5', '2020-06-01', [['B5', '2020-06-01']]), tx('B2', '2020-01-15', [['B2', '2020-01-15']])];
  const [t] = keepIds([tx('B1', '2019-11-01', [['B1', '2019-11-01'], ['B2', '2020-01-15'], ['B5', '2020-06-01']])], previous);
  assert.equal(t.id, 'B2');
  assert.deepEqual(t.formerIds, ['B5']);
  assert.equal(writeRefusal({ filingsBefore: 2, filingsAfter: 3, previous, transactions: [t] }), null, 'a merged id named in formerIds is not lost');
});

test('a transaction no published one touches keeps the id grouping gave it', () => {
  const previous = [tx('C9', '2021-01-01', [['C9', '2021-01-01']])];
  const out = keepIds([tx('D1', '2015-01-01', [['D1', '2015-01-01']]), tx('C9', '2021-01-01', [['C9', '2021-01-01']])], previous);
  assert.deepEqual(out.map((t) => t.id), ['D1', 'C9']);
});

test('rerun idempotence: keeping ids against the file just written changes nothing', () => {
  const previous = [tx('B5', '2020-06-01', [['B5', '2020-06-01']]), tx('B2', '2020-01-15', [['B2', '2020-01-15']])];
  const grouped = [tx('B1', '2019-11-01', [['B1', '2019-11-01'], ['B2', '2020-01-15'], ['B5', '2020-06-01']])];
  const first = keepIds(grouped, previous);
  const second = keepIds(grouped, first);
  assert.deepEqual(second, first);
  assert.deepEqual(keepIds(second, second), second);
});

test('the quarters still to read run newest first from 2019, and a partial quarter comes round again', () => {
  const all = pendingQuarters({ sinceYear: 2020, to: 2010 });
  assert.equal(all.length, 40);
  assert.deepEqual(all.slice(0, 5), ['2019Q4', '2019Q3', '2019Q2', '2019Q1', '2018Q4']);
  assert.equal(all.at(-1), '2010Q1');
  // 2019Q3 was left partial last run: it is not done, so it is read before 2018Q4.
  assert.deepEqual(pendingQuarters({ sinceYear: 2020, to: 2010, done: ['2019Q4', '2019Q2', '2019Q1'] }).slice(0, 2), ['2019Q3', '2018Q4']);
  assert.deepEqual(pendingQuarters({ sinceYear: 2020, to: 2019, done: ['2019Q4', '2019Q3', '2019Q2', '2019Q1'] }), []);
});

test('stale cursor: the page\'s "since" moves only over complete years, never past a gap', () => {
  assert.equal(coveredSince({ sinceYear: 2020, to: 2010, done: [] }), 2020);
  assert.equal(coveredSince({ sinceYear: 2020, to: 2010, done: ['2019Q4', '2019Q3', '2019Q2'] }), 2020);
  assert.equal(coveredSince({ sinceYear: 2020, to: 2010, done: ['2019Q4', '2019Q3', '2019Q2', '2019Q1', '2018Q4'] }), 2019);
  // 2018 fully read but 2019Q3 partial: still 2020.
  const gap = ['2019Q4', '2019Q2', '2019Q1', '2018Q4', '2018Q3', '2018Q2', '2018Q1'];
  assert.equal(coveredSince({ sinceYear: 2020, to: 2010, done: gap }), 2020);
  assert.equal(quarterOf('2019-11-04'), '2019Q4');
  assert.equal(quarterOf('2013-02-05'), '2013Q1');
});

test('partial batch: a quarter with one filing unresolved is published but not done; a patchy one is held with everything older', () => {
  const batch = [
    { quarter: '2019Q4', accessions: Array.from({ length: 30 }, (_, i) => `q4-${i}`) },
    { quarter: '2019Q3', accessions: Array.from({ length: 30 }, (_, i) => `q3-${i}`) },
    { quarter: '2019Q2', accessions: Array.from({ length: 30 }, (_, i) => `q2-${i}`) },
    { quarter: '2019Q1', accessions: Array.from({ length: 30 }, (_, i) => `q1-${i}`) },
  ];
  const one = settleBatch({ batch, isUnresolved: (a) => a === 'q3-7' });
  assert.deepEqual(one.kept.map((b) => b.quarter), ['2019Q4', '2019Q3', '2019Q2', '2019Q1']);
  assert.deepEqual(one.partial.map((b) => b.quarter), ['2019Q3']);
  assert.deepEqual(completeQuarters([], one.kept, one.partial), ['2019Q4', '2019Q2', '2019Q1']);
  // Five of 2019Q2's thirty unresolved (over 10%): it and 2019Q1 wait.
  const patchy = settleBatch({ batch, isUnresolved: (a) => /^q2-[0-4]$/.test(a) });
  assert.equal(patchy.patchy, '2019Q2');
  assert.deepEqual(patchy.kept.map((b) => b.quarter), ['2019Q4', '2019Q3']);
  assert.deepEqual(patchy.dropped.map((b) => b.quarter), ['2019Q2', '2019Q1']);
  // A quarter made complete on a later run joins the list once.
  assert.deepEqual(completeQuarters(['2019Q4', '2019Q2', '2019Q1'], [batch[1]], []), ['2019Q4', '2019Q3', '2019Q2', '2019Q1']);
});

test('the estimate counts distinct schedule 13E-3 filings, not amendments or joint rows', () => {
  const filings = [
    { form: 'SC 13E3', accession: '1' }, { form: 'SC 13E3', accession: '1' },
    { form: 'SC 13E3/A', accession: '2' }, { form: 'DEFM14A', accession: '3' }, { form: 'SC 13E3', accession: '4' },
  ];
  assert.equal(estimateTransactions(filings), 2);
});

test('a quarter joins the batch only under the contract ceiling, and the first one whatever the clock says', () => {
  const base = { published: 288, ceiling: 1.5, minutes: 10, minutesUsed: 0, budgetMinutes: 40, taken: 0 };
  // 288 x 1.5 = 432: 432 is allowed, 433 is not.
  assert.deepEqual(takeQuarter({ ...base, projected: 288, estimate: 144 }), { take: true, stop: null });
  assert.deepEqual(takeQuarter({ ...base, projected: 288, estimate: 145 }), { take: false, stop: 'ceiling' });
  assert.deepEqual(takeQuarter({ ...base, projected: 300, estimate: 5, minutesUsed: 35, taken: 3 }), { take: false, stop: 'time' });
  assert.deepEqual(takeQuarter({ ...base, projected: 288, estimate: 30, minutes: 90, taken: 0 }), { take: true, stop: null });
  assert.deepEqual(takeQuarter({ ...base, projected: 288, estimate: 200, minutes: 1, taken: 0 }), { take: false, stop: 'ceiling' });
});

test('no shrink, no lost id, no duplicate id: each refuses the write', () => {
  const previous = [tx('E1', '2021-01-01', [['E1', '2021-01-01']]), tx('E2', '2022-01-01', [['E2', '2022-01-01']])];
  assert.match(writeRefusal({ filingsBefore: 10, filingsAfter: 9, previous, transactions: previous }), /shrank/);
  assert.match(writeRefusal({ filingsBefore: 10, filingsAfter: 10, previous, transactions: [previous[0]] }), /would disappear \(E2\)/);
  assert.match(writeRefusal({ filingsBefore: 10, filingsAfter: 11, previous, transactions: [...previous, { ...previous[1] }] }), /appear twice/);
  assert.equal(writeRefusal({ filingsBefore: 10, filingsAfter: 11, previous, transactions: previous }), null);
  // A full rebuild may shrink and regroup; it still may not publish one id twice.
  assert.equal(writeRefusal({ filingsBefore: 10, filingsAfter: 4, previous, transactions: [previous[0]], fullRebuild: true }), null);
});

console.log(`${passed} passed`);
